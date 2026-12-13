"""成都私有媒体桶。每个工作线程单独复用 HTTPS 连接，不使用代理或重定向。"""
from __future__ import annotations

import base64
from contextlib import contextmanager
import errno
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import socket
import ssl
import stat
import sys
import threading
import time
from urllib.parse import quote


_CONFIG = Path("/etc/drama-plus/media-cos.json")
_IP = "169.254.0.47"
_PREFIX = "prod/server/static/"
_NEW = re.compile(re.escape(_PREFIX) + r"_objects/[a-f0-9]{32}")
_HISTORICAL = {"images", "uploads", "videos", "merged", "system", "posters", "seedance-refs", "reference-images"}
_MAX = 5 * 1024**3
_CHUNK = 1024**2


class _Error(OSError):
    """对调用方仅返回预定义错误，不附加对象名、上游响应或凭据。"""


class _Retry(Exception):
    pass


class _Missing(FileNotFoundError):
    pass


class _Denied(PermissionError):
    pass


def _require(valid, message="媒体对象校验未通过"):
    if not valid:
        raise _Error(errno.EIO, message)


def _key(key, writing=False):
    if not isinstance(key, str) or not key.startswith(_PREFIX) or len(key) > 1024:
        raise _Error(errno.EINVAL, "媒体对象键无效")
    if _NEW.fullmatch(key):
        return
    if writing:
        raise PermissionError(errno.EACCES, "只能写入新增媒体专用对象")
    parts = key[len(_PREFIX):].split("/")
    if (len(parts) < 2 or parts[0] not in _HISTORICAL or re.search(r"[\\?#%:\x00-\x1f\x7f\ud800-\udfff]", key)
            or len(key.encode()) > 1024
            or any(not part or part.startswith(".") or part.endswith((" ", ".")) or len(part.encode()) > 255
                   for part in parts)):
        raise _Error(errno.EINVAL, "媒体对象路径无效")


def _stamp(info):
    # Windows 下路径与句柄的 ctime 含义可能不同。实际 Linux 服务同时检查 ctime。
    return (info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns,
            info.st_ctime_ns if os.name != "nt" else None)


@contextmanager
def _regular(path):
    path = path.absolute()
    _require(".." not in path.parts and all(stat.S_ISDIR(parent.lstat().st_mode) for parent in path.parents))
    info = path.lstat()
    _require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 <= info.st_size <= _MAX,
             "需要不超过 5 GiB 的独立普通文件")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        _require(_stamp(os.fstat(stream.fileno())) == _stamp(info))
        yield stream, info
        _require(_stamp(os.fstat(stream.fileno())) == _stamp(info) == _stamp(path.lstat()), "传输期间源文件发生变化")


def _config():
    try:
        _require(sys.platform == "linux")
        folder = _CONFIG.parent.lstat()
        _require(folder.st_uid == 0 and not folder.st_mode & 0o077)
        with _regular(_CONFIG) as (stream, info):
            _require(info.st_uid == 0 and not info.st_mode & 0o077 and info.st_size <= 4096)
            cfg = json.loads(stream.read(4097))
        _require(isinstance(cfg, dict) and set(cfg) == {"bucket", "region", "secretId", "secretKey"}
                 and all(isinstance(v, str) for v in cfg.values()) and cfg["region"] == "ap-chengdu"
                 and re.fullmatch(r"drama-plus-media-[0-9]{1,32}", cfg["bucket"])
                 and re.fullmatch(r"[A-Za-z0-9]{20,80}", cfg["secretId"])
                 and re.fullmatch(r"[A-Za-z0-9_+/=-]{20,128}", cfg["secretKey"]))
        return cfg
    except Exception:
        raise _Error(errno.EACCES, "媒体配置无效或权限异常") from None


def _sign(config, method, key, headers, start):
    # COS V5 使用未转义路径，头部名称小写排序，值按 RFC 3986 编码。
    window = f"{start};{start + 300}"
    names = sorted(headers)
    values = "&".join(name + "=" + quote(headers[name], safe="") for name in names)
    canonical = f"{method.lower()}\n/{key}\n\n{values}\n"
    payload = f"sha1\n{window}\n{hashlib.sha1(canonical.encode()).hexdigest()}\n"
    signing = hmac.new(config["secretKey"].encode(), window.encode(), "sha1").hexdigest()
    signature = hmac.new(signing.encode(), payload.encode(), "sha1").hexdigest()
    return (f'q-sign-algorithm=sha1&q-ak={config["secretId"]}&q-sign-time={window}&q-key-time={window}'
            f'&q-header-list={";".join(names)}&q-url-param-list=&q-signature={signature}')


class _PinnedHTTPS(http.client.HTTPSConnection):
    def connect(self):
        raw = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            raw.settimeout(self.timeout)
            raw.connect((_IP, 443))
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


def _chunks(source, size):
    remaining = size
    while remaining:
        chunk = source.read(min(_CHUNK, remaining))
        if not chunk:
            raise _Retry()
        _require(len(chunk) <= remaining)
        remaining -= len(chunk)
        yield chunk


def _body(stream, info, sha):
    # 最后一块发送前检查源内容。即便发送期间发生变更，COS 也会验证 Content-MD5。
    digest = hashlib.sha256()
    last = None
    for chunk in _chunks(stream, info.st_size):
        digest.update(chunk)
        if last is not None:
            yield last
        last = chunk
    _require(_stamp(os.fstat(stream.fileno())) == _stamp(info) and digest.hexdigest() == sha, "待上传文件发生变化")
    if last is not None:
        yield last


class Store:
    def __init__(self):
        self._config = _config()
        self._host = self._config["bucket"] + ".cos.ap-chengdu.myqcloud.com"
        # PROTOCOL_TLS_CLIENT 默认验证主机名和证书，且不自动继承 SSLKEYLOGFILE。
        self._tls = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        self._tls.load_default_certs()
        self._local = threading.local()

    @contextmanager
    def _request(self, method, key, headers, body=None):
        connection = getattr(self._local, "connection", None)
        if connection is None:
            connection = _PinnedHTTPS(self._host, timeout=60, context=self._tls)
            self._local.connection = connection
        signed = {"host": self._host, **headers}
        signed["authorization"] = _sign(self._config, method, key, signed, int(time.time()) - 1)
        try:
            connection.request(method, "/" + quote(key, safe="/"), headers=signed, body=body)
            with connection.getresponse() as response:
                if response.status in (408, 429, 500, 502, 503, 504):
                    raise _Retry()
                if response.status == 404:
                    raise _Missing(errno.ENOENT, "媒体对象不存在")
                if response.status == 403:
                    raise _Denied(errno.EACCES, "媒体对象访问被拒绝")
                if method == "PUT" and response.status == 409:
                    raise FileExistsError(errno.EEXIST, "同键媒体需要核验")
                _require(response.status in (200, 206), "媒体服务拒绝请求")
                yield response
        except BaseException:
            connection.close()
            self._local.connection = None
            raise

    @staticmethod
    def _retry(operation):
        for attempt in range(3):
            try:
                return operation(attempt)
            except (_Error, _Missing, _Denied):
                raise
            except ssl.SSLCertVerificationError:
                raise _Error(errno.EACCES, "媒体服务证书校验失败") from None
            except (_Retry, OSError, http.client.HTTPException):
                if attempt < 2:
                    time.sleep(0.25 * 2**attempt)
            except Exception:
                raise _Error(errno.EIO, "媒体服务响应不可用") from None
        raise _Error(errno.EIO, "媒体传输重试耗尽")

    def _get(self, key, size, offset=0, count=None, sha=None):
        interval = count is not None
        if count is None:
            count = size
        end = offset + count - 1
        headers = {"range": f"bytes={offset}-{end}"} if interval else {}

        def fetch(_):
            with self._request("GET", key, headers) as response:
                _require(response.getheader("Content-Length") == str(count)
                         and response.getheader("Transfer-Encoding") is None)
                if response.status == 206:
                    _require(interval and response.getheader("Content-Range") == f"bytes {offset}-{end}/{size}")
                else:
                    # 请求刚好覆盖整个对象时 COS 也可能返回 200。
                    _require(offset == 0 and count == size and response.getheader("Content-Range") is None)
                if sha is None:
                    return b"".join(_chunks(response, count))
                digest = hashlib.sha256()
                for chunk in _chunks(response, count):
                    digest.update(chunk)
                _require(hmac.compare_digest(digest.hexdigest(), sha), "媒体对象完整摘要不一致")
        return self._retry(fetch)

    def read(self, key: str, offset: int, length: int, size: int) -> bytes:
        _key(key)
        if not all(type(n) is int and n >= 0 for n in (offset, length, size)) or size > _MAX:
            raise _Error(errno.EINVAL, "读取范围无效")
        if offset >= size or not length:
            return b""
        return self._get(key, size, offset, min(length, size - offset))

    def verify(self, key: str, size: int, sha: str) -> None:
        _key(key)
        if (type(size) is not int or not 0 <= size <= _MAX
                or not isinstance(sha, str) or not re.fullmatch(r"[0-9a-f]{64}", sha)):
            raise _Error(errno.EINVAL, "对象核验参数无效")
        self._get(key, size, sha=sha)

    def put(self, key: str, path: Path, mime: str) -> tuple[int, str]:
        _key(key, writing=True)
        if not isinstance(mime, str) or not re.fullmatch(r"[\w.+-]{1,127}/[\w.+-]{1,127}", mime, re.ASCII):
            raise _Error(errno.EINVAL, "媒体类型无效")
        try:
            with _regular(path) as (stream, info):
                size = info.st_size
                sha256 = hashlib.sha256()
                md5 = hashlib.md5(usedforsecurity=False)
                for chunk in _chunks(stream, size):
                    sha256.update(chunk)
                    md5.update(chunk)
                sha = sha256.hexdigest()
                headers = {"content-type": mime, "content-length": str(size), "x-cos-forbid-overwrite": "true",
                           "content-md5": base64.b64encode(md5.digest()).decode("ascii")}

                def send(attempt):
                    if attempt:
                        # 上次请求可能已提交。只有确认对象不存在时才重发 PUT。
                        try:
                            self.verify(key, size, sha)
                            return
                        except FileNotFoundError:
                            pass
                    _require(_stamp(os.fstat(stream.fileno())) == _stamp(info))
                    stream.seek(0)
                    try:
                        with self._request("PUT", key, headers, _body(stream, info, sha)) as response:
                            _require(response.status == 200 and not response.read(1), "上传确认响应异常")
                    except FileExistsError:
                        pass
                    # 即使 409 或长度相同，也必须重新读取整个对象核实 SHA-256。
                    self.verify(key, size, sha)

                self._retry(send)
                return size, sha
        except _Error:
            raise
        except (FileNotFoundError, PermissionError) as error:
            raise _Error(error.errno, "无法访问待上传文件或目标对象") from None
        except Exception:
            raise _Error(errno.EIO, "媒体文件上传失败") from None
