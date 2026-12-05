"""Talks to a real Node.js node (started from the repository's build). Skipped when the build is missing."""
import json
import pathlib
import shutil
import subprocess
import tempfile
import time
import unittest
import urllib.request

import perqz_mesh as pm

ROOT = pathlib.Path(__file__).resolve().parents[2]
CLI = ROOT / "packages" / "node" / "dist" / "cli.js"


@unittest.skipUnless(CLI.exists() and shutil.which("node"), "Node.js build not found")
class LiveNode(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.me = pm.Identity.generate()
        cls.tmp = tempfile.mkdtemp()
        cls.port, cls.tcp = 4911, 4912
        cls.proc = subprocess.Popen(
            ["node", str(CLI), "node", "--port", str(cls.port), "--tcp-port", str(cls.tcp), "--data", cls.tmp + "/data",
             "--publisher", cls.me.public_key, "--compute", "--identity", cls.tmp + "/node.json"],
            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        cls.url = f"http://127.0.0.1:{cls.port}"
        for _ in range(100):
            try:
                urllib.request.urlopen(cls.url + "/v1/info", timeout=1)
                break
            except OSError:
                time.sleep(0.1)

    @classmethod
    def tearDownClass(cls):
        cls.proc.terminate()
        cls.proc.wait(10)
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def test_http_files_jobs_logs(self):
        c = pm.HttpClient([self.url], identity=self.me, replication=1)
        key = pm.random_key()
        data = bytes(range(256)) * 3000
        root = pm.add_file(c, data, key=key)["root"]
        self.assertEqual(pm.read_file(c, root, key=key), data)
        nonce = pm.new_challenge(root)["nonce"]
        self.assertEqual(c.challenge(self.url, root, nonce), pm.answer_challenge(c.get(root), nonce))

        vectors = json.loads((ROOT / "spec" / "vectors.json").read_text(encoding="utf-8"))
        module = c.put(bytes.fromhex(vectors["job"]["moduleHex"]))
        inp = c.put(b"from python")
        result = c.run_job(self.url, {"v": 1, "abi": "pm-wasm-1", "module": module, "input": inp})
        self.assertTrue(pm.verify_object(result))
        self.assertEqual(c.get(result["output"]), b"FROM PYTHON")

        log = pm.create_log(self.me, "python-log")
        c.register_log(log["genesis"])
        w = pm.LogWriter(self.me, log["genesis"], log["key"])
        entries = [w.append([{"t": "orders", "k": "o1", "v": {"total": 562}}]), w.append([{"t": "orders", "k": "o2", "v": 9.5}])]
        self.assertEqual(c.push_entries(log["log_id"], entries), 1)
        got = c.fetch_log(log["genesis"])
        self.assertEqual(pm.materialize(log["genesis"], got, log["key"]), {"orders": {"o1": {"total": 562}, "o2": 9.5}})
        stranger = pm.HttpClient([self.url], identity=pm.Identity.generate())
        with self.assertRaises(pm.MeshError):
            stranger.put(b"spam")

    def test_tcp_frames(self):
        t = pm.TcpClient(f"tcp://127.0.0.1:{self.tcp}", identity=self.me)
        self.assertEqual(t.call("Info")["protocol"], 1)
        big = bytes(range(256)) * 2000
        cid = t.put(big)
        self.assertEqual(cid, pm.cid_of(big))
        self.assertEqual(t.get(cid), big)
        self.assertIsNone(t.get(pm.cid_of(b"missing")))
        stranger = pm.TcpClient(f"tcp://127.0.0.1:{self.tcp}", identity=pm.Identity.generate())
        with self.assertRaises(pm.MeshError) as e:
            stranger.put(b"x")
        stranger.close()
        self.assertEqual(e.exception.code, "forbidden")
        t.close()


if __name__ == "__main__":
    unittest.main()
