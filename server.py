#!/usr/bin/env python3
"""pinboard server — Python standard library only.

Serves the project folder (the folder this script is started in) so that
build/, media/ and board.json are all reachable from the browser.

Endpoints:
  GET  /                     -> build/index.html
  GET  <path>                -> static file from the project folder, with HTTP Range support
  POST /save                 -> write board.json atomically (body: the JSON text)
  POST /import?name=<file>   -> write the body into media/<file>, returns {"path": "media/<file>"}
  POST /import?path=<path>   -> copy a LOCAL file (absolute, or ~) into media/ — a path pasted
                               from a file manager; 404 if missing, 400 if not a regular file
  POST /import?url=<url>     -> download a remote http(s) IMAGE into media/ — the address in
                               pasted HTML; 415 if not an image, 502 if it cannot be fetched
  GET  /import?hash=<sha256> -> {"path": "media/..."} if a file with that hash is in
                               media/, else {"path": null} (200 either way; 400 for a bad hash).

Run from the project folder:  python3 server.py [--port N] [--dir DIR]
                                  python3 server.py 9000        (bare port also accepted)
"""
import argparse
import errno
import hashlib
import json
import mimetypes
import os
import re
import stat
import sys
import tempfile
import urllib.error
import urllib.request
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse

PROJECT = os.path.realpath(os.getcwd())   # --dir changes this in main() before serving
BUILD = os.path.join(PROJECT, "build")
MEDIA = os.path.join(PROJECT, "media")
BOARD = os.path.join(PROJECT, "board.json")

SAFE_NAME = re.compile(r"[^A-Za-z0-9._ -]+")
RANGE = re.compile(r"^bytes=(\d*)-(\d*)$")
# A remote image larger than this is refused rather than written into the project.
MAX_DOWNLOAD = 50 * 1024 * 1024
# The file extension a downloaded image gets when its URL carries none.
IMAGE_EXT = {
    "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp",
    "image/avif": ".avif", "image/svg+xml": ".svg", "image/bmp": ".bmp",
}


class Handler(SimpleHTTPRequestHandler):
    server_version = "pinboard/0.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=PROJECT, **kwargs)

    # Keep the console quiet unless something is wrong.
    def log_message(self, fmt, *args):
        code = str(args[1]) if len(args) > 1 else ""
        if code.startswith(("4", "5")):
            sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    # ---- helpers ----
    def _json(self, code, obj):
        body = json.dumps(obj).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass  # client navigated away (sendBeacon on unload) — the work is done

    def _not_found(self):
        self._json(404, {"error": "not found"})

    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        return self.rfile.read(n) if n > 0 else b""

    def _inside_project(self, path):
        try:
            return os.path.commonpath([os.path.realpath(path), PROJECT]) == PROJECT
        except ValueError:
            return False

    # ---- routing ----
    def do_GET(self):
        parsed = urlparse(self.path)
        path = urlparse(self.path).path
        if path in ("/", ""):
            return self._serve_file(os.path.join(BUILD, "index.html"))
        if path == "/import":
            # De-dupe lookup: GET /import?hash=<sha256> asks "does a file with these bytes
            # already exist in media/?" so the client can reuse it instead of storing a
            # duplicate. A miss is a 404 and the client uploads normally. GET has no
            # body, so this never touches _body() (a POST with an empty body does not
            # send Content-Length and can deadlock the keep-alive connection).
            return self._hash_lookup(parsed)
        if path == "/themes":
            # Theme discovery: the installed themes are whatever .css files are in
            # build/themes/ right now, so dropping a new theme file in needs no rebuild.
            # Returns the file names; the client reads each file's header for its metadata.
            return self._themes_listing()
        if path == "/board.json" and not os.path.isfile(BOARD):
            # No board yet (fresh project): answer "no content" rather than a 404 so the
            # browser console stays clean on first load. The client starts empty.
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
        # Project files (media/, board.json) win; otherwise look in build/ so that
        # index.html can reference ./bundle.js, ./styles.css and the pdf.js worker.
        local = self.translate_path(path)
        if not os.path.isfile(local) and not os.path.isdir(local):
            candidate = os.path.join(BUILD, path.lstrip("/"))
            if os.path.isfile(candidate) and self._inside_project(candidate):
                local = candidate
        return self._serve_file(local)

    def do_HEAD(self):
        self.do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        if parsed.path == "/save":
            return self._save()
        if parsed.path == "/import":
            return self._import(parsed)
        self._not_found()

    # ---- static files, with single-range HTTP Range support ----
    def _serve_file(self, path):
        if os.path.isdir(path):
            path = os.path.join(path, "index.html")
        if not os.path.isfile(path) or not self._inside_project(path):
            return self._not_found()

        size = os.path.getsize(path)
        ctype = mimetypes.guess_type(path)[0] or "application/octet-stream"
        if ctype.startswith("text/") or ctype in ("application/javascript", "application/json"):
            ctype += "; charset=utf-8"
        common = [
            ("Content-Type", ctype),
            ("Accept-Ranges", "bytes"),
            ("Cache-Control", "no-cache"),
            ("Last-Modified", self.date_time_string(os.path.getmtime(path))),
        ]

        rng = self.headers.get("Range")
        start, end = 0, size - 1
        partial = False
        if rng:
            m = RANGE.match(rng.strip())
            if not m:
                return self._json(416, {"error": "unsupported range"})
            start_s, end_s = m.groups()
            if not start_s and end_s:            # "bytes=-N": last N bytes
                start = max(0, size - int(end_s))
            else:
                start = int(start_s) if start_s else 0
                end = int(end_s) if end_s else size - 1
            if start >= size or start > end:
                self.send_response(416)
                self.send_header("Content-Range", "bytes */%d" % size)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            end = min(end, size - 1)
            partial = True

        length = end - start + 1
        self.send_response(206 if partial else 200)
        for k, v in common:
            self.send_header(k, v)
        if partial:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.send_header("Content-Length", str(length))
        self.end_headers()
        if self.command == "HEAD":
            return
        with open(path, "rb") as f:
            f.seek(start)
            remaining = length
            while remaining > 0:
                chunk = f.read(min(65536, remaining))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    return  # client aborted the request (seek, navigation)
                remaining -= len(chunk)

    # ---- GET /themes: list the installed theme files (re-read on every request) ----
    def _themes_listing(self):
        themes_dir = os.path.join(BUILD, "themes")
        try:
            names = sorted(n for n in os.listdir(themes_dir) if n.endswith(".css") and os.path.isfile(os.path.join(themes_dir, n)))
        except OSError:
            names = []  # no themes/ folder: an empty list, so the client falls back cleanly
        self._json(200, {"files": names})

    # ---- POST /save: atomic write of board.json ----
    def _save(self):
        body = self._body()
        try:
            json.loads(body.decode("utf-8"))
        except (ValueError, UnicodeDecodeError):
            return self._json(400, {"error": "invalid JSON"})
        fd, tmp = tempfile.mkstemp(prefix=".board.", suffix=".tmp", dir=PROJECT)
        try:
            with os.fdopen(fd, "wb") as f:
                f.write(body)
                f.flush()
                os.fsync(f.fileno())
            os.replace(tmp, BOARD)
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise
        self._json(200, {"ok": True})

    # ---- GET /import?hash=<sha256>: de-dupe lookup (never reads a body) ----
    def _hash_lookup(self, parsed):
        qs = parse_qs(parsed.query)
        digest = (qs.get("hash") or [""])[0].strip().lower()
        if not HASH_RE.match(digest):
            return self._json(400, {"error": "bad hash"})
        # A miss is an ordinary answer, not an error: 200 with a null path. (A 404 here
        # would make the browser log a console error for every first-time import.)
        rel = _find_by_hash(digest)
        return self._json(200, {"path": rel})

    # ---- POST /import: get bytes into media/ — uploaded, a local path, or a remote image ----
    def _import(self, parsed):
        # keep_blank_values so an empty ?path= or ?url= still picks its own branch (and gets
        # that branch's "missing" answer) rather than falling through to the upload.
        qs = parse_qs(parsed.query, keep_blank_values=True)
        if "path" in qs:
            return self._import_path(unquote((qs["path"] or [""])[0]))
        if "url" in qs:
            return self._import_url(unquote((qs["url"] or [""])[0]))
        # An upload: the body IS the bytes.
        written = self._write_media(unquote((qs.get("name") or [""])[0]), self._body())
        if written is None:
            return self._json(400, {"error": "missing filename"})
        self._json(200, {"path": written[0], "bytes": written[1]})

    # Write `data` under media/ as `name`, sanitised, a collision getting " (n)". Returns
    # (project-relative path, byte count), or None when the name sanitises to nothing.
    def _write_media(self, name, data):
        name = os.path.basename(name.replace("\\", "/"))   # drop any path components
        name = SAFE_NAME.sub("_", name).strip(" .")
        if not name:
            return None
        os.makedirs(MEDIA, exist_ok=True)
        final = os.path.join(MEDIA, name)
        stem, ext = os.path.splitext(name)
        i = 1
        while os.path.exists(final):
            final = os.path.join(MEDIA, "%s (%d)%s" % (stem, i, ext))
            i += 1
        with open(final, "wb") as f:
            f.write(data)
        return os.path.relpath(final, PROJECT).replace(os.sep, "/"), len(data)

    # A file path pasted from a file manager. The browser cannot read a local path, so the
    # server copies the file on its behalf. Only a regular file is taken: a missing path is
    # 404 and anything else (a directory, a relative path) is 400, so the browser treats a
    # failed path as plain text and never shows an item for it.
    def _import_path(self, path):
        if not path:
            return self._json(400, {"error": "missing path"})
        full = os.path.expanduser(path)
        if not os.path.isabs(full):
            return self._json(400, {"error": "path must be absolute"})
        try:
            st = os.stat(full)
        except OSError:
            return self._json(404, {"error": "not found"})
        if not stat.S_ISREG(st.st_mode):
            return self._json(400, {"error": "not a regular file"})
        try:
            with open(full, "rb") as f:
                data = f.read()
        except OSError:
            return self._json(404, {"error": "not found"})
        written = self._write_media(os.path.basename(full), data)
        if written is None:
            return self._json(400, {"error": "missing filename"})
        self._json(200, {"path": written[0], "bytes": written[1]})

    # A remote image named in pasted HTML, fetched once at paste time so the board never needs
    # the network again. Only http(s) is fetched and only an image reply is kept.
    def _import_url(self, url):
        if not url.lower().startswith(("http://", "https://")):
            return self._json(400, {"error": "unsupported scheme"})
        req = urllib.request.Request(url, headers={"User-Agent": "pinboard", "Accept": "image/*"})
        try:
            with urllib.request.urlopen(req, timeout=10) as r:
                ctype = (r.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                if not ctype.startswith("image/"):
                    return self._json(415, {"error": "not an image"})
                data = r.read(MAX_DOWNLOAD + 1)
        except urllib.error.HTTPError as e:
            # An HTTPError is also the open response: close it, or the socket leaks.
            e.close()
            return self._json(502, {"error": "fetch failed", "detail": "HTTP %d" % e.code})
        except (urllib.error.URLError, OSError, ValueError) as e:
            return self._json(502, {"error": "fetch failed", "detail": str(e)})
        if len(data) > MAX_DOWNLOAD:
            return self._json(413, {"error": "too large"})
        written = self._write_media(_url_filename(url, ctype), data)
        if written is None:
            return self._json(400, {"error": "missing filename"})
        self._json(200, {"path": written[0], "bytes": written[1]})


HASH_RE = re.compile(r"^[0-9a-f]{64}$")


def _url_filename(url, ctype):
    """The media/ file name for a downloaded image: the URL's last path segment (query and
    fragment dropped, sanitised), with the MIME type's extension appended when the segment has
    none — so the registry matches it by extension exactly as it would a dropped file."""
    seg = os.path.basename(urlparse(url).path) or "image"
    seg = SAFE_NAME.sub("_", seg).strip(" .") or "image"
    if not os.path.splitext(seg)[1]:
        seg += IMAGE_EXT.get(ctype, ".img")
    return seg


def _find_by_hash(digest):
    """Return 'media/<name>' for the first file under media/ whose SHA-256 is `digest`,
    or None. Scans on demand (no index file); best-effort and never raises for the caller."""
    if not os.path.isdir(MEDIA):
        return None
    try:
        names = sorted(os.listdir(MEDIA))
    except OSError:
        return None
    for name in names:
        full = os.path.join(MEDIA, name)
        try:
            if not os.path.isfile(full) or os.path.islink(full):
                continue
            h = hashlib.sha256()
            with open(full, "rb") as f:
                for chunk in iter(lambda: f.read(1 << 20), b""):
                    h.update(chunk)
            if h.hexdigest() == digest:
                rel = os.path.relpath(full, PROJECT).replace(os.sep, "/")
                # Only ever hand back a path that really lives inside media/.
                if os.path.commonpath([os.path.realpath(full), os.path.realpath(MEDIA)]) == os.path.realpath(MEDIA):
                    return rel
        except OSError:
            continue
    return None


DEFAULT_PORT = 8765


def parse_args(argv=None):
    p = argparse.ArgumentParser(
        prog="server.py",
        description="Serve a pinboard project folder. The folder it serves is the project: "
                    "it holds board.json, media/ and build/.",
        epilog="A bare number is also accepted as the port:  python3 server.py 9000",
    )
    p.add_argument("-p", "--port", type=int, default=None,
                   help="port to listen on (default: %d)" % DEFAULT_PORT)
    p.add_argument("-d", "--dir", default=None, metavar="DIR",
                   help="project folder to serve (default: the current folder)")
    p.add_argument("positional_port", nargs="?", type=int, default=None, metavar="[port]",
                   help=argparse.SUPPRESS)
    args = p.parse_args(argv)
    if args.port is not None and args.positional_port is not None:
        p.error("give the port once: either --port or a bare number, not both")
    args.port = args.port if args.port is not None else (args.positional_port or DEFAULT_PORT)
    if not 1 <= args.port <= 65535:
        p.error("port must be 1-65535")
    return args


def use_project_dir(path):
    """Point the module at a different project folder (for --dir)."""
    global PROJECT, BUILD, MEDIA, BOARD
    PROJECT = os.path.realpath(path)
    BUILD = os.path.join(PROJECT, "build")
    MEDIA = os.path.join(PROJECT, "media")
    BOARD = os.path.join(PROJECT, "board.json")
    Handler.directory = PROJECT  # SimpleHTTPRequestHandler resolves static paths against this


def main(argv=None):
    args = parse_args(argv)
    if args.dir:
        if not os.path.isdir(args.dir):
            sys.exit("pinboard: --dir %s is not a folder" % args.dir)
        use_project_dir(args.dir)
    if not os.path.isfile(os.path.join(BUILD, "index.html")):
        sys.exit("pinboard: no build/ in %s — run `npm run build` first" % PROJECT)
    port = args.port
    mimetypes.add_type("application/javascript", ".mjs")
    mimetypes.add_type("text/html", ".html")
    try:
        srv = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    except OSError as e:
        if e.errno == errno.EADDRINUSE:
            sys.exit("pinboard: port %d is already in use. Is another pinboard running? "
                     "Try: python3 server.py %d" % (port, port + 1))
        raise
    print("pinboard: serving %s at http://localhost:%d/" % (PROJECT, port), flush=True)
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
