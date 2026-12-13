"""仅使用内存中的虚构凭据和模拟连接。运行 python -B -m unittest scripts.deploy.cos_volume.test_store。"""
import concurrent.futures
from contextlib import contextmanager
import hashlib
import io
import json
import os
from pathlib import Path
import ssl
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch, Mock

if __package__:
    from . import store
else:
    import store


_KEY = "prod/server/static/_objects/" + "1" * 32
_OLD = "prod/server/static/uploads/图 一.png"
_HOST = "drama-plus-media-1234567890.cos.ap-chengdu.myqcloud.com"


def _synthetic():
    return {"secretId": "a" * 20, "secretKey": "z" * 40, "bucket": _HOST.split(".")[0], "region": "ap-chengdu"}


class Response(io.BytesIO):
    def __init__(self, status=200, body=b"", **headers):
        super().__init__(body)
        self.status = status
        self.headers = {"Content-Length": str(len(body)), **headers}

    def getheader(self, name):
        return self.headers.get(name)

    def read(self, amount=-1):
        if not 0 <= amount <= store._CHUNK:
            raise AssertionError("不允许一次性读取整个文件")
        return super().read(min(amount, 256 * 1024))


class StoreTest(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.path = Path(self.temp.name).resolve() / "data"
        self.calls = []
        self.replies = []

        def stub(*_args, **_options):
            connection = Mock()
            connection.request.side_effect = self.request
            connection.getresponse.side_effect = lambda: self.replies.pop(0)
            return connection

        def guard(target, attr, **kwargs):
            replacement = patch.object(target, attr, **kwargs)
            self.addCleanup(replacement.stop)
            return replacement.start()

        guard(store.socket, "socket", side_effect=AssertionError("不得联网"))
        guard(store, "_config", return_value=_synthetic())
        self.connections = guard(store, "_PinnedHTTPS", side_effect=stub)
        guard(store.time, "sleep")
        self.client = store.Store()

    def request(self, method, path, headers, body):
        self.assertEqual(headers["host"], _HOST)
        self.assertIn("q-signature=", headers["authorization"])
        self.calls.append((method, path, headers))
        if body is not None:
            self.assertEqual("PUT", method)
            self.assertEqual(headers["x-cos-forbid-overwrite"], "true")
            self.assertNotIsInstance(body, (bytes, bytearray))
            size = 0
            for block in body:
                self.assertLessEqual(len(block), store._CHUNK)
                size += len(block)
            self.assertEqual(size, int(headers["content-length"]))

    def test_signature_vectors(self):
        # 与仓库已有的腾讯云 Node SDK 用固定虚构参数离线计算的结果比对。
        headers = {"host": _HOST, "content-length": "4", "content-type": "video/mp4",
                   "x-cos-forbid-overwrite": "true", "content-md5": "4vxxTEcn7pOV8yTNLn8zHw=="}
        signed = store._sign(_synthetic(), "PUT", _KEY, headers, 1700000000)
        self.assertTrue(signed.endswith("q-signature=ae05dbdc703d2cc50994c6bffc7880ddc7054f4b"))
        signed = store._sign(_synthetic(), "GET", _OLD, {"host": _HOST, "range": "bytes=1-2"}, 1700000000)
        self.assertTrue(signed.endswith("q-signature=ca99da29c77cd7b219a52a93231fa8fabea809fa"))

    def test_ranges(self):
        self.replies = [Response(206, b"bc", **{"Content-Range": "bytes 1-2/3"}), Response(200, b"abc")]
        self.assertEqual(self.client.read(_OLD, 1, 100, 3), b"bc")
        self.assertEqual(self.calls[0][2]["range"], "bytes=1-2")
        self.assertTrue(self.calls[0][1].endswith("/%E5%9B%BE%20%E4%B8%80.png"))
        self.assertEqual(self.client.read(_KEY, 0, 3, 3), b"abc")
        self.assertEqual(self.client.read(_KEY, 3, 5, 3), b"")
        self.assertEqual(self.client.read(_KEY, 2, 0, 3), b"")
        self.assertEqual(len(self.calls), 2)
        self.assertEqual(self.connections.call_count, 1)

    def test_invalid_range_response_never_exposes_bytes(self):
        for reply in [Response(200, b"ab"), Response(206, b"ab"),
                      Response(206, b"ab", **{"Content-Range": "bytes 0-1/4"}),
                      Response(206, b"ab", **{"Content-Range": "bytes 1-2/3"}),
                      Response(206, b"ab", **{"Content-Range": "bytes 0-1/3", "Transfer-Encoding": "chunked"}),
                      Response(206, b"ab", **{"Content-Range": "bytes 0-1/3", "Content-Length": "3"})]:
            self.replies.append(reply)
            with self.assertRaises(OSError):
                self.client.read(_OLD, 0, 2, 3)

    def test_malformed_input_never_connects(self):
        for key in [_KEY + "a", _KEY.upper(), _KEY + "/bad", "/prod/server/static/images/a.png",
                    _OLD + "#signature", _OLD + "?q=1", _OLD + "\\x", _OLD + "%2e", _OLD + "/../b",
                    _OLD + "//b", _OLD + "\n", _OLD + "/.env", _OLD + "图" * 400,
                    "prod/server/static/keys/secret.json", "preflight/test"]:
            with self.assertRaises(OSError):
                self.client.read(key, 0, 1, 1)
        for args in [(-1, 1, 3), (0, True, 1), (0, 1, -1), (0, 1, store._MAX + 1)]:
            with self.assertRaises(OSError):
                self.client.read(_OLD, *args)
        with self.assertRaises(PermissionError):
            self.client.put(_OLD, self.path, "image/png")
        with self.assertRaises(OSError):
            self.client.put(_KEY, self.path, "image/png\r\nAllow: bad")
        with self.assertRaises(OSError):
            self.client.verify(_OLD, 3, "bad")
        self.connections.assert_not_called()

    def test_missing_forbidden_redirect_and_timeout(self):
        for status, kind in [(403, PermissionError), (404, FileNotFoundError), (302, OSError), (307, OSError)]:
            self.replies.append(Response(status, b"secret-message", Location="https://invalid.example/"))
            with self.assertRaises(kind) as denied:
                self.client.read(_OLD, 0, 1, 1)
            self.assertNotIn("secret", str(denied.exception))
        self.assertEqual(len(self.calls), 4)
        self.connections.side_effect = TimeoutError("secret-message")
        with self.assertRaises(OSError) as failed:
            self.client.read(_OLD, 0, 1, 1)
        self.assertNotIn("secret", str(failed.exception))
        self.assertEqual(self.connections.call_count, 7)

    def test_large_stream_upload_and_full_verification(self):
        # 用重复块模拟超过 100 MiB 的完整上传和读回，内存开销由分块上限决定。
        chunks = 101
        block = b"A" * store._CHUNK
        sha = hashlib.sha256()
        with self.path.open("wb") as stream:
            for _ in range(chunks):
                stream.write(block)
                sha.update(block)

        class Large(Response):
            remaining = chunks

            def read(self, amount=-1):
                if amount != len(block) or not self.remaining:
                    raise AssertionError("读取未分块或越界")
                self.remaining -= 1
                return block

        size = chunks * len(block)
        remote = Large(200, **{"Content-Length": str(size)})
        self.replies = [Response(), remote]
        self.assertEqual(self.client.put(_KEY, self.path, "video/mp4"), (size, sha.hexdigest()))
        self.assertEqual(remote.remaining, 0)
        self.assertEqual([item[0] for item in self.calls], ["PUT", "GET"])
        self.assertEqual(self.path.stat().st_size, size)

    def test_retry_only_after_missing_and_conflicts_checked(self):
        self.path.write_bytes(b"abcd")
        good = hashlib.sha256(b"abcd").hexdigest()
        self.replies = [Response(503), Response(404), Response(409), Response(200, b"abcd")]
        self.assertEqual(self.client.put(_KEY, self.path, "image/png"), (4, good))
        self.assertEqual([item[0] for item in self.calls], ["PUT", "GET", "PUT", "GET"])
        self.calls.clear()
        self.replies = [Response(503), Response(200, b"abcd")]
        self.assertEqual(self.client.put(_KEY, self.path, "image/png"), (4, good))
        self.assertEqual([item[0] for item in self.calls], ["PUT", "GET"])
        for status in [200, 409]:
            self.replies = [Response(status), Response(200, b"abce")]
            with self.assertRaises(OSError):
                self.client.put(_KEY, self.path, "image/png")
        self.assertEqual(self.path.read_bytes(), b"abcd")

    def test_short_read_is_retried_with_new_connection(self):
        self.replies = [Response(200, b"a", **{"Content-Length": "3"}), Response(200, b"abc")]
        self.assertEqual(self.client.read(_OLD, 0, 3, 3), b"abc")
        self.assertEqual(self.connections.call_count, 2)

    def test_cert_failure_is_permanent_and_redacted(self):
        self.connections.side_effect = ssl.SSLCertVerificationError("private-wire-data")
        with self.assertRaises(OSError) as error:
            self.client.read(_OLD, 0, 1, 1)
        self.assertNotIn("private-wire-data", str(error.exception))
        self.assertEqual(self.connections.call_count, 1)

    def test_size_boundary_and_source_change(self):
        self.path.write_bytes(b"one")
        oversized = SimpleNamespace(st_mode=self.path.stat().st_mode, st_size=store._MAX + 1, st_nlink=1)
        actual = Path.lstat
        with patch.object(Path, "lstat", lambda p: oversized if p == self.path else actual(p)), self.assertRaises(OSError):
            self.client.put(_KEY, self.path, "video/mp4")
        self.connections.assert_not_called()
        with store._regular(self.path) as (stream, info):
            with self.assertRaises(OSError):
                list(store._body(stream, info, hashlib.sha256(b"two").hexdigest()))

    def test_link_refused(self):
        self.path.write_bytes(b"original")
        os.link(self.path, self.path.parent / "link")
        with self.assertRaises(OSError):
            self.client.put(_KEY, self.path, "audio/mpeg")
        self.connections.assert_not_called()

    def test_threads_do_not_share_connections(self):
        barrier = threading.Barrier(3)
        self.replies = [Response(200, b"x") for _ in range(3)]

        def read(_):
            barrier.wait(timeout=5)
            return self.client.read(_OLD, 0, 1, 1)

        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            self.assertEqual(list(pool.map(read, range(3))), [b"x"] * 3)
        self.assertEqual(self.connections.call_count, 3)


class ConnectionTest(unittest.TestCase):
    def test_config_is_restricted_to_project_and_region(self):
        cfg = _synthetic()

        @contextmanager
        def memory_file(_):
            data = json.dumps(cfg).encode()
            yield io.BytesIO(data), SimpleNamespace(st_uid=0, st_mode=0o600, st_size=len(data))

        parent = SimpleNamespace(st_uid=0, st_mode=0o700)
        with (patch.object(store.sys, "platform", "linux"), patch.object(Path, "lstat", return_value=parent),
              patch.object(store, "_regular", memory_file)):
            self.assertEqual(store._config()["region"], "ap-chengdu")
            for key, value in [("region", "ap-other"), ("bucket", "other-123"), ("endpoint", "proxy")]:
                with patch.dict(cfg, {key: value}), self.assertRaises(OSError) as error:
                    store._config()
                self.assertNotIn(cfg["secretKey"], str(error.exception))
            parent.st_mode = 0o755
            with self.assertRaises(OSError):
                store._config()

    def test_private_ip_only_and_tls_hostname(self):
        with patch.object(store.socket, "socket") as create, patch.object(store.socket, "getaddrinfo") as lookup:
            tls = ssl.create_default_context()
            self.assertTrue(tls.check_hostname)
            self.assertEqual(tls.verify_mode, ssl.CERT_REQUIRED)
            conn = store._PinnedHTTPS(_HOST, timeout=60, context=tls)
            with patch.object(tls, "wrap_socket") as wrap:
                conn.connect()
                create.return_value.connect.assert_called_once_with(("169.254.0.47", 443))
                wrap.assert_called_once_with(create.return_value, server_hostname=_HOST)
            lookup.assert_not_called()


if __name__ == "__main__":
    unittest.main()
