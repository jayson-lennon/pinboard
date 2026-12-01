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
  POST /import?url=<url>&job=1
                             -> start a capture job for a web address pasted as text (or
                               re-downloaded from the board) and answer {"job": "<id>"} at
                               once. The server HEADs the URL: a web page is captured with the
                               SingleFile CLI (headless Chromium) into one .html in media/;
                               a file (image, PDF, video, audio) is downloaded as bytes.
                               Optional &name=<file> writes that exact media/ name, so a
                               re-download overwrites the file every item already references.
                               Optional &scripts=1 keeps the page's scripts in the capture;
                               by default they are blocked and stripped (a faithful snapshot
                               that cannot un-render itself when shown).
  GET  /import?job=<id>      -> {"status": "running"} | {"status": "done", "path", "kind",
                               "type"} | {"status": "error", "error"} — a finished job is
                               answered once, then 404.
  GET  /themes                -> {"themes": [{id, css, palette|null}]} — every theme in
                               build/themes/: a folder holding theme.css (+ palette.json), or a
                               loose .css file (no palette). Re-read per request.
  GET  /import?hash=<sha256> -> {"path": "media/..."} if a file with that hash is in
                               media/, else {"path": null} (200 either way; 400 for a bad hash).

Capture options: a `singlefile.json` in the project folder overrides any SingleFile option
by key (e.g. {"blockScripts": true}) and may name "browserExecutablePath". No file means the
built-in defaults. Chromium is found from that key, then $CHROME_PATH, then the CLI's own
search. The `single-file` CLI must be on the PATH.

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
import secrets
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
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
# The same for the other file kinds a pasted URL can be: the extension the registry matches.
FILE_EXT = dict(IMAGE_EXT, **{
    "application/pdf": ".pdf",
    "video/mp4": ".mp4", "video/webm": ".webm", "video/ogg": ".ogv", "video/quicktime": ".mov",
    "audio/mpeg": ".mp3", "audio/ogg": ".ogg", "audio/wav": ".wav", "audio/x-wav": ".wav",
    "audio/webm": ".weba", "audio/mp4": ".m4a", "audio/aac": ".aac", "audio/flac": ".flac",
})
# A capture job waits this long for the CLI (headless Chromium loading and serialising a page).
CAPTURE_TIMEOUT = 120
# The probe's HEAD/GET request.
PROBE_TIMEOUT = 10
# What the server tells the client, and the sites it fetches from.
USER_AGENT = "pinboard"

# SingleFile's defaults, as Zotero ships them (zotero/xpcom/singlefile.js) with two changes
# for a live board: scripts stay (the HTML item's sandbox exists to run them, and a capture
# with them removed is a dead page) and the CSP meta tag is inserted so the saved page's own
# inlined scripts are what run, not anything they might otherwise pull in. Any key here is
# overridden, one for one, by a `singlefile.json` in the project folder.
#
# Keys are spelled as the CLI's flags, not as Zotero's config: the extension tolerates the
# old `loadDeferredImages*` names through a rename table (DEPRECATED_OPTION_NAMES in its
# config.js) and the CLI does not, and the CLI has no `removeImports` or `saveFavicon` at all.
# Every key below is verified against `single-file --help` in the server tests.
DEFAULT_CAPTURE = {
    "removeHiddenElements": True,
    "removeUnusedStyles": True,
    "removeUnusedFonts": True,
    "removeFrames": True,
    "blockScripts": True,
    "blockVideos": True,
    "blockAudios": True,
    "compressHTML": True,
    "compressCSS": False,
    "loadDeferredContent": True,
    "loadDeferredContentMaxIdleTime": 1500,
    "removeAlternativeFonts": True,
    "removeAlternativeMedias": True,
    "removeAlternativeImages": True,
    "groupDuplicateImages": True,
    "saveRawPage": False,
    "includeBOM": False,
    "insertMetaCSP": True,
    "insertSingleFileComment": False,
    "includeInfobar": False,
    "filenameConflictAction": "overwrite",
    # How the headless browser decides the page is ready. SingleFile's default, networkIdle,
    # demands zero requests for 500 ms, which a page with one long-poll or analytics beacon
    # never reaches: the CLI waits out its whole 60 s load budget, warns, and captures a page
    # that is still mid-fetch (measured on a retail page: 66 s and 12 MB of half-loaded
    # assets, against 17 s and 1 MB complete). networkAlmostIdle allows two open connections,
    # so a beacon does not block it and a genuinely loading page still does.
    "browserWaitUntil": "networkAlmostIdle",
    "browserWaitUntilDelay": 100,
    "browserLoadMaxTime": 30000,
}

# Capture jobs by id. A job is {"status": "running"} until its thread finishes, then
# {"status": "done", ...} or {"status": "error", ...}; a finished job is handed out once and
# then dropped, so the map never grows past the jobs in flight.
JOBS = {}
JOBS_LOCK = threading.Lock()

# The SingleFile CLI binary. Resolved once at import; None when it is not installed, which
# every capture then reports by name instead of failing with a confusing spawn error.
SINGLE_FILE_BIN = shutil.which("single-file")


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
            if "job" in parse_qs(parsed.query):
                return self._job_status(parsed)
            return self._hash_lookup(parsed)
        if path == "/themes":
            # Theme discovery: the installed themes are whatever is in build/themes/ right now
            # — a folder holding theme.css, or a loose .css file — so dropping a new theme in
            # needs no rebuild. Returns each theme's css path and, when it has one, its palette.
            return self._themes_listing()
        if path == "/ping":
            # Liveness probe for the front end's heartbeat. No body, no disk, no cache: the
            # only way this can fail is the server not being there to answer it. Before the
            # static fallthrough so a project file named "ping" can never shadow it.
            self.send_response(204)
            self.send_header("Content-Length", "0")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            return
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

    # ---- GET /themes: list the installed themes (re-read on every request) ----
    # A theme is a folder in build/themes/ holding theme.css, plus palette.json (its TextMate
    # palette) when it has one. A loose .css file in build/themes/ — the shape themes had before
    # they were folders — is still a theme, with no palette. Each entry names the paths relative
    # to build/themes/; the client reads each theme.css's header for its metadata and fetches
    # the palette itself when a document needs it. A folder and a loose file that spell the same
    # id (a pre-folder theme left beside the folder that replaced it) are ONE theme: the folder
    # is listed, because it is the one that carries a palette.
    def _themes_listing(self):
        themes_dir = os.path.join(BUILD, "themes")
        folders, loose = [], []
        try:
            names = sorted(os.listdir(themes_dir), key=str.lower)
        except OSError:
            names = []  # no themes/ folder: an empty list, so the client falls back cleanly
        for name in names:
            path = os.path.join(themes_dir, name)
            if os.path.isdir(path):
                if not os.path.isfile(os.path.join(path, "theme.css")):
                    continue
                entry = {"id": name.lower(), "css": name + "/theme.css", "palette": None}
                if os.path.isfile(os.path.join(path, "palette.json")):
                    entry["palette"] = name + "/palette.json"
                folders.append(entry)
            elif name.lower().endswith(".css") and os.path.isfile(path):
                loose.append({"id": name[:-4].lower(), "css": name, "palette": None})
        taken = {e["id"] for e in folders}
        entries = folders + [e for e in loose if e["id"] not in taken]
        entries.sort(key=lambda e: e["id"])
        self._json(200, {"themes": entries})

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
        if "url" in qs and "job" in qs:
            return self._start_job(qs)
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

    # ---- POST /import?url=<url>&job=1: start a capture job, answer at once ----
    # The capture runs in a thread and takes seconds to a minute; the client polls
    # GET /import?job=<id>. `name`, when given, is the exact media/ file to write — a
    # re-download passes the item's current file so it is overwritten where it stands.
    def _start_job(self, qs):
        url = unquote((qs["url"] or [""])[0])
        if not url.lower().startswith(("http://", "https://")):
            return self._json(400, {"error": "unsupported scheme"})
        name = unquote((qs.get("name") or [""])[0]) or None
        # scripts=1: the item asked for the page's scripts to be kept, over the default.
        scripts = (qs.get("scripts") or [""])[0] == "1"
        job_id = secrets.token_hex(8)
        with JOBS_LOCK:
            JOBS[job_id] = {"status": "running"}
        threading.Thread(target=run_job, args=(job_id, url, name, scripts), daemon=True).start()
        _joblog(job_id, "start %s%s" % (url, ("  (overwriting %s)" % name) if name else ""))
        self._json(200, {"job": job_id})

    # ---- GET /import?job=<id>: what became of it. A finished job is answered once. ----
    def _job_status(self, parsed):
        job_id = (parse_qs(parsed.query).get("job") or [""])[0].strip()
        with JOBS_LOCK:
            job = JOBS.get(job_id)
            finished = job is not None and job.get("status") != "running"
            if finished:
                del JOBS[job_id]
        if job is None:
            return self._json(404, {"error": "unknown job"})
        self._json(200, job)


HASH_RE = re.compile(r"^[0-9a-f]{64}$")


def _url_filename(url, ctype, exts=None, fallback="image"):
    """The media/ file name for a downloaded file: the URL's last path segment (query and
    fragment dropped, sanitised), with the MIME type's extension appended when the segment has
    none — so the registry matches it by extension exactly as it would a dropped file. The
    image import passes no table and gets IMAGE_EXT (an unknown image is .img); a capture job
    passes FILE_EXT, which also knows the video, audio and PDF types."""
    seg = os.path.basename(urlparse(url).path) or fallback
    seg = SAFE_NAME.sub("_", seg).strip(" .") or fallback
    if not os.path.splitext(seg)[1]:
        seg += (exts or IMAGE_EXT).get(ctype, ".img")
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


# ---------- capture jobs ----------

def _write_media_exact(name, data):
    """Write `data` to media/<name> under that exact name, overwriting. The name is sanitised
    the way _write_media sanitises, but a collision is REPLACED, never suffixed: a re-download
    must land on the file every item already references. Written through a temp file and
    os.replace, so a reader never sees a half-written page. Returns the project-relative path,
    or None when the name sanitises to nothing."""
    name = os.path.basename(name.replace("\\", "/"))
    name = SAFE_NAME.sub("_", name).strip(" .")
    if not name:
        return None
    os.makedirs(MEDIA, exist_ok=True)
    final = os.path.join(MEDIA, name)
    fd, tmp = tempfile.mkstemp(prefix=".media.", suffix=".tmp", dir=MEDIA)
    try:
        with os.fdopen(fd, "wb") as f:
            f.write(data if isinstance(data, bytes) else data.encode("utf-8"))
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, final)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise
    return os.path.relpath(final, PROJECT).replace(os.sep, "/")


def probe(url):
    """What the server at `url` says it serves: ("page", content-type) for an HTML document,
    ("file", content-type) for anything else. Zotero's rule (xpcom/mime.js): a HEAD request
    names the type, never the URL's extension — an extension-less image or a .php page would
    otherwise be misclassified — with one exception, that a path ending in .pdf is a PDF
    however the server labels it (some answer PDFs with the wrong type). A server that refuses
    HEAD (405/501) or times out is asked with a GET whose body is closed unread."""
    # A HEAD that is refused outright (405, 501) or never answered is retried as a GET. Any
    # other HTTP status — a 404, a 403, a 500 — is the server's answer on both attempts, and
    # is raised: there is nothing to classify, and the job should say so at the probe rather
    # than limp on to a download that fails with the same status.
    try:
        ctype = _content_type(url, method="HEAD")
    except urllib.error.HTTPError as e:
        e.close()
        if e.code not in (405, 501):
            raise
        ctype = _content_type(url, method="GET")
    except (urllib.error.URLError, OSError, ValueError):
        ctype = _content_type(url, method="GET")
    ctype = (ctype or "").split(";")[0].strip().lower()
    path_seg = os.path.basename(urlparse(url).path).lower()
    if path_seg.endswith(".pdf"):
        return "file", "application/pdf"
    if ctype in ("text/html", "application/xhtml+xml"):
        return "page", ctype
    return "file", ctype


def _content_type(url, method):
    req = urllib.request.Request(url, method=method, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    with urllib.request.urlopen(req, timeout=PROBE_TIMEOUT) as r:
        ctype = r.headers.get("Content-Type") or ""
        if method == "GET":
            # Close without reading the body: the stream is abandoned, not downloaded.
            r.read(0)
        return ctype


def _joblog(job_id, msg):
    """One line on the console per phase of a capture job. A job otherwise runs in silence
    between the request that started it and the file it writes, and a 200 is never logged, so
    a user watching the terminal could not tell a running capture from a hung one."""
    sys.stderr.write("pinboard: capture %s  %s\n" % (job_id[:8], msg))
    sys.stderr.flush()


def _human_size(n):
    for unit in ("B", "KB", "MB", "GB"):
        if n < 1024 or unit == "GB":
            return "%d %s" % (n, unit) if unit == "B" else "%.0f %s" % (n, unit)
        n /= 1024.0


def run_job(job_id, url, name=None, scripts=False):
    """The thread body of a capture job: decide what the URL is, fetch it accordingly, and
    record the outcome under JOBS[job_id]. Every failure is one line on the console and an
    error status for the client; nothing here raises to the thread."""
    started = time.monotonic()
    try:
        kind, ctype = probe(url)
        _joblog(job_id, "probing %s: %s" % (url, "page (%s)" % ctype if kind == "page" else "file (%s)" % ctype))
        opts, configured = load_capture_options(PROJECT)
        if scripts:
            # The item's own choice for this one capture; the options file stays the base.
            opts["blockScripts"] = False
        executable = resolve_chromium(configured)
        if kind == "page":
            _joblog(job_id, "running single-file (Chromium: %s, scripts %s)" % (executable or "the CLI's own search", "kept" if not opts["blockScripts"] else "blocked"))
            html = CAPTURE(url, opts, executable)
            if not isinstance(html, str) or not html.strip():
                raise RuntimeError("empty capture")
            # A re-download that would overwrite a PDF item's file with a page (the site
            # now serves HTML where the PDF was) is refused, not written: the item would
            # show a PDF viewer over an HTML file.
            if name and name.lower().endswith(".pdf"):
                raise RuntimeError("not a PDF")
            fname = name or _page_filename(url, html)
            written = _write_media_exact(fname, html)
            result = {"status": "done", "kind": "page", "type": "text/html"}
        else:
            data = _download(url)
            # The .pdf rule trusts the suffix; the bytes are inspected afterwards, as Zotero does.
            if name and name.lower().endswith(".pdf") and not data.startswith(b"%PDF-"):
                raise RuntimeError("not a PDF")
            fname = name or _url_filename(url, ctype, FILE_EXT, "file")
            written = _write_media_exact(fname, data)
            result = {"status": "done", "kind": "file", "type": ctype}
        if written is None:
            raise RuntimeError("missing filename")
        result["path"] = written
        _joblog(job_id, "done: %s  (%s, %.1fs)" % (written, _human_size(os.path.getsize(os.path.join(PROJECT, written))), time.monotonic() - started))
    except Exception as e:  # noqa: BLE001 — the thread reports, never raises
        _joblog(job_id, "failed after %.1fs: %s" % (time.monotonic() - started, e))
        result = {"status": "error", "error": str(e) or e.__class__.__name__}
    with JOBS_LOCK:
        JOBS[job_id] = result


def _download(url):
    """The bytes at `url`, bounded by MAX_DOWNLOAD, with the same errors as the image import."""
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Accept": "*/*"})
    try:
        with urllib.request.urlopen(req, timeout=PROBE_TIMEOUT) as r:
            data = r.read(MAX_DOWNLOAD + 1)
    except urllib.error.HTTPError as e:
        e.close()
        raise RuntimeError("fetch failed (HTTP %d)" % e.code)
    except (urllib.error.URLError, OSError, ValueError) as e:
        raise RuntimeError("fetch failed (%s)" % e)
    if len(data) > MAX_DOWNLOAD:
        raise RuntimeError("too large")
    return data


def _page_filename(url, html):
    """The media/ name of a captured page: its <title>, or else the host, sanitised, .html."""
    m = re.search(r"<title[^>]*>(.*?)</title>", html, re.I | re.S)
    title = re.sub(r"\s+", " ", m.group(1)).strip() if m else ""
    if not title:
        title = urlparse(url).netloc or "page"
    return SAFE_NAME.sub("_", title).strip(" .")[:80] + ".html"


# ---- the SingleFile CLI ----
# The runner is one function so the tests can replace it (server.CAPTURE = fake) and prove
# every branch without a browser. It is the one place pinboard starts a process: the CLI's
# command-line flags are stable across its versions, which its programmatic API is not.
def CAPTURE(url, opts, executable):  # noqa: N802 — a replaceable hook, read by name
    """Run `single-file <url> --dump-content` with every option as a --kebab-case flag and
    return the page it prints. A missing CLI, a non-zero exit, or a timeout is a RuntimeError
    carrying the CLI's own last words, so the console line says why."""
    if not SINGLE_FILE_BIN:
        raise RuntimeError("single-file is not installed")
    cmd = [SINGLE_FILE_BIN, url, "--dump-content", "--filename-template={page-title}.html"]
    for key, value in opts.items():
        cmd.append("--%s=%s" % (_kebab(key), _flag_value(value)))
    if executable:
        cmd.append("--browser-executable-path=" + executable)
    # stderr goes to our console as it comes: the CLI's own words are the diagnosis of a slow
    # or failed capture ("The browser executable was not found at …", a net:: error), and
    # a 300-char tail of them lost more than it kept. Only stdout, the page, is captured.
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=None, text=True, timeout=CAPTURE_TIMEOUT, cwd=PROJECT)
    except subprocess.TimeoutExpired:
        raise RuntimeError("capture timed out after %ds" % CAPTURE_TIMEOUT)
    except OSError as e:
        raise RuntimeError("could not start single-file: %s" % e)
    if p.returncode != 0:
        raise RuntimeError("single-file exited with %d (its message is above)" % p.returncode)
    return p.stdout


def _kebab(key):
    """camelCase → the CLI's kebab-case. A run of capitals is one word (compressHTML →
    compress-html, insertMetaCSP → insert-meta-csp), which a per-letter split would shred."""
    return re.sub(r"(?<!^)(?=[A-Z][a-z])|(?<=[a-z])(?=[A-Z])", "-", key).lower()


def _flag_value(value):
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, (list, tuple)):
        # A repeatable option (--browser-args) takes a JSON array; str() would give Python's
        # single-quoted rendering, which the CLI rejects.
        return json.dumps(list(value))
    return str(value)


def resolve_chromium(executable):
    """The Chromium the CLI should drive: the configured path, else $CHROME_PATH, else None
    (the CLI searches its own default install paths). A configured path that is not a file
    is an error naming it — silently falling through would hide a typo behind a browser the
    user did not mean to use."""
    if executable:
        if not os.path.isfile(executable):
            raise RuntimeError("browserExecutablePath is not a file: %s" % executable)
        return executable
    return os.environ.get("CHROME_PATH") or None


def load_capture_options(project):
    """(options, browserExecutablePath): DEFAULT_CAPTURE with every key of a singlefile.json
    in the project folder applied over it. A malformed file keeps the defaults and says so
    once on the console; read at job start, so a dropped-in file needs no restart."""
    opts = dict(DEFAULT_CAPTURE)
    executable = None
    path = os.path.join(project, "singlefile.json")
    if not os.path.isfile(path):
        return opts, executable
    try:
        with open(path, encoding="utf-8") as f:
            user = json.load(f)
        if not isinstance(user, dict):
            raise ValueError("not an object")
    except (OSError, ValueError) as e:
        sys.stderr.write("pinboard: singlefile.json ignored (%s)\n" % e)
        return opts, executable
    executable = user.pop("browserExecutablePath", None) or None
    opts.update(user)
    return opts, executable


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
