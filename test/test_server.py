"""Tests for server.py: /save atomic write, /import traversal safety, HTTP Range, 404s.

Run:  python3 -m unittest test_server
"""
import json
import hashlib
import os
import shutil
import socket
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


class ServerTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="pinboard-test-")
        cls.old_cwd = os.getcwd()
        os.chdir(cls.tmp)
        os.makedirs("build")
        with open("build/index.html", "w") as f:
            f.write("<html>pinboard</html>")
        os.makedirs("media")
        cls.data = bytes(range(256)) * 64  # 16384 bytes
        with open("media/clip.bin", "wb") as f:
            f.write(cls.data)

        import server
        cls.server_mod = server
        # Rebind module-level paths to the temp project (they were computed at import).
        server.PROJECT = os.path.realpath(cls.tmp)
        server.BUILD = os.path.join(server.PROJECT, "build")
        server.MEDIA = os.path.join(server.PROJECT, "media")
        server.BOARD = os.path.join(server.PROJECT, "board.json")

        cls.port = free_port()
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", cls.port), server.Handler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        os.chdir(cls.old_cwd)
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def url(self, path):
        return "http://127.0.0.1:%d%s" % (self.port, path)

    def read(self, rel):
        with open(os.path.join(self.tmp, rel), "rb") as f:
            return f.read()

    def get(self, path, headers=None):
        req = urllib.request.Request(self.url(path), headers=headers or {})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            e.close()
            return e.code, dict(e.headers), body

    def post(self, path, body, headers=None):
        req = urllib.request.Request(self.url(path), data=body, headers=headers or {}, method="POST")
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, dict(r.headers), r.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            e.close()
            return e.code, dict(e.headers), body

    def setUp(self):
        # The class shares one temp project, so the /themes tests each start from a clean
        # themes/ folder rather than inheriting whatever a previous test dropped in.
        shutil.rmtree(os.path.join(self.tmp, "build", "themes"), ignore_errors=True)

    # ---- static ----

    def test_themes_lists_css_files_in_build_themes(self):
        os.makedirs(os.path.join(self.tmp, "build", "themes"), exist_ok=True)
        for name in ("sonokai.css", "one-light.css", "notes.txt", "sonokai-default.json"):
            with open(os.path.join(self.tmp, "build", "themes", name), "w") as f:
                f.write("/* theme name=X mode=dark tm=y */" if name.endswith(".css") else "x")
        status, headers, body = self.get("/themes")
        self.assertEqual(status, 200)
        self.assertTrue(headers["Content-Type"].startswith("application/json"))
        self.assertEqual(json.loads(body), {"files": ["one-light.css", "sonokai.css"]}, "only .css files, sorted")

    def test_themes_listing_is_reread_so_a_dropped_in_theme_needs_no_restart(self):
        themes_dir = os.path.join(self.tmp, "build", "themes")
        os.makedirs(themes_dir, exist_ok=True)
        with open(os.path.join(themes_dir, "sonokai.css"), "w") as f:
            f.write("/* theme name=Sonokai mode=dark tm=sonokai */")
        before = json.loads(self.get("/themes")[2])
        with open(os.path.join(themes_dir, "sepia.css"), "w") as f:
            f.write("/* theme name=Sepia mode=dark tm=sonokai */")
        after = json.loads(self.get("/themes")[2])
        self.assertEqual(before, {"files": ["sonokai.css"]})
        self.assertEqual(after, {"files": ["sepia.css", "sonokai.css"]}, "the new file is listed on the next request")

    def test_themes_without_a_themes_folder_is_an_empty_list_not_an_error(self):
        self.assertEqual(json.loads(self.get("/themes")[2]), {"files": []})

    def test_index_served_at_root(self):
        status, headers, body = self.get("/")
        self.assertEqual(status, 200)
        self.assertIn(b"pinboard", body)
        self.assertTrue(headers["Content-Type"].startswith("text/html"))

    def test_missing_board_is_204_not_404(self):
        # Other tests may have saved a board already; start from "no board".
        try:
            os.unlink(os.path.join(self.tmp, "board.json"))
        except FileNotFoundError:
            pass
        status, _, body = self.get("/board.json")
        self.assertEqual(status, 204)
        self.assertEqual(body, b"")
        self.post("/save", b'{"n": 1}')
        self.assertEqual(self.get("/board.json")[0], 200)   # once saved, it's a normal file

    def test_missing_file_404(self):
        self.assertEqual(self.get("/media/nope.bin")[0], 404)
        self.assertEqual(self.get("/build/missing.js")[0], 404)

    def test_build_assets_served_at_root(self):
        with open(os.path.join(self.tmp, "build", "bundle.js"), "w") as f:
            f.write("export {}")
        status, headers, body = self.get("/bundle.js")
        self.assertEqual(status, 200)
        self.assertIn(b"export", body)
        # project files win over build/ for the same name
        with open(os.path.join(self.tmp, "bundle.js"), "w") as f:
            f.write("root wins")
        self.assertEqual(self.get("/bundle.js")[2], b"root wins")

    def test_mjs_is_javascript(self):
        with open(os.path.join(self.tmp, "build", "x.mjs"), "w") as f:
            f.write("export const x = 1;")
        status, headers, _ = self.get("/build/x.mjs")
        self.assertEqual(status, 200)
        self.assertIn("javascript", headers["Content-Type"])

    # ---- Range ----
    def test_full_get_has_accept_ranges(self):
        status, headers, body = self.get("/media/clip.bin")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Accept-Ranges"], "bytes")
        self.assertEqual(body, self.data)

    def test_range_start_end(self):
        status, headers, body = self.get("/media/clip.bin", {"Range": "bytes=100-199"})
        self.assertEqual(status, 206)
        self.assertEqual(headers["Content-Range"], "bytes 100-199/%d" % len(self.data))
        self.assertEqual(headers["Content-Length"], "100")
        self.assertEqual(body, self.data[100:200])

    def test_range_open_ended(self):
        status, headers, body = self.get("/media/clip.bin", {"Range": "bytes=16000-"})
        self.assertEqual(status, 206)
        self.assertEqual(headers["Content-Range"], "bytes 16000-16383/16384")
        self.assertEqual(body, self.data[16000:])

    def test_range_suffix(self):
        status, headers, body = self.get("/media/clip.bin", {"Range": "bytes=-100"})
        self.assertEqual(status, 206)
        self.assertEqual(headers["Content-Range"], "bytes 16284-16383/16384")
        self.assertEqual(body, self.data[-100:])

    def test_range_unsatisfiable_416(self):
        status, headers, _ = self.get("/media/clip.bin", {"Range": "bytes=99999-"})
        self.assertEqual(status, 416)
        self.assertEqual(headers["Content-Range"], "bytes */16384")

    # ---- /save ----
    def test_save_writes_board_json(self):
        payload = {"version": 1, "tabs": []}
        status, _, body = self.post("/save", json.dumps(payload).encode())
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["ok"], True)
        with open(os.path.join(self.tmp, "board.json")) as f:
            self.assertEqual(json.load(f), payload)

    def test_save_rejects_invalid_json_and_keeps_old_file(self):
        before = self.read("board.json")
        status, _, _ = self.post("/save", b"{not json")
        self.assertEqual(status, 400)
        self.assertEqual(self.read("board.json"), before)

    def test_save_leaves_no_temp_files(self):
        self.post("/save", b'{"ok": 1}')
        leftovers = [p for p in os.listdir(self.tmp) if p.startswith(".board.")]
        self.assertEqual(leftovers, [])

    def test_save_overwrites_existing_file(self):
        self.post("/save", b'{"n": 1}')
        self.post("/save", b'{"n": 2}')
        self.assertEqual(json.loads(self.read("board.json")), {"n": 2})

    # ---- /import ----
    def test_import_writes_under_media(self):
        status, _, body = self.post("/import?name=" + urllib.parse.quote("two words.png"), b"\x89PNG fake")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/two words.png")
        with open(os.path.join(self.tmp, "media", "two words.png"), "rb") as f:
            self.assertEqual(f.read(), b"\x89PNG fake")

    def test_import_collision_gets_suffix(self):
        self.post("/import?name=dup.txt", b"one")
        status, _, body = self.post("/import?name=dup.txt", b"two")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/dup (1).txt")
        with open(os.path.join(self.tmp, "media", "dup.txt"), "rb") as f:
            self.assertEqual(f.read(), b"one")
        with open(os.path.join(self.tmp, "media", "dup (1).txt"), "rb") as f:
            self.assertEqual(f.read(), b"two")

    def test_import_rejects_traversal(self):
        for bad in ("../evil.txt", "..%2Fevil.txt", "media/../../evil.txt", "/etc/evil.txt", "....//....//evil.txt"):
            status, _, body = self.post("/import?name=" + urllib.parse.quote(bad, safe=""), b"x")
            path = json.loads(body).get("path", "")
            self.assertEqual(status, 200, bad)
            self.assertTrue(path.startswith("media/"), (bad, path))
            self.assertFalse(os.path.exists(os.path.join(self.tmp, "evil.txt")), bad)
            self.assertFalse(os.path.exists(os.path.join(self.tmp, "..", "evil.txt")), bad)
        self.assertFalse(os.path.exists("/etc/evil.txt"))

    def test_import_missing_name_400(self):
        self.assertEqual(self.post("/import", b"x")[0], 400)

    def test_import_never_writes_outside_media(self):
        self.post("/save", b'{"sentinel": true}')
        self.post("/import?name=../board.json", b"pwn")
        self.assertNotEqual(self.read("board.json"), b"pwn")

    # ---- /import?hash= (de-dupe lookup) ----
    def _sha(self, data):
        return hashlib.sha256(data).hexdigest()

    def _lookup(self, digest, body=None):
        # The lookup is a GET (no body). `body` given → POST (hash must be ignored).
        if body is None:
            return self.get("/import?hash=" + digest)
        return self.post("/import?hash=" + digest, body)

    def test_hash_lookup_hit(self):
        status, _, body = self._lookup(self._sha(b"unique-dedupe-bytes"))
        self.assertEqual(status, 200)  # nothing there yet: a miss is 200 + null, not 404
        self.assertIsNone(json.loads(body)["path"])
        status, _, body = self.post("/import?name=dedupe-hit.txt", b"unique-dedupe-bytes")
        self.assertEqual(json.loads(body)["path"], "media/dedupe-hit.txt")
        status, _, body = self._lookup(self._sha(b"unique-dedupe-bytes"))
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/dedupe-hit.txt")

    def test_hash_lookup_miss_is_200_null(self):
        # Chromium logs every 404 as a console error; a first-time import is always a
        # miss, so a miss must not be a 404 or every import looks like a failure.
        status, _, body = self._lookup(self._sha(b"never-imported" * 5))
        self.assertEqual(status, 200)
        self.assertIsNone(json.loads(body)["path"])

    def test_hash_lookup_rejects_bad_hash(self):
        # Malformed digests are a 400, never a scan. (Encoded: a raw quote/space would
        # make the URL itself invalid before the request is even sent.)
        for bad in ("zz", "abc" * 30, "'; drop table"):
            status, _, body = self.get("/import?hash=" + urllib.parse.quote(bad, safe=""))
            self.assertEqual(status, 400, bad)
            self.assertIn(b"bad hash", body)

    def test_hash_lookup_accepts_uppercase_hex(self):
        # Uppercase is a valid spelling of a sha256; it is normalised, then looked up.
        data = b"upper-case-digest"
        self.post("/import?name=upper.txt", data)
        status, _, body = self.get("/import?hash=" + self._sha(data).upper())
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/upper.txt")

    def test_hash_lookup_post_with_body_is_upload(self):
        # POST /import with a body is a normal upload; any hash on the query is ignored.
        status, _, body = self.post("/import?hash=" + "0" * 64 + "&name=with-body.txt", b"payload")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/with-body.txt")
        self.assertEqual(self.read("media/with-body.txt"), b"payload")

    def test_hash_lookup_ignores_symlink_outside_media(self):
        # A symlink inside media/ pointing at a file OUTSIDE it must never be handed
        # back, even when its bytes match the requested hash.
        sentinel = b'{"sentinel": "hash-symlink"}'
        self.post("/save", sentinel)
        digest = self._sha(sentinel)
        link = os.path.join(self.tmp, "media", "sneaky.txt")
        try:
            os.symlink(os.path.join(self.tmp, "board.json"), link)
        except (OSError, NotImplementedError):
            self.skipTest("symlinks not supported")
        try:
            status, _, body = self._lookup(digest)
            self.assertEqual(status, 200)
            # The symlink's target is outside media/, so it is simply not a match.
            self.assertIsNone(json.loads(body)["path"])
            self.assertNotIn(b"board.json", body)
        finally:
            os.unlink(link)

    def test_import_same_name_different_bytes_still_suffixes(self):
        self.post("/import?name=collide.bin", b"AAA")
        status, _, body = self.post("/import?name=collide.bin", b"BBB")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/collide (1).bin")
        # And the de-dupe lookup finds the FIRST one for "AAA" and nothing for "CCC".
        self.assertEqual(json.loads(self._lookup(self._sha(b"AAA"))[2])["path"], "media/collide.bin")
        self.assertIsNone(json.loads(self._lookup(self._sha(b"CCC"))[2])["path"])

    # ---- /import?path= : a file path pasted from a file manager ----

    def test_import_path_copies_a_local_file_into_media(self):
        # A file OUTSIDE media/ (here, the project root) is copied in by its path.
        with open(os.path.join(self.tmp, "pasted-note.txt"), "w") as f:
            f.write("hello from a path")
        status, _, body = self.post("/import?path=" + urllib.parse.quote(os.path.join(self.tmp, "pasted-note.txt")), b"")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/pasted-note.txt")
        self.assertEqual(self.read("media/pasted-note.txt"), b"hello from a path")
        # The original is untouched: the file is copied, never moved.
        self.assertTrue(os.path.exists(os.path.join(self.tmp, "pasted-note.txt")))

    def test_import_path_expands_a_leading_tilde(self):
        with open(os.path.join(self.tmp, "tilde-file.txt"), "w") as f:
            f.write("home")
        real = os.path.expanduser
        os.path.expanduser = lambda p: os.path.join(self.tmp, "tilde-file.txt") if p.startswith("~") else real(p)
        try:
            status, _, body = self.post("/import?path=" + urllib.parse.quote("~/tilde-file.txt"), b"")
        finally:
            os.path.expanduser = real
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/tilde-file.txt")

    def test_import_path_missing_is_404(self):
        status, _, body = self.post("/import?path=" + urllib.parse.quote("/nonexistent/dir/file.txt"), b"")
        self.assertEqual(status, 404)
        self.assertEqual(json.loads(body)["error"], "not found")

    def test_import_path_directory_is_400(self):
        os.makedirs(os.path.join(self.tmp, "a-directory"), exist_ok=True)
        status, _, body = self.post("/import?path=" + urllib.parse.quote(os.path.join(self.tmp, "a-directory")), b"")
        self.assertEqual(status, 400)
        self.assertEqual(json.loads(body)["error"], "not a regular file")

    def test_import_path_relative_is_400(self):
        status, _, body = self.post("/import?path=relative/file.txt", b"")
        self.assertEqual(status, 400)
        self.assertEqual(json.loads(body)["error"], "path must be absolute")

    def test_import_path_empty_is_400(self):
        status, _, body = self.post("/import?path=", b"")
        self.assertEqual(status, 400)
        self.assertEqual(json.loads(body)["error"], "missing path")


class ImportUrlTest(unittest.TestCase):
    """POST /import?url= : a remote image fetched into media/ at paste time.

    A tiny image server on a free port stands in for the web, so no test touches the network.
    """

    PNG = b"\x89PNG fake but labelled"

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="pinboard-url-test-")
        cls.old_cwd = os.getcwd()
        os.chdir(cls.tmp)
        os.makedirs("build")
        os.makedirs("media")

        import server
        cls.server_mod = server
        server.PROJECT = os.path.realpath(cls.tmp)
        server.BUILD = os.path.join(server.PROJECT, "build")
        server.MEDIA = os.path.join(server.PROJECT, "media")

        # The "web": replies are chosen by path. /pic.png is an image; /page is HTML;
        # /big.png claims an image type but is larger than MAX_DOWNLOAD.
        class Web(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                if self.path.startswith("/pic.png"):
                    self._reply("image/png", cls.PNG)
                elif self.path.startswith("/noext"):
                    self._reply("image/jpeg", b"\xff\xd8 jpeg")
                elif self.path.startswith("/page"):
                    self._reply("text/html", b"<html>not an image</html>")
                elif self.path.startswith("/big.png"):
                    self._reply("image/png", b"\x00" * (server.MAX_DOWNLOAD + 10))
                else:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()

            def _reply(self, ctype, data):
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        cls.web = ThreadingHTTPServer(("127.0.0.1", 0), Web)
        cls.web_port = cls.web.server_address[1]
        cls.web_thread = threading.Thread(target=cls.web.serve_forever, daemon=True)
        cls.web_thread.start()

        cls.port = free_port()
        cls.httpd = server.ThreadingHTTPServer(("127.0.0.1", cls.port), server.Handler)
        cls.thread = threading.Thread(target=cls.httpd.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.web.shutdown()
        cls.web.server_close()
        os.chdir(cls.old_cwd)
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def post(self, path):
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (self.port, path), data=b"", method="POST")
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            e.close()
            return e.code, body

    def read(self, rel):
        with open(os.path.join(self.tmp, rel), "rb") as f:
            return f.read()

    def url(self, path="/"):
        return "http://127.0.0.1:%d%s" % (self.web_port, path)

    def test_import_url_downloads_an_image_into_media(self):
        status, body = self.post("/import?url=" + urllib.parse.quote(self.url("/pic.png")))
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/pic.png")
        self.assertEqual(self.read("media/pic.png"), self.PNG)

    def test_import_url_strips_the_query_string_from_the_name(self):
        status, body = self.post("/import?url=" + urllib.parse.quote(self.url("/pic.png?c=ex-abc_123&x=1")))
        self.assertEqual(status, 200)
        name = json.loads(body)["path"]
        # Same segment as the first test, so it is collision-suffixed — but never carries "?".
        self.assertTrue(name.startswith("media/pic"), name)
        self.assertNotIn("?", name)
        self.assertNotIn("c=ex", name)

    def test_import_url_adds_the_mime_extension_when_the_url_has_none(self):
        status, body = self.post("/import?url=" + urllib.parse.quote(self.url("/noext?id=7")))
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/noext.jpg")

    def test_import_url_rejects_an_html_reply_with_415(self):
        status, body = self.post("/import?url=" + urllib.parse.quote(self.url("/page")))
        self.assertEqual(status, 415)
        self.assertEqual(json.loads(body)["error"], "not an image")
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "media", "page")))

    def test_import_url_rejects_a_non_http_scheme_with_400(self):
        for bad in ("file:///etc/passwd", "ftp://example.com/x.png", "gopher://x"):
            status, body = self.post("/import?url=" + urllib.parse.quote(bad))
            self.assertEqual(status, 400, bad)
            self.assertEqual(json.loads(body)["error"], "unsupported scheme", bad)

    def test_import_url_unreachable_is_502(self):
        # A port that was free a moment ago and is now closed: nothing listens there.
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        dead = s.getsockname()[1]
        s.close()
        status, body = self.post("/import?url=" + urllib.parse.quote("http://127.0.0.1:%d/x.png" % dead))
        self.assertEqual(status, 502)
        self.assertEqual(json.loads(body)["error"], "fetch failed")

    def test_import_url_404_is_502(self):
        status, body = self.post("/import?url=" + urllib.parse.quote(self.url("/missing.png")))
        self.assertEqual(status, 502)
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "media", "missing.png")))

    def test_import_url_refuses_an_oversized_image_with_413(self):
        status, body = self.post("/import?url=" + urllib.parse.quote(self.url("/big.png")))
        self.assertEqual(status, 413)
        self.assertEqual(json.loads(body)["error"], "too large")
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "media", "big.png")))

    def test_import_url_empty_is_400(self):
        status, body = self.post("/import?url=")
        self.assertEqual(status, 400)


if __name__ == "__main__":
    unittest.main()
