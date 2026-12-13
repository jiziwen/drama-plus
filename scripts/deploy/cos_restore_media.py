#!/usr/bin/env python3
"""按受信任的 JSONL 清单核验或恢复静态媒体。仅使用 Python 3 标准库。

在仓库根目录运行。示例假设独立磁盘已实际挂载，目标目录尚不存在。
  python3 scripts/deploy/cos_restore_media.py --manifest verified.jsonl
  python3 scripts/deploy/cos_restore_media.py --manifest verified.jsonl --source live --static-dir /mnt/source/data/static --sample 5
  python3 scripts/deploy/cos_restore_media.py --manifest verified.jsonl --source cos --manifest-sha256 "$PIN" --sample 5 --restore /mnt/recovery/sample-static
  python3 scripts/deploy/cos_restore_media.py --manifest verified.jsonl --source cos --manifest-sha256 "$PIN" --restore /mnt/recovery/full-static

默认仅检查清单。给出来源后会逐件读回核验，未给 --restore 不写文件。
PIN 必须取自独立保管的批次记录。默认恢复旧备份所需媒体，--scope live 覆盖本次清单内全部现有媒体。
输出目录本身对应 static/。抽样不证明全量可恢复。清单需另与同一时点的文件总数、大小和五库引用核对。
本工具不恢复数据库或凭据，不切换应用，不删除旧文件。失败批次隔离保留，重新运行请用新目录。
"""

import argparse
import contextlib
import hashlib
import hmac
import http.client
import json
import math
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import socket
import ssl
import stat
import subprocess
import sys
import tempfile
import time
from typing import NamedTuple


PREFIX = "/prod/server/static/"
CONFIG = Path("/etc/drama-plus/media-cos.json")
INTERNAL_IP = "169.254.0.47"
MIB = 1024 * 1024
SHA = re.compile(r"[0-9a-f]{64}")


class Refused(Exception):
    pass


def require(ok, message):
    if not ok:
        raise Refused(message)


class Entry(NamedTuple):
    rel: str
    live: list
    sha256: str
    backup: object
    matched: object


def stamp(info):
    return [info.st_size, info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns]


def valid_stamp(value):
    return (type(value) is list and len(value) == 5
            and all(type(n) is int and n >= 0 for n in value) and value[0] > 0)


def safe_name(name):
    if not (isinstance(name, str) and len(PREFIX + name) <= 1024
            and re.fullmatch(r"(?:uploads|images|videos|merged|system)/[a-zA-Z0-9_./-]+", name)):
        return False
    return all(part and len(part) <= 255 and not part.startswith(".") and not part.endswith(".")
               and not re.fullmatch(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?", part, re.I)
               for part in name.split("/"))


def linked(info):
    return stat.S_ISLNK(info.st_mode) or bool(getattr(info, "st_file_attributes", 0) & 0x400)


def checked_dir(directory):
    directory = Path(directory).absolute()
    require(".." not in directory.parts and not str(directory).startswith("\\\\"), "请指定本机普通目录。")
    for parent in (*reversed(directory.parents), directory):
        info = parent.lstat()
        require(stat.S_ISDIR(info.st_mode) and not linked(info), "拒绝目录链接或非目录路径。")
    return directory


@contextlib.contextmanager
def regular(path):
    checked_dir(path.parent)
    original = path.lstat()
    require(stat.S_ISREG(original.st_mode) and not linked(original), "拒绝非常规文件或链接。")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_BINARY", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        current = os.fstat(stream.fileno())
        # Windows 的路径和句柄可能分别返回创建时间及变更时间。前后各自比对全部五项。
        fields = 4 if os.name == "nt" else 5
        require(stat.S_ISREG(current.st_mode) and stamp(current)[:fields] == stamp(original)[:fields], "来源在打开时变化。")
        yield stream, original
        require(stamp(os.fstat(stream.fileno())) == stamp(current) and stamp(path.lstat()) == stamp(original),
                "读取期间来源发生变化。")


def parse_entry(raw):
    row = json.loads(raw.decode("utf-8"))
    if type(row) is not list or len(row) != 7:
        raise ValueError
    rel, live, sha, backup, matched, status, epoch = row
    if not (safe_name(rel) and valid_stamp(live) and isinstance(sha, str) and SHA.fullmatch(sha)
            and (backup is None or valid_stamp(backup))
            and (matched is None or type(matched) is bool)
            and (matched is not True or (backup and backup[0] == live[0]))
            and type(status) is int and status in (200, 409)
            and type(epoch) in (float, int) and math.isfinite(epoch) and epoch > 0):
        raise ValueError
    return Entry(rel, live, sha, backup, matched)


def load_manifest(path, pin):
    digest, entries, names, folders = hashlib.sha256(), [], set(), set()
    with regular(path) as (stream, info):
        require(info.st_size <= 128 * MIB, "清单过大，请分批核验。")
        for number, raw in enumerate(iter(lambda: stream.readline(8193), b""), 1):
            digest.update(raw)
            try:
                if len(raw) > 8192:
                    raise ValueError
                entry = parse_entry(raw)
            except (ValueError, OverflowError, RecursionError):
                raise Refused(f"清单第 {number} 行格式、路径或核验字段无效。") from None
            name = entry.rel.lower()
            ancestors = {str(p) for p in PurePosixPath(name).parents}
            require(name not in names and name not in folders and not names.intersection(ancestors),
                    f"第 {number} 行路径重复或冲突，请重新导出无重复的完整清单。")
            names.add(name)
            folders.update(ancestors)
            entries.append(entry)
    require(entries, "清单为空。")
    if pin is not None:
        require(SHA.fullmatch(pin) and hmac.compare_digest(pin, digest.hexdigest()), "清单摘要不符。")
    return entries, digest.hexdigest()


def selected(entries, scope, sample):
    if scope == "backup":
        require(all((e.backup is None and e.matched is None) or (e.backup and e.matched is True) for e in entries),
                "存在旧备份内容不一致或无法确认的条目。请保留独有版本，另行核实。")
        entries = [e for e in entries if e.backup is not None]
    require(entries, "指定范围内没有可恢复的记录。")
    if sample is None:
        return entries
    require(0 < sample <= len(entries), "抽样件数须为正数且不超过范围内总件数。")
    ordered = sorted(entries, key=lambda e: (e.live[0], e.rel))
    return [ordered[i * (len(ordered) - 1) // max(1, sample - 1)] for i in range(sample)]


def load_config():
    require(sys.platform == "linux" and os.geteuid() == 0, "仅允许 Linux 本机管理员经内网读取 COS。")
    parent = checked_dir(CONFIG.parent).stat()
    require(parent.st_uid == 0 and not parent.st_mode & 0o077, "配置目录权限异常。")
    with regular(CONFIG) as (stream, info):
        require(info.st_uid == 0 and not info.st_mode & 0o077 and info.st_nlink == 1 and info.st_size <= 4096,
                "配置文件权限或大小异常。")
        cfg = json.loads(stream.read(4097))
    require(isinstance(cfg, dict) and set(cfg) == {"secretId", "secretKey", "bucket", "region"}
            and all(isinstance(v, str) for v in cfg.values())
            and cfg["region"] == "ap-chengdu" and re.fullmatch(r"drama-plus-media-[0-9]{1,32}", cfg["bucket"])
            and re.fullmatch(r"[a-zA-Z0-9]{20,80}", cfg["secretId"])
            and re.fullmatch(r"[a-zA-Z0-9_+/=-]{20,128}", cfg["secretKey"]), "配置不符合成都项目桶要求。")
    return cfg


def authorization(config, host, path, start):
    window = f"{start};{start + 300}"
    signing_key = hmac.new(config["secretKey"].encode(), window.encode(), "sha1").hexdigest()
    canonical = f"get\n{path}\n\nhost={host}\n"
    to_sign = f"sha1\n{window}\n{hashlib.sha1(canonical.encode()).hexdigest()}\n"
    signature = hmac.new(signing_key.encode(), to_sign.encode(), "sha1").hexdigest()
    return (f'q-sign-algorithm=sha1&q-ak={config["secretId"]}&q-sign-time={window}&q-key-time={window}'
            f'&q-header-list=host&q-url-param-list=&q-signature={signature}')


class InternalHTTPS(http.client.HTTPSConnection):
    """固定 IPv4 连接。证书及签名使用真实域名，不使用代理、重定向或备用线路。"""
    def connect(self):
        raw = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        try:
            raw.settimeout(self.timeout)
            raw.connect((INTERNAL_IP, 443))
            self.sock = self._context.wrap_socket(raw, server_hostname=self.host)
        except BaseException:
            raw.close()
            raise


class CosSource:
    def __init__(self):
        self.config = load_config()
        self.host = self.config["bucket"] + ".cos.ap-chengdu.myqcloud.com"
        self.connection = InternalHTTPS(self.host, timeout=60, context=ssl.create_default_context())

    @contextlib.contextmanager
    def read(self, entry):
        require(safe_name(entry.rel), "对象路径越界。")
        path = PREFIX + entry.rel
        auth = authorization(self.config, self.host, path, int(time.time()) - 1)
        self.connection.request("GET", path, headers={"Host": self.host, "Authorization": auth})
        with self.connection.getresponse() as response:
            require(response.status == 200, f"COS 读取失败，状态码 {response.status}。")
            require(response.getheader("Content-Length") == str(entry.live[0])
                    and not response.getheader("Content-Range") and not response.getheader("Transfer-Encoding"),
                    "COS 响应长度或范围不符。")
            yield response

    def close(self):
        self.connection.close()


@contextlib.contextmanager
def local_file(root, entry, source):
    with regular(root / entry.rel) as (stream, info):
        expected = entry.live if source == "live" else entry.backup
        require(stamp(info) == expected, "本地文件标识或修改时间已变化，请重新核对来源。")
        yield stream


def check_bytes(stream, entry, output=None):
    digest, remaining = hashlib.sha256(), entry.live[0]
    while True:
        block = stream.read(min(MIB, remaining + 1))
        if not block:
            break
        remaining -= len(block)
        require(remaining >= 0, "文件过长。")
        digest.update(block)
        if output is not None:
            output.write(block)
    require(remaining == 0 and digest.hexdigest() == entry.sha256, "文件长度或 SHA-256 不符。")


def private_target(directory, root, entries, reserve):
    target = Path(directory).absolute()
    parent = checked_dir(target.parent)
    require(target.name not in ("", ".", "..") and not os.path.lexists(target), "目标目录必须全新。")
    protected = [Path("/opt/drama-plus"), Path("/app/data"), CONFIG.parent]
    if root:
        protected.append(root)
    require(not any(folder == target or folder in target.parents for folder in protected),
            "请使用独立目录，不能恢复到原始目录或服务部署路径内。")
    # 最多暂存一个文件。预留额外的目录项、文件块对齐和指定的最低剩余空间。
    needed = sum(e.live[0] + 8192 for e in entries) + max(e.live[0] for e in entries) + reserve
    require(shutil.disk_usage(parent).free >= needed, "恢复所需空间不足。")
    if hasattr(os, "statvfs"):
        space = os.statvfs(parent)
        if space.f_files:
            require(space.f_favail > len(entries) + len({str(Path(e.rel).parent) for e in entries}) + 2,
                    "目标文件系统剩余文件节点不足。")
    target.mkdir(mode=0o700)
    if os.name == "nt":
        bin_dir = Path(os.environ["SystemRoot"]) / "System32"
        opts = dict(creationflags=subprocess.CREATE_NO_WINDOW, capture_output=True, check=True)
        owner = subprocess.run([bin_dir / "whoami.exe", "/user", "/fo", "csv", "/nh"], **opts).stdout
        sid = re.search(rb"S-1-[0-9-]+", owner)
        require(sid, "无法确定当前账号。")
        subprocess.run([bin_dir / "icacls.exe", target, "/inheritance:r", "/grant:r",
                        "*" + sid.group().decode() + ":(OI)(CI)F"], **opts)
    else:
        require(not target.stat().st_mode & 0o077, "恢复目录权限不符合要求。")
    return target


def restore_one(reader, entry, target, reserve):
    if target is None:
        with reader as stream:
            check_bytes(stream, entry)
        return
    require(shutil.disk_usage(target).free >= reserve + 2 * entry.live[0] + 8192, "恢复期间剩余空间不足。")
    # 在本次新目录内临时暂存，完整校验通过才创建正式文件。不会覆盖任何同名文件。
    with tempfile.TemporaryFile(dir=target) as scratch:
        with reader as stream:
            check_bytes(stream, entry, scratch)
        scratch.seek(0)
        destination = target / entry.rel
        destination.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        checked_dir(destination.parent)
        flags = os.O_RDWR | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
        with os.fdopen(os.open(destination, flags, 0o600), "w+b") as output:
            shutil.copyfileobj(scratch, output, MIB)
            output.flush()
            os.fsync(output.fileno())
            output.seek(0)
            check_bytes(output, entry)


def run(args):
    require(not args.restore or (args.source and args.manifest_sha256), "恢复需指定来源和独立保存的 --manifest-sha256。")
    require((args.source in ("live", "backup")) == bool(args.static_dir), "本地来源须且仅须指定 --static-dir。")
    require(args.source != "backup" or args.scope == "backup", "旧备份来源不包含当前新增媒体。")
    require(args.reserve_mib > 0, "保留空间须为正整数 MiB。")
    entries, digest = load_manifest(Path(args.manifest), args.manifest_sha256)
    batch = selected(entries, args.scope, args.sample)
    root = checked_dir(args.static_dir) if args.static_dir else None
    target = None
    with contextlib.ExitStack() as stack:
        cloud = stack.enter_context(contextlib.closing(CosSource())) if args.source == "cos" else None
        reserve = args.reserve_mib * MIB
        if args.restore:
            target = private_target(args.restore, root, batch, reserve)
        if args.source:
            for index, entry in enumerate(batch, 1):
                try:
                    reader = cloud.read(entry) if cloud else local_file(root, entry, args.source)
                    restore_one(reader, entry, target, reserve)
                except Refused as error:
                    raise Refused(f"第 {index} 件失败。{error}") from None
                except (OSError, http.client.HTTPException):
                    raise Refused(f"第 {index} 件缺失或读取、写入失败，批次不可用。") from None
    return {"模式": "恢复并复验" if target else "内容校验" if args.source else "清单预检",
            "范围": args.scope, "抽样": args.sample is not None, "清单件数": len(entries),
            "仅当前有": sum(e.backup is None for e in entries), "选中件数": len(batch),
            "选中字节": sum(e.live[0] for e in batch), "清单摘要": digest, "已核对独立摘要": bool(args.manifest_sha256)}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
                                     allow_abbrev=False)
    parser.add_argument("--manifest", required=True, help="已验证的 JSONL 清单")
    parser.add_argument("--manifest-sha256", help="从独立位置取得的 64 位小写摘要")
    parser.add_argument("--scope", choices=["backup", "live"], default="backup", help="旧备份匹配范围或当前全量")
    parser.add_argument("--source", choices=["cos", "live", "backup"], help="内网 COS、当前目录或原备份目录")
    parser.add_argument("--static-dir", help="本地来源原始 static 目录，核对设备、文件编号、时戳及大小")
    parser.add_argument("--sample", type=int, help="按大小分层抽样 N 件，不指定则全量")
    parser.add_argument("--restore", help="独立存储上尚不存在的 static 目标目录")
    parser.add_argument("--reserve-mib", type=int, default=1024, help="额外保留的空间，默认 1024 MiB")
    try:
        result = run(parser.parse_args(argv))
        print(json.dumps(result, ensure_ascii=False))
        return 0
    except Refused as error:
        print(str(error), file=sys.stderr)
    except (OSError, ValueError, subprocess.SubprocessError, http.client.HTTPException):
        print("核验失败，请检查来源、挂载、配置权限及磁盘空间。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
