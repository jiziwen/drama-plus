"""仅用临时假数据和模拟 HTTPS 的离线恢复演练。"""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import ssl
import tempfile
import unittest
from unittest import mock


spec = importlib.util.spec_from_file_location("restore", Path(__file__).with_name("cos_restore_media.py"))
restore = importlib.util.module_from_spec(spec)
spec.loader.exec_module(restore)


class RestoreTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.live = self.root / "live"
        self.old = self.root / "old"
        self.target = self.root / "new"
        self.manifest = self.root / "verified.jsonl"
        self.rows = []
        self.bodies = {"images/a-b.png": b"xyz", "videos/v1/title.mp4": b"abcdefgh", "uploads/added.jpg": b"added"}
        for number, (rel, data) in enumerate(self.bodies.items()):
            now = self.create(self.live / rel, data)
            previous = self.create(self.old / rel, data) if number < 2 else None
            self.rows.append([rel, now, hashlib.sha256(data).hexdigest(), previous,
                              True if previous else None, 200 if number == 0 else 409, 1700000001])
        self.save()
        self.source = ["--source", "live", "--static-dir", str(self.live)]

    def create(self, path, data):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return restore.stamp(path.stat())

    def save(self):
        raw = "".join(json.dumps(row) + "\n" for row in self.rows).encode()
        self.manifest.write_bytes(raw)
        self.pin = hashlib.sha256(raw).hexdigest()
        self.write = ["--manifest-sha256", self.pin, "--restore", str(self.target), "--reserve-mib", "1"]

    def execute(self, *args, code=0):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            result = restore.main(["--manifest", str(self.manifest), *args])
        self.assertEqual(result, code, err.getvalue() + out.getvalue())
        self.assertNotIn("images/a-b.png", out.getvalue() + err.getvalue())
        self.assertNotIn(str(self.root), out.getvalue() + err.getvalue())
        return json.loads(out.getvalue()) if not code else err.getvalue()

    def test_no_network_or_writes_by_default(self):
        with mock.patch.object(restore, "load_config", side_effect=AssertionError):
            self.assertEqual(self.execute()["选中件数"], 2)
            self.assertEqual(self.execute(*self.source, "--scope", "live")["选中件数"], 3)
            self.assertEqual(self.execute(*self.source, "--sample", "1")["选中件数"], 1)
            self.execute(*self.source, "--restore", str(self.target), code=1)
            self.execute(*self.source, "--manifest-sha256", "1" * 64, "--restore", str(self.target), code=1)
            self.assertFalse(self.target.exists())

    def test_restore_matching_backup_only_and_reject_overwrite(self):
        result = self.execute(*self.source, *self.write)
        self.assertEqual(result["选中件数"], 2)
        self.assertEqual(result["选中字节"], 11)
        self.assertEqual(result["仅当前有"], 1)
        self.assertEqual(result["清单摘要"], self.pin)
        self.assertEqual((self.target / self.rows[0][0]).read_bytes(), b"xyz")
        self.assertEqual((self.target / self.rows[1][0]).read_bytes(), b"abcdefgh")
        self.assertFalse((self.target / self.rows[2][0]).exists())
        if os.name != "nt":
            self.assertEqual(self.target.stat().st_mode & 0o077, 0)
            self.assertEqual((self.target / self.rows[0][0]).stat().st_mode & 0o077, 0)
        self.assertIn("全新", self.execute(*self.source, *self.write, code=1))
        self.assertIn("独立目录", self.execute(*self.source, "--manifest-sha256", self.pin,
                                              "--restore", str(self.live / "snapshot"), code=1))

    def test_verify_backup_stamp_and_live_stamp_separately(self):
        old = ["--source", "backup", "--static-dir", str(self.old)]
        self.execute(*old)
        self.rows[0][3][2] += 100
        self.save()
        self.assertIn("标识", self.execute(*old, code=1))
        self.execute(*self.source)
        self.rows[0][1][4] += 100
        self.save()
        self.assertIn("标识", self.execute(*self.source, code=1))

    def test_full_scope_and_mismatch(self):
        for value in (False, None):
            self.rows[0][4] = value
            self.save()
            self.execute(*self.source, *self.write, code=1)
            self.assertFalse(self.target.exists())
        self.assertEqual(self.execute(*self.source, "--scope", "live", *self.write)["选中件数"], 3)
        self.assertEqual((self.target / "uploads/added.jpg").read_bytes(), b"added")

    def test_bad_rows_cannot_authorize_writes(self):
        invalid = [(0, path) for path in ("../data", "images/../../a", "images/.file", "/videos/a",
                                          "images/foo//x", "images/CON.mp4", "images/a%2Fb",
                                          "images/a?key=1", "images/a\\b", "other/something.png")]
        invalid += [(1, []), (1, [True, 1, 2, 3, 4]), (2, "not-a-digest"), (3, None), (4, 1), (5, 302), (6, False)]
        for index, value in invalid:
            with self.subTest(index=index, value=value):
                original = self.rows[0][index]
                self.rows[0][index] = value
                self.save()
                self.execute(*self.source, *self.write, code=1)
                self.assertFalse(self.target.exists())
                self.rows[0][index] = original
        for rel in ("images/a-b.png", "images/A-b.png", "images/a-b.png/child"):
            self.rows.append([rel] + self.rows[0][1:])
            self.save()
            self.assertIn("重复", self.execute(*self.source, *self.write, code=1))
            self.rows.pop()

    def test_low_space_and_bad_hash_do_not_publish_file(self):
        with mock.patch.object(restore.shutil, "disk_usage", return_value=mock.Mock(free=16)):
            self.assertIn("空间不足", self.execute(*self.source, *self.write, code=1))
            self.assertFalse(self.target.exists())
        self.rows[0][2] = "0" * 64
        self.save()
        self.assertIn("SHA-256", self.execute(*self.source, *self.write, code=1))
        self.assertFalse((self.target / self.rows[0][0]).exists())
        self.assertFalse(any(self.target.iterdir()))

    def test_missing_source_and_symlink(self):
        source = self.live / self.rows[0][0]
        source.rename(self.root / "original")
        self.assertIn("缺失", self.execute(*self.source, code=1))
        try:
            source.symlink_to(self.root / "original")
        except OSError:
            if os.name == "nt":
                return  # 某些 Windows 账号无权创建符号链接。
            raise
        self.assertIn("链接", self.execute(*self.source, code=1))

    def test_tls_uses_only_fixed_private_ip_and_bucket_hostname(self):
        host = "drama-plus-media-123.cos.ap-chengdu.myqcloud.com"
        context = ssl.create_default_context()
        client = restore.InternalHTTPS(host, timeout=60, context=context)
        self.assertTrue(context.check_hostname)
        self.assertEqual(context.verify_mode, ssl.CERT_REQUIRED)
        with mock.patch.object(restore.socket, "socket") as socket, mock.patch.object(context, "wrap_socket") as wrap:
            client.connect()
            socket.return_value.connect.assert_called_once_with(("169.254.0.47", 443))
            wrap.assert_called_once_with(socket.return_value, server_hostname=host)
            client.close()
        with mock.patch.object(restore.socket, "socket") as socket:
            socket.return_value.connect.side_effect = OSError("不可达")
            with self.assertRaises(OSError):
                client.connect()
            self.assertEqual(socket.return_value.connect.call_count, 1)

    def test_fake_cos_read_uses_get_only_and_rejects_wrong_responses(self):
        fake = dict(secretId="A" * 24, secretKey="b" * 32, bucket="drama-plus-media-123", region="ap-chengdu")
        host = fake["bucket"] + ".cos.ap-chengdu.myqcloud.com"
        path = "/prod/server/static/images/a-b.png"
        # 测试向量由本项目已安装的 COS SDK 以固定时间及模拟参数离线计算。
        auth = restore.authorization(fake, host, path, 1700000000)
        self.assertTrue(auth.endswith("q-signature=10f6728a9b46fe9753cb74b747aeb256200b8fae"))
        with mock.patch.object(restore, "load_config", return_value=fake), \
                mock.patch.object(restore, "InternalHTTPS") as client:
            for status, body, length in [(301, b"xyz", "3"), (404, b"", "0"), (200, b"x", "3"),
                                         (200, b"bad", "3"), (200, b"xyz", "1"), (200, b"xyz", "3")]:
                response = io.BytesIO(body)
                response.status = status
                response.getheader = {"Content-Length": length}.get
                connection = client.return_value
                connection.reset_mock()
                connection.getresponse.return_value = response
                ok = status == 200 and body == b"xyz" and length == "3"
                result = self.execute("--source", "cos", "--sample", "1", *(self.write if ok else []),
                                      code=0 if ok else 1)
                connection.request.assert_called_once_with("GET", path, headers={"Host": host, "Authorization": mock.ANY})
                connection.close.assert_called_once_with()
                self.assertNotIn("q-sign", str(result))
            self.assertEqual((self.target / self.rows[0][0]).read_bytes(), b"xyz")


if __name__ == "__main__":
    unittest.main()
