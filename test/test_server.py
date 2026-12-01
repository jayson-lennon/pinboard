"""Tests for server.py: /save atomic write, /import traversal safety, HTTP Range, 404s.

Run:  python3 -m unittest test_server
"""
import json
import hashlib
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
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

    def test_themes_lists_theme_folders_with_their_css_and_palette(self):
        themes = os.path.join(self.tmp, "build", "themes")
        for name in ("sonokai", "one-light"):
            os.makedirs(os.path.join(themes, name), exist_ok=True)
            with open(os.path.join(themes, name, "theme.css"), "w") as f:
                f.write("/* theme name=%s mode=dark */" % name.title())
            with open(os.path.join(themes, name, "palette.json"), "w") as f:
                f.write(json.dumps({"name": name, "tokenColors": []}))
        status, headers, body = self.get("/themes")
        self.assertEqual(status, 200)
        self.assertEqual(headers["Content-Type"], "application/json")
        self.assertEqual(json.loads(body), {"themes": [
            {"id": "one-light", "css": "one-light/theme.css", "palette": "one-light/palette.json"},
            {"id": "sonokai", "css": "sonokai/theme.css", "palette": "sonokai/palette.json"},
        ]}, "a folder holding theme.css is a theme, listed by id and sorted")

    def test_themes_listing_omits_the_palette_of_a_folder_without_one(self):
        themes = os.path.join(self.tmp, "build", "themes")
        os.makedirs(os.path.join(themes, "bare"), exist_ok=True)
        with open(os.path.join(themes, "bare", "theme.css"), "w") as f:
            f.write("/* theme name=Bare mode=dark */")
        self.assertEqual(json.loads(self.get("/themes")[2]), {"themes": [
            {"id": "bare", "css": "bare/theme.css", "palette": None},
        ]}, "a folder with theme.css but no palette.json is a theme with no palette")

    def test_themes_listing_ignores_a_folder_without_theme_css_and_non_theme_files(self):
        themes = os.path.join(self.tmp, "build", "themes")
        os.makedirs(os.path.join(themes, "not-a-theme"), exist_ok=True)
        with open(os.path.join(themes, "not-a-theme", "readme.txt"), "w") as f:
            f.write("x")
        for name in ("notes.txt", "palette.json"):
            with open(os.path.join(themes, name), "w") as f:
                f.write("x")
        self.assertEqual(json.loads(self.get("/themes")[2]), {"themes": []}, "only a folder with theme.css, or a loose .css, is a theme")

    def test_a_folder_and_a_loose_file_with_the_same_id_are_one_theme_and_the_folder_wins(self):
        themes = os.path.join(self.tmp, "build", "themes")
        os.makedirs(os.path.join(themes, "sepia"), exist_ok=True)
        for name, text in (("theme.css", "/* theme name=Sepia mode=dark */"), ("palette.json", '{"name": "sepia", "tokenColors": []}')):
            with open(os.path.join(themes, "sepia", name), "w") as f:
                f.write(text)
        with open(os.path.join(themes, "sepia.css"), "w") as f:
            f.write("/* theme name=Sepia mode=dark */")
        self.assertEqual(json.loads(self.get("/themes")[2]), {"themes": [
            {"id": "sepia", "css": "sepia/theme.css", "palette": "sepia/palette.json"},
        ]}, "the loose file is shadowed by the folder of the same id, never the other way round")

    def test_themes_listing_still_lists_a_loose_css_file_with_no_palette(self):
        themes = os.path.join(self.tmp, "build", "themes")
        os.makedirs(themes, exist_ok=True)
        with open(os.path.join(themes, "legacy.css"), "w") as f:
            f.write("/* theme name=Legacy mode=dark */")
        self.assertEqual(json.loads(self.get("/themes")[2]), {"themes": [
            {"id": "legacy", "css": "legacy.css", "palette": None},
        ]}, "the pre-folder shape is still a theme — it simply has no palette")

    def test_themes_listing_is_reread_so_a_dropped_in_theme_needs_no_restart(self):
        themes_dir = os.path.join(self.tmp, "build", "themes")
        os.makedirs(os.path.join(themes_dir, "sonokai"), exist_ok=True)
        with open(os.path.join(themes_dir, "sonokai", "theme.css"), "w") as f:
            f.write("/* theme name=Sonokai mode=dark */")
        before = json.loads(self.get("/themes")[2])
        os.makedirs(os.path.join(themes_dir, "sepia"), exist_ok=True)
        for name, text in (("theme.css", "/* theme name=Sepia mode=dark */"), ("palette.json", '{"name": "sepia", "tokenColors": []}')):
            with open(os.path.join(themes_dir, "sepia", name), "w") as f:
                f.write(text)
        after = json.loads(self.get("/themes")[2])
        self.assertEqual([t["id"] for t in before["themes"]], ["sonokai"])
        self.assertEqual([t["id"] for t in after["themes"]], ["sepia", "sonokai"], "the new folder is listed on the next request")
        self.assertEqual(after["themes"][0]["palette"], "sepia/palette.json")

    def test_themes_without_a_themes_folder_is_an_empty_list_not_an_error(self):
        self.assertEqual(json.loads(self.get("/themes")[2]), {"themes": []})

    def test_a_theme_folders_palette_is_served_at_its_listed_path(self):
        themes = os.path.join(self.tmp, "build", "themes")
        os.makedirs(os.path.join(themes, "sonokai"), exist_ok=True)
        with open(os.path.join(themes, "sonokai", "palette.json"), "w") as f:
            f.write('{"name": "sonokai", "tokenColors": []}')
        status, headers, body = self.get("/themes/sonokai/palette.json")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["name"], "sonokai", "the palette is an ordinary static file under build/, served at its listed path")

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

    def test_ping_is_204_with_no_body(self):
        status, headers, body = self.get("/ping")
        self.assertEqual(status, 204, "the heartbeat's probe is answered 'alive, nothing to say'")
        self.assertEqual(body, b"")
        self.assertEqual(headers["Cache-Control"], "no-store", "a cached answer would hide a dead server")

    def test_ping_answers_head_like_get(self):
        req = urllib.request.Request(self.url("/ping"), method="HEAD")
        with urllib.request.urlopen(req) as r:
            self.assertEqual(r.status, 204)
            self.assertEqual(r.read(), b"", "a HEAD never carries the body do_GET did not write")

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


class _Console:
    """A sys.stderr stand-in that keeps what was written to it. Thread-safe: a job's
    phase lines come from a worker thread while the test thread runs the client."""

    def __init__(self):
        self._buf = []
        self._lock = threading.Lock()

    def write(self, s):
        with self._lock:
            self._buf.append(s)

    def flush(self):
        pass

    def text(self):
        with self._lock:
            return "".join(self._buf)


class ImportJobTest(unittest.TestCase):
    """POST /import?url=…&job=1 + GET /import?job=<id>: a web address pasted as text.

    The server HEADs the URL (Zotero's rule) and either captures a page with the SingleFile
    CLI or downloads a file. The CLI is replaced by a fake runner, so no browser runs here;
    the real capture is proved once in the e2e tier. A tiny web server on a free port stands
    in for the site.
    """

    PAGE = b"<html><head><title>Job Page</title></head><body>hi</body></html>"

    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp(prefix="pinboard-job-test-")
        cls.old_cwd = os.getcwd()
        os.chdir(cls.tmp)
        os.makedirs("build")
        os.makedirs("media")

        import server
        cls.server_mod = server
        server.PROJECT = os.path.realpath(cls.tmp)
        server.BUILD = os.path.join(server.PROJECT, "build")
        server.MEDIA = os.path.join(server.PROJECT, "media")
        server.BOARD = os.path.join(server.PROJECT, "board.json")

        # The "web": /page is HTML; /noext is an image with no extension in its path;
        # /x.pdf claims to be HTML (a mislabelling site); /nohead refuses HEAD with 405;
        # /miss is not found. Every request is recorded so a test can assert HEAD-then-GET.
        cls.requests = []  # (method, path) per request; cleared per test in setUp

        class Web(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                cls.requests.append(("GET", self.path))
                self._reply(self.path)

            def do_HEAD(self):
                cls.requests.append(("HEAD", self.path))
                if self.path.startswith("/nohead"):
                    self.send_response(405)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self._reply(self.path, head=True)

            def _reply(self, path, head=False):
                ctype, data = None, b""
                if path.startswith("/page"):
                    ctype, data = "text/html; charset=utf-8", cls.PAGE
                elif path.startswith("/noext"):
                    ctype, data = "image/jpeg", b"\xff\xd8 jpeg"
                elif path.startswith("/x.pdf"):
                    ctype, data = "text/html", cls.PAGE
                elif path.startswith("/nohead"):
                    ctype, data = "text/html", cls.PAGE
                elif path.startswith("/doc.pdf"):
                    ctype, data = "application/pdf", b"%PDF-1.4 fake"
                elif path.startswith("/clip.mp4"):
                    ctype, data = "video/mp4", b"\x00\x00 fake mp4"
                else:
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self.send_response(200)
                self.send_header("Content-Type", ctype)
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                if not head:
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

    def setUp(self):
        self.server_mod.JOBS.clear()
        # The console, captured: a job logs its phases from its own thread, so the sink
        # serialises writes and the test reads it only after the job has answered.
        self._sink = _Console()
        self._old_stderr = sys.stderr
        sys.stderr = self._sink
        shutil.rmtree(os.path.join(self.tmp, "media"), ignore_errors=True)
        os.makedirs(os.path.join(self.tmp, "media"))
        self.requests.clear()
        # The fake runner: records its call and returns a page (or raises when told to).
        self.calls = []
        self.runner_result = "<html><head><title>Fake Capture</title></head><body>fake</body></html>"

        def fake_capture(url, opts, executable):
            self.calls.append((url, dict(opts), executable))
            if isinstance(self.runner_result, Exception):
                raise self.runner_result
            return self.runner_result

        self._real_capture = self.server_mod.CAPTURE
        self._real_bin = self.server_mod.SINGLE_FILE_BIN
        self.server_mod.CAPTURE = fake_capture
        self._old_chrome = os.environ.pop("CHROME_PATH", None)

    def tearDown(self):
        # No job of this test may still be running when the next one wipes media/.
        self.wait_for_idle()
        sys.stderr = self._old_stderr
        self.server_mod.CAPTURE = self._real_capture
        self.server_mod.SINGLE_FILE_BIN = self._real_bin
        if self._old_chrome is not None:
            os.environ["CHROME_PATH"] = self._old_chrome
        for f in ("singlefile.json",):
            try:
                os.remove(os.path.join(self.tmp, f))
            except OSError:
                pass

    def console(self):
        return self._sink.text()

    # ---- helpers ----

    def post(self, path):
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (self.port, path), data=b"", method="POST")
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            e.close()
            return e.code, body

    def get(self, path):
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (self.port, path))
        try:
            with urllib.request.urlopen(req) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            e.close()
            return e.code, body

    def url(self, path="/"):
        return "http://127.0.0.1:%d%s" % (self.web_port, path)

    def read(self, rel):
        with open(os.path.join(self.tmp, rel), "rb") as f:
            return f.read()

    def start(self, url, name=None, scripts=False):
        """Start a job and return its id."""
        path = "/import?url=" + urllib.parse.quote(url) + "&job=1"
        if name:
            path += "&name=" + urllib.parse.quote(name)
        if scripts:
            path += "&scripts=1"
        status, body = self.post(path)
        self.assertEqual(status, 200, body)
        return json.loads(body)["job"]

    def wait(self, job_id):
        """Poll a job until it is finished; return the final reply as a dict."""
        for _ in range(200):
            status, body = self.get("/import?job=" + job_id)
            if status == 200 and json.loads(body).get("status") != "running":
                return json.loads(body)
            time.sleep(0.02)
        self.fail("job %s never finished" % job_id)

    def wait_for_idle(self):
        """Wait until no job is running (for a test that never reads the reply)."""
        for _ in range(200):
            with self.server_mod.JOBS_LOCK:
                if all(j.get("status") != "running" for j in self.server_mod.JOBS.values()):
                    return
            time.sleep(0.02)

    # ---- routing ----

    def test_a_page_url_is_captured_and_the_runner_gets_the_url_and_options(self):
        job = self.start(self.url("/page"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "done")
        self.assertEqual(reply["kind"], "page")
        self.assertEqual(reply["type"], "text/html")
        self.assertEqual(reply["path"], "media/Fake Capture.html")
        self.assertEqual(self.read("media/Fake Capture.html").decode("utf-8"), self.runner_result)
        self.assertEqual(len(self.calls), 1)
        url, opts, executable = self.calls[0]
        self.assertEqual(url, self.url("/page"))
        self.assertEqual(opts["blockScripts"], True, "scripts are blocked by default: a snapshot, not a live app")
        self.assertEqual(opts["insertMetaCSP"], True)
        self.assertEqual(opts["loadDeferredContent"], True)
        self.assertEqual(executable, None)

    def test_the_answer_comes_at_once_and_the_job_is_running_first(self):
        # The POST answers with a job id before the capture has had any time to run, so the
        # first poll is legal whatever it says; and a finished job is answered once, so the
        # poll that reads the final reply is the one that consumes it.
        job = self.start(self.url("/noext?id=7"))   # a file job: quick, no runner
        status, body = self.get("/import?job=" + job)
        self.assertEqual(status, 200)
        reply = json.loads(body)
        self.assertIn(reply["status"], ("running", "done", "error"))
        final = reply if reply["status"] != "running" else self.wait(job)
        self.assertEqual(final["status"], "done", final)

    def test_an_image_url_is_downloaded_and_the_runner_is_never_called(self):
        job = self.start(self.url("/noext?id=7"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "done")
        self.assertEqual(reply["kind"], "file")
        self.assertEqual(reply["type"], "image/jpeg")
        self.assertEqual(reply["path"], "media/noext.jpg")
        self.assertEqual(self.read("media/noext.jpg"), b"\xff\xd8 jpeg")
        self.assertEqual(self.calls, [])

    def test_a_video_url_is_downloaded_as_a_file(self):
        job = self.start(self.url("/clip.mp4"))
        reply = self.wait(job)
        self.assertEqual(reply["kind"], "file")
        self.assertEqual(reply["type"], "video/mp4")
        self.assertEqual(reply["path"], "media/clip.mp4")

    def test_a_pdf_suffix_forces_a_pdf_download_even_when_the_server_says_html(self):
        # Zotero's rule: some sites label a PDF as text/html.
        job = self.start(self.url("/x.pdf"))
        reply = self.wait(job)
        self.assertEqual(reply["kind"], "file")
        self.assertEqual(reply["type"], "application/pdf")
        self.assertEqual(self.calls, [], "the page capture must not run for a .pdf path")
        # The bytes are what the server sent (here its HTML, labelled a PDF by the rule).
        self.assertEqual(self.read("media/x.pdf"), self.PAGE)

    def test_a_real_pdf_is_downloaded(self):
        job = self.start(self.url("/doc.pdf"))
        reply = self.wait(job)
        self.assertEqual(reply["kind"], "file")
        self.assertEqual(self.read("media/doc.pdf"), b"%PDF-1.4 fake")

    def test_head_refused_falls_back_to_get(self):
        job = self.start(self.url("/nohead"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "done")
        self.assertEqual(reply["kind"], "page")
        methods = [m for m, p in self.requests if p.startswith("/nohead")]
        self.assertEqual(methods[0], "HEAD")
        self.assertIn("GET", methods)

    def test_the_page_probe_uses_head(self):
        self.start(self.url("/page"))
        self.wait_for_idle()
        self.assertEqual(self.requests[0], ("HEAD", "/page"))

    def test_a_runner_failure_is_an_error_reply(self):
        self.runner_result = RuntimeError("boom")
        job = self.start(self.url("/page"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "error")
        self.assertIn("boom", reply["error"])
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "media", "Fake Capture.html")))

    def test_an_empty_capture_is_an_error(self):
        self.runner_result = "   "
        job = self.start(self.url("/page"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "error")
        self.assertEqual(reply["error"], "empty capture")

    def test_cli_missing_is_an_error_by_name(self):
        self.server_mod.SINGLE_FILE_BIN = None
        self.server_mod.CAPTURE = self._real_capture  # the real runner, to hit its guard
        job = self.start(self.url("/page"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "error")
        self.assertEqual(reply["error"], "single-file is not installed")

    def test_an_unreachable_url_is_an_error_not_a_crash(self):
        s = socket.socket()
        s.bind(("127.0.0.1", 0))
        dead = s.getsockname()[1]
        s.close()
        job = self.start("http://127.0.0.1:%d/page" % dead)
        reply = self.wait(job)
        self.assertEqual(reply["status"], "error")
        self.assertEqual(self.calls, [], "nothing is captured for an unreachable URL")

    def test_a_404_is_an_error(self):
        job = self.start(self.url("/miss"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "error")
        self.assertIn("404", reply["error"])

    def test_a_job_logs_its_phases_to_the_console(self):
        # Given a job that captures a page, run with the console captured
        job = self.start(self.url("/page"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "done")
        # Then the console holds one line per phase, each naming the job, in order: the
        # start, the probe's verdict, the run, and the file it wrote with its size
        lines = [l for l in self.console().splitlines() if "capture " + job[:8] in l]
        phases = [l.split("  ", 1)[1].split(" ", 1)[0].rstrip(":") for l in lines]
        self.assertEqual(phases, ["start", "probing", "running", "done"], lines)
        self.assertIn("page (text/html)", lines[1])
        self.assertIn("  done: media/", lines[3], lines[3])
        # And a job the probe cannot classify (a 404) ends at the probe: no verdict line,
        # one line carrying the status, and no second request for the same dead URL
        job = self.start(self.url("/miss"))
        self.wait(job)
        lines = [l for l in self.console().splitlines() if "capture " + job[:8] in l]
        self.assertEqual([l.split("  ", 1)[1].split(" ", 1)[0].rstrip(":") for l in lines], ["start", "failed"], lines)
        self.assertIn("404", lines[-1])

    def test_a_non_http_scheme_is_rejected_before_any_job(self):
        for bad in ("file:///etc/passwd", "ftp://example.com/x.png"):
            status, body = self.post("/import?url=" + urllib.parse.quote(bad) + "&job=1")
            self.assertEqual(status, 400, bad)
            self.assertEqual(json.loads(body)["error"], "unsupported scheme", bad)

    def test_the_one_shot_image_import_is_untouched(self):
        # The pasted-HTML <img> path: same endpoint without &job=1, image-only, instant.
        status, body = self.post("/import?url=" + urllib.parse.quote(self.url("/noext?id=7")))
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(body)["path"], "media/noext.jpg")
        status, body = self.post("/import?url=" + urllib.parse.quote(self.url("/page")))
        self.assertEqual(status, 415)
        self.assertEqual(self.calls, [])

    # ---- names, overwrite, read-once ----

    def test_a_redownload_with_a_name_overwrites_that_file_and_never_suffixes(self):
        with open(os.path.join(self.tmp, "media", "Example.html"), "wb") as f:
            f.write(b"old")
        job = self.start(self.url("/page"), name="Example.html")
        reply = self.wait(job)
        self.assertEqual(reply["path"], "media/Example.html")
        self.assertEqual(self.read("media/Example.html").decode("utf-8"), self.runner_result)
        self.assertEqual([n for n in os.listdir(os.path.join(self.tmp, "media")) if n.startswith("Example")],
                         ["Example.html"])

    def test_a_file_redownload_overwrites_in_place(self):
        with open(os.path.join(self.tmp, "media", "noext.jpg"), "wb") as f:
            f.write(b"old")
        job = self.start(self.url("/noext?id=7"), name="noext.jpg")
        reply = self.wait(job)
        self.assertEqual(reply["path"], "media/noext.jpg")
        self.assertEqual(self.read("media/noext.jpg"), b"\xff\xd8 jpeg")

    def test_a_finished_job_is_answered_once_then_404(self):
        job = self.start(self.url("/noext?id=7"))
        self.wait(job)
        status, _ = self.get("/import?job=" + job)
        self.assertEqual(status, 404)

    def test_an_unknown_job_is_404(self):
        status, _ = self.get("/import?job=nope")
        self.assertEqual(status, 404)

    def test_a_page_without_a_title_is_named_by_its_host(self):
        self.runner_result = "<html><body>no title</body></html>"
        job = self.start(self.url("/page"))
        reply = self.wait(job)
        # netloc keeps the port, and the colon is sanitised to an underscore.
        self.assertEqual(reply["path"], "media/127.0.0.1_%d.html" % self.web_port)

    def test_a_page_capture_is_never_written_over_a_pdf_items_file(self):
        # A re-download of a PDF item whose site now serves HTML: refused, the file untouched.
        with open(os.path.join(self.tmp, "media", "doc.pdf"), "wb") as f:
            f.write(b"%PDF-1.4 the real thing")
        job = self.start(self.url("/page"), name="doc.pdf")
        reply = self.wait(job)
        self.assertEqual(reply["status"], "error")
        self.assertEqual(reply["error"], "not a PDF")
        self.assertEqual(self.read("media/doc.pdf"), b"%PDF-1.4 the real thing")

    def test_a_file_labelled_pdf_whose_bytes_are_not_a_pdf_is_an_error(self):
        # The .pdf rule trusts the suffix; the bytes are inspected afterwards, as Zotero does.
        # /x.pdf is served as HTML by the fake site, so the download branch gets HTML bytes.
        job = self.start(self.url("/x.pdf"), name="doc.pdf")
        reply = self.wait(job)
        self.assertEqual(reply["status"], "error")
        self.assertEqual(reply["error"], "not a PDF")
        self.assertFalse(os.path.exists(os.path.join(self.tmp, "media", "doc.pdf")))

    # ---- options file and chromium ----

    def test_no_options_file_means_the_defaults(self):
        opts, exe = self.server_mod.load_capture_options(self.tmp)
        self.assertEqual(opts, self.server_mod.DEFAULT_CAPTURE)
        self.assertIsNone(exe)

    def test_an_options_file_overrides_one_key_and_keeps_the_rest(self):
        with open(os.path.join(self.tmp, "singlefile.json"), "w") as f:
            f.write('{"blockScripts": false}')
        opts, exe = self.server_mod.load_capture_options(self.tmp)
        self.assertFalse(opts["blockScripts"])
        self.assertEqual({k: v for k, v in opts.items() if k != "blockScripts"},
                         {k: v for k, v in self.server_mod.DEFAULT_CAPTURE.items() if k != "blockScripts"})
        self.assertIsNone(exe)
        # And the job uses it.
        job = self.start(self.url("/page"))
        self.wait(job)
        self.assertFalse(self.calls[0][1]["blockScripts"])

    def test_scripts_1_keeps_the_pages_scripts_for_that_job_only(self):
        # Given the default (scripts blocked)
        # When a job is started with scripts=1
        job = self.start(self.url("/page"), scripts=True)
        reply = self.wait(job)
        # Then the runner was asked to keep scripts, and every other option is the default
        self.assertEqual(reply["status"], "done")
        opts = self.calls[0][1]
        self.assertFalse(opts["blockScripts"])
        self.assertEqual({k: v for k, v in opts.items() if k != "blockScripts"},
                         {k: v for k, v in self.server_mod.DEFAULT_CAPTURE.items() if k != "blockScripts"})
        # And the next job without the flag is back to blocked — the file's default is untouched
        job = self.start(self.url("/page"))
        self.wait(job)
        self.assertTrue(self.calls[1][1]["blockScripts"])
        # And the console line says which
        self.assertIn("scripts kept", self.console())
        self.assertIn("scripts blocked", self.console())

    def test_scripts_1_wins_over_an_options_file_that_blocks_them(self):
        with open(os.path.join(self.tmp, "singlefile.json"), "w") as f:
            f.write('{"blockScripts": true}')
        job = self.start(self.url("/page"), scripts=True)
        self.wait(job)
        self.assertFalse(self.calls[0][1]["blockScripts"])

    def test_a_malformed_options_file_keeps_the_defaults(self):
        with open(os.path.join(self.tmp, "singlefile.json"), "w") as f:
            f.write("{bad")
        opts, exe = self.server_mod.load_capture_options(self.tmp)
        self.assertEqual(opts, self.server_mod.DEFAULT_CAPTURE)
        self.assertIsNone(exe)

    def test_an_options_file_naming_the_browser_is_honoured_by_the_job(self):
        real = "/usr/bin/chromium" if os.path.exists("/usr/bin/chromium") else None
        if not real:
            self.skipTest("no chromium at /usr/bin/chromium to point at")
        with open(os.path.join(self.tmp, "singlefile.json"), "w") as f:
            f.write(json.dumps({"browserExecutablePath": real}))
        job = self.start(self.url("/page"))
        self.wait(job)
        self.assertEqual(self.calls[0][2], real)

    def test_chromium_resolution_prefers_the_override_then_the_env_then_the_cli(self):
        self.assertEqual(self.server_mod.resolve_chromium(None), None)
        os.environ["CHROME_PATH"] = "/some/chrome"
        self.assertEqual(self.server_mod.resolve_chromium(None), "/some/chrome")
        self.assertEqual(self.server_mod.resolve_chromium(sys.executable), sys.executable)

    def test_a_configured_browser_that_is_not_a_file_is_an_error(self):
        with self.assertRaises(RuntimeError) as cm:
            self.server_mod.resolve_chromium("/nope/chrome")
        self.assertIn("/nope/chrome", str(cm.exception))

    def test_a_configured_browser_that_is_missing_fails_the_job_with_its_path(self):
        with open(os.path.join(self.tmp, "singlefile.json"), "w") as f:
            f.write('{"browserExecutablePath": "/nope/chrome"}')
        job = self.start(self.url("/page"))
        reply = self.wait(job)
        self.assertEqual(reply["status"], "error")
        self.assertIn("/nope/chrome", reply["error"])

    # ---- the real runner's command line, against the CLI's own help ----

    def test_every_default_option_is_a_flag_the_cli_knows(self):
        if not self._real_bin:
            self.skipTest("single-file is not installed")
        help_text = subprocess.run([self._real_bin, "--help"], capture_output=True, text=True, timeout=60).stdout
        known = set(re.findall(r"^\s+--([a-z0-9-]+):", help_text, re.M))
        missing = [self.server_mod._kebab(k) for k in self.server_mod.DEFAULT_CAPTURE if self.server_mod._kebab(k) not in known]
        self.assertEqual(missing, [], "DEFAULT_CAPTURE names options the CLI does not have")
        self.assertEqual(self.server_mod._kebab("compressHTML"), "compress-html")
        self.assertEqual(self.server_mod._kebab("insertMetaCSP"), "insert-meta-csp")
        self.assertEqual(self.server_mod._kebab("loadDeferredContentMaxIdleTime"), "load-deferred-content-max-idle-time")

    def test_a_list_option_reaches_the_cli_as_a_json_array(self):
        # Given an options file whose browserArgs is a list (the one repeatable CLI option)
        with open(os.path.join(self.tmp, "singlefile.json"), "w") as f:
            f.write(json.dumps({"browserArgs": ["--no-first-run", "--disable-sync"]}))
        # When a capture job runs
        job = self.start(self.url("/page"))
        self.wait(job)
        # Then the flag is the JSON array the CLI parses, not Python's str() of a list
        cmd = self.command_line(self.calls[0])
        self.assertIn("--browser-args=" + json.dumps(["--no-first-run", "--disable-sync"]), cmd)
        # And a scalar option is still spelled as before
        self.assertIn("--block-scripts=true", cmd)
        self.assertNotIn("--block-scripts=True", cmd)

    def command_line(self, call):
        """The argv CAPTURE() would build for a recorded (url, opts, executable) call."""
        url, opts, executable = call
        cmd = [self.server_mod.SINGLE_FILE_BIN or "single-file", url, "--dump-content", "--filename-template={page-title}.html"]
        for key, value in opts.items():
            cmd.append("--%s=%s" % (self.server_mod._kebab(key), self.server_mod._flag_value(value)))
        return cmd


if __name__ == "__main__":
    unittest.main()
