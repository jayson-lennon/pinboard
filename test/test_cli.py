"""Tests for server.py's command-line flags (--port, --dir, bare port, --help, error paths).

Each test launches the real server as a subprocess and talks to it over HTTP.
Run:  python3 -m unittest discover -s test -p "test_*.py"
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unittest
import urllib.error
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
SERVER = os.path.join(os.path.dirname(HERE), "server.py")


def make_project(root):
    """A minimal project folder: build/index.html so the build/ check passes."""
    os.makedirs(os.path.join(root, "build"))
    with open(os.path.join(root, "build", "index.html"), "w") as f:
        f.write("<html>flagtest</html>")
    return root


def wait_up(port, secs=5):
    for _ in range(secs * 10):
        try:
            return urllib.request.urlopen("http://127.0.0.1:%d/" % port, timeout=1)
        except Exception:
            time.sleep(0.1)
    raise AssertionError("server did not come up on port %d" % port)


class CliTest(unittest.TestCase):
    def setUp(self):
        self.procs = []
        self.tmp = tempfile.mkdtemp(prefix="pinboard-cli-")

    def tearDown(self):
        for p in self.procs:
            if p.poll() is None:
                p.kill()
            p.wait()
            for pipe in (p.stdout, p.stderr):
                if pipe:
                    pipe.close()
        shutil.rmtree(self.tmp, ignore_errors=True)

    def launch(self, args, cwd, port):
        p = subprocess.Popen([sys.executable, SERVER, *args], cwd=cwd,
                             stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        self.procs.append(p)
        # The server binds ~100ms after start; wait for it so the first request doesn't race it.
        wait_up(port)
        return p

    def get(self, port, path):
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d%s" % (port, path), timeout=2) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            body = e.read()
            e.close()
            return e.code, body

    def post(self, port, path, body):
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), data=body, method="POST")
        with urllib.request.urlopen(req, timeout=2) as r:
            return r.status, r.read()

    # ---- the flags ----
    def test_port_flag_binds_requested_port(self):
        proj = make_project(os.path.join(self.tmp, "proj"))
        self.launch(["--port", "8931"], cwd=proj, port=8931)
        status, body = self.get(8931, "/")
        self.assertEqual(status, 200)
        self.assertIn(b"flagtest", body)

    def test_port_short_flag(self):
        proj = make_project(os.path.join(self.tmp, "proj"))
        self.launch(["-p", "8932"], cwd=proj, port=8932)
        self.assertEqual(self.get(8932, "/")[0], 200)

    def test_bare_port_still_accepted(self):
        proj = make_project(os.path.join(self.tmp, "proj"))
        self.launch(["8933"], cwd=proj, port=8933)
        self.assertEqual(self.get(8933, "/")[0], 200)

    def test_dir_flag_serves_another_folder_from_unrelated_cwd(self):
        proj = make_project(os.path.join(self.tmp, "proj"))
        elsewhere = os.path.join(self.tmp, "elsewhere")
        os.makedirs(elsewhere)
        p = self.launch(["--port", "8934", "--dir", proj], cwd=elsewhere, port=8934)
        status, body = self.get(8934, "/")
        self.assertEqual(status, 200)
        self.assertIn(b"flagtest", body)
        # /import and /save must land in the --dir project, NOT in cwd
        _, body = self.post(8934, "/import?name=x.txt", b"hello")
        self.assertEqual(json.loads(body)["path"], "media/x.txt")
        self.assertTrue(os.path.isfile(os.path.join(proj, "media", "x.txt")))
        self.post(8934, "/save", b'{"ok": 1}')
        self.assertTrue(os.path.isfile(os.path.join(proj, "board.json")))
        self.assertFalse(os.path.exists(os.path.join(elsewhere, "media")))
        self.assertFalse(os.path.exists(os.path.join(elsewhere, "board.json")))
        # banner names the served folder
        p.terminate()
        out, _ = p.communicate(timeout=3)
        self.assertIn(proj, out)

    # ---- error paths (exit before binding anything) ----
    def run_expect_error(self, args, cwd, code):
        r = subprocess.run([sys.executable, SERVER, *args], cwd=cwd,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=5)
        self.assertEqual(r.returncode, code, msg="stdout=%r stderr=%r" % (r.stdout, r.stderr))
        return r

    def test_port_given_twice_is_an_error(self):
        proj = make_project(os.path.join(self.tmp, "proj"))
        r = self.run_expect_error(["--port", "8935", "8936"], proj, 2)
        self.assertIn("not both", r.stderr)

    def test_port_out_of_range_is_an_error(self):
        proj = make_project(os.path.join(self.tmp, "proj"))
        r = self.run_expect_error(["--port", "99999"], proj, 2)
        self.assertIn("1-65535", r.stderr)

    def test_dir_missing_is_an_error(self):
        r = self.run_expect_error(["--dir", os.path.join(self.tmp, "nope")], self.tmp, 1)
        self.assertIn("not a folder", r.stderr)

    def test_dir_without_build_is_an_error_with_hint(self):
        os.makedirs(os.path.join(self.tmp, "nobuild"))
        r = self.run_expect_error(["--dir", os.path.join(self.tmp, "nobuild")], self.tmp, 1)
        self.assertIn("npm run build", r.stderr)

    def test_help_lists_the_flags(self):
        r = subprocess.run([sys.executable, SERVER, "--help"], cwd=self.tmp,
                           stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, timeout=5)
        self.assertEqual(r.returncode, 0)
        for needle in ("-p PORT", "--port", "-d DIR", "--dir", "default: 8765"):
            self.assertIn(needle, r.stdout)


if __name__ == "__main__":
    unittest.main()
