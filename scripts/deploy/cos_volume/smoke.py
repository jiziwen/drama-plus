#!/usr/bin/env python3
"""本机应用验收。默认只读，--upload 仅在获准写入合成样例时使用。

python3 smoke.py --port 5679 --static-path static/videos/example.mp4
python3 smoke.py --port 15679 --upload
退出码 0 表示通过，1 表示验收失败，2 表示参数错误，3 表示无权访问或被重定向。
"""
import argparse
import base64
import http.client
import json
import re
import secrets
import sys
import urllib.parse
import zlib


# FFmpeg 生成的红色 PNG、两帧纯色 VP8 WebM 和静音 MP3，运行时只需标准库。
SAMPLES = (
    ("image", "png", "image/png",
     "eJzrDPBz5+WS4mJgYOD19HAJYmBgUABhDiYGBoY/Em8XMzAwcBZ4RBYzMDAwgrG/6pFrDAwMZp4ujiEVc95eOMjJYMDD"
     "vFFk1/9jrX0F6/8sYczZ8Tnteuw9eXbPRSqBkzQ8p6h4Cal2TnLxXKQpz9zCWO0iajuFgYGBwdPVz2WdU0ITAHBFJbQ="),
    ("video", "webm", "video/webm",
     "eJyTcr2/eL5TWyOj0/dGRqdPjSxOnxs5nJpaylOTcp3aG5mcWhuZJIIb0hn/Q4Cg7+yS1b67u4NXt4h6rkwLXtO4EMIT"
     "C1mXHbymcbfv7p7g1S1CIYfTg9c0MXK8YWQAgwwGOgFRz5VpU7Wub2zmd3LwbWjxSSxLC3cEUyAXnlgHdY/99UbG4qMd"
     "UE2McxoZlLbOaS7NS+loZGhrDYsPC7BobmRUftzcwvdsU8ODCRsaFXY1KsxqZArd0BK6s5ER5ME1xcUrkw90JyOMST8x"
     "w3Vxu6ufs7+La5BLe7dPYlmyQk5mUllBhbzzttIbzxsZFu9pZGBouMDEMJdRS4FBgYHBnaO1taO1pYOJial0FfMPJg5F"
     "zXkF/35nTP9vaxyX8F/d/u9O+bcn/ue5/992iGHx1EaGXwwbGRlYBdYwSDBIROh/YeAoYAAA7viJfg=="),
    ("audio", "mp3", "audio/mpeg",
     "eJzzdDFmYQABLgY4+P/Z4ggDAwOzB4jj4+jraqxnaGAQig3glyUCgOyKh9mFXylV7FowateoXaEU2UUxoKddAIV6NyE="),
)


class Failure(Exception):
    pass


class Denied(Failure):
    pass


class Parser(argparse.ArgumentParser):
    def error(self, message):
        self.exit(2, "参数错误，请使用 --help 查看用法。\n")


def static_path(value):
    value = value.removeprefix("/")
    if (not value.startswith("static/") or len(value.encode("utf-8")) > 1024
            or re.search(r"[\\?#%:\x00-\x1f\x7f]", value)
            or any(not p or p.startswith(".") or p.endswith((" ", ".")) for p in value.split("/"))):
        raise ValueError("静态路径无效")
    return "/" + urllib.parse.quote(value, safe="/")


def request(port, method, path, status=200, headers=None, body=None, limit=4096):
    # 仅直连回环地址。不读取代理、登录信息或网关凭据，不跟随跳转，不重试 POST。
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=45)
    try:
        conn.request(method, path, body=body, headers=headers or {})
        with conn.getresponse() as result:
            if result.status in (401, 403) or 300 <= result.status < 400:
                raise Denied("需要授权或服务要求跳转，已停止")
            if result.status != status:
                raise Failure("接口返回 HTTP " + str(result.status))
            data = result.read(limit + 1)
            if len(data) > limit:
                raise Failure("响应超出验收大小限制")
            return result.headers, data
    finally:
        conn.close()


def check_static(port, path, expected=None, mime=None):
    headers, _ = request(port, "HEAD", path)
    size = int(headers.get("Content-Length", "0"))
    if size <= 0 or (expected is not None and size != len(expected)):
        raise Failure("媒体长度不符")
    if expected is not None:
        headers, data = request(port, "GET", path, limit=size)
        if data != expected or headers.get_content_type() != mime:
            raise Failure("下载内容或媒体类型不符")
    # 历史业务对象只取极小的片段，不下载完整视频。
    start, end = (1 if size > 2 else 0), min(31, size - 1)
    count = end - start + 1
    headers, data = request(port, "GET", path, status=206, limit=count,
                            headers={"Range": "bytes=%d-%d" % (start, end)})
    if (headers.get("Content-Range") != "bytes %d-%d/%d" % (start, end, size)
            or headers.get("Content-Length") != str(count) or len(data) != count
            or (expected is not None and data != expected[start:end + 1])):
        raise Failure("范围读取长度、位置或内容不符")


def upload(port, kind, ext, mime, sample, uploaded):
    boundary = "media-check-" + secrets.token_hex(16)
    body = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="sample.{ext}"\r\n'
        f'Content-Type: {mime}\r\n\r\n'
    ).encode("ascii") + sample + f"\r\n--{boundary}--\r\n".encode("ascii")
    _, data = request(port, "POST", "/api/v1/upload/" + kind, body=body,
                      headers={"Content-Type": "multipart/form-data; boundary=" + boundary})
    payload = json.loads(data)
    item = payload["data"]
    name = item["path"]
    # 只回显本次上传的应用生成路径，禁止输出服务端任意文本、查询参数或其他地址。
    if not re.fullmatch(r"static/uploads/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\." + ext, name):
        raise Failure("返回的上传路径无效")
    uploaded.append(name)
    if payload.get("code") != 200 or item.get("url") != "/" + name:
        raise Failure("上传响应不符合约定")
    return "/" + name


def main(argv=None):
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--port", type=int, default=5679, help="应用回环端口，默认 5679")
    parser.add_argument("--static-path", type=static_path, action="append", default=[],
                        help="已有的 static/ 相对路径，可重复指定，仅校验 HEAD 和 206")
    parser.add_argument("--upload", action="store_true", help="获准后上传三份合成样例并回读，保留样例供核对")
    args = parser.parse_args(argv)
    if not 1 <= args.port <= 65535:
        parser.error("端口无效")
    report = {"ok": False, "uploaded": [], "checks": []}
    step = "健康检查"
    try:
        _, body = request(args.port, "GET", "/api/v1/health")
        if json.loads(body).get("status") != "ok":
            raise Failure("应用未就绪")
        report["checks"].append(step)
        for i, path in enumerate(args.static_path, 1):
            step = f"已有素材 {i} 的 HEAD 和 206"
            check_static(args.port, path)
            report["checks"].append(step)
        if args.upload:
            for kind, ext, mime, encoded in SAMPLES:
                label = {"image": "图片", "video": "视频", "audio": "音频"}[kind]
                step = label + "上传"
                content = zlib.decompress(base64.b64decode(encoded, validate=True))
                path = upload(args.port, kind, ext, mime, content, report["uploaded"])
                report["checks"].append(step)
                step = label + "完整下载及 206 比对"
                check_static(args.port, path, content, mime)
                report["checks"].append(step)
        report["ok"] = True
        return 0
    except Failure as exc:
        report.update(failed=step, error=str(exc))
        return 3 if isinstance(exc, Denied) else 1
    except Exception:
        # 解析和连接异常可能附带响应数据，不原样打印。
        report.update(failed=step, error="未能连接应用或校验返回数据")
        return 1
    finally:
        print(json.dumps(report, ensure_ascii=False, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    sys.exit(main())
