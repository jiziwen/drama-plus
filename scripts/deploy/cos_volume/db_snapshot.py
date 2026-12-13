#!/usr/bin/env python3
"""Ubuntu 宿主机停写窗口的五库快照，切换后可一并保存媒体目录库。

  python3 db_snapshot.py --data /opt/drama-plus/data --out /var/lib/xxx/new
  python3 db_snapshot.py --data /opt/drama-plus/data --out /var/lib/xxx/new --stopped
  python3 db_snapshot.py --data /opt/drama-plus/data --catalog /绝对路径/catalog.sqlite3 --out /var/lib/xxx/next --stopped
  python3 db_snapshot.py --verify /var/lib/xxx/new --manifest-sha256 "$PIN"

默认只读预检。执行需宿主机 root、可见全部进程的 /proc 及已有的可信父目录。
先停止应用和其余写入者。切换后还要等暂存媒体上传完毕，停止媒体卷进程，显式指定 --catalog。
六库要求 pending 表为空、所有 node.stage 为 NULL、源目录库同级 stage/ 存在且为空。
若发现暂存或隔离件，应保全原件并核实交付，禁止清理隔离件来通过检查。
六库批次在快照根目录保留 catalog.sqlite3。验证自动识别五库或六库，始终不访问原库。
保留输出中的 manifestSha256 供独立验证。快照含敏感数据，未加密，不含外置媒体。
如失败请隔离未完成批次。不得将新快照直接解入仍在使用的数据库目录。
"""

import argparse
from contextlib import closing
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import sys
import tempfile

FILES = ["huobao.sqlite3"] + [
    f"script-video/{area}/{name}.sqlite3"
    for area in ("storyboards", "projects") for name in ("workspace", "video-queue")
]
MIB = 1024 ** 2
VERSION = "drama-five-db-v1"
CATALOG = "catalog.sqlite3"
CATALOG_VERSION = "drama-six-db-v1"


class Stop(Exception):
    pass


def require(value, message):
    if not value:
        raise Stop(message)


def directory(path):
    path = Path(path).absolute()
    require(path.resolve(strict=True) == path and path.is_dir(), "目录不存在或含链接。")
    return path


def fingerprint(path, optional=False):
    try:
        s = path.lstat()
    except FileNotFoundError:
        if optional:
            return None
        raise Stop("缺少必需数据库或清单。") from None
    require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1, "拒绝链接或非常规文件。")
    return s.st_dev, s.st_ino, s.st_size, s.st_mtime_ns, s.st_ctime_ns


def inventory(root, standalone=False, catalog=None):
    result = {}
    sources = {CATALOG: catalog} if catalog else {}
    sources.update({name: root / name for name in FILES})
    for name, db in sources.items():
        directory(db.parent)
        info = fingerprint(db)
        with db.open("rb") as stream:
            header = stream.read(100)
        require(len(header) == 100 and header.startswith(b"SQLite format 3\0"), f"{name} 文件头异常。")
        wal, shm, journal = [fingerprint(Path(str(db) + suffix), True) for suffix in ("-wal", "-shm", "-journal")]
        require(not journal or not journal[2], f"{name} 存在回滚日志，请先核实。")
        if standalone:
            require(not (wal or shm or journal) and header[18:20] == b"\x01\x01", "副本存在额外日志或依赖 WAL。")
        result[name] = (info, wal, shm, journal)
    return result


def check_writers(state, proc=Path("/proc")):
    """仅检查指向本批数据库和辅助文件的句柄标志。进程退出或句柄关闭允许跳过。"""
    require(sys.platform == "linux" and os.geteuid() == 0 and (proc / "1/fd").is_dir(),
            "需在可检查所有进程的 Linux 宿主机以 root 执行。")
    identities = {s[:2] for group in state.values() for s in group if s}
    for process in proc.iterdir():
        if not process.name.isdecimal():
            continue
        try:
            handles = list((process / "fd").iterdir())
        except FileNotFoundError:
            continue
        for handle in handles:
            try:
                s = handle.stat()
                if (s.st_dev, s.st_ino) not in identities:
                    continue
                lines = (process / "fdinfo" / handle.name).read_text().splitlines()
            except FileNotFoundError:
                continue
            flags = next((int(line.split()[1], 8) for line in lines if line.startswith("flags:")), None)
            require(flags is not None and (flags & (os.O_WRONLY | os.O_RDWR)) == os.O_RDONLY,
                    "发现仍打开的写句柄或无法核实其状态，请先确认停写。")


def reader(path):
    # 原库有待合并的 WAL 时仅打开独立暂存副本，下方普通路径都无需生成辅助文件。
    db = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True, timeout=2)
    db.execute("PRAGMA query_only=ON")
    db.execute("PRAGMA trusted_schema=OFF")
    return db


def check_stage(db):
    try:
        staged = db.execute("SELECT 1 FROM node WHERE stage IS NOT NULL LIMIT 1").fetchone()
        pending = db.execute("SELECT 1 FROM pending LIMIT 1").fetchone()
    except sqlite3.Error:
        raise Stop("无法核实媒体目录库的 node.stage 和 pending 状态，禁止清理隔离件。") from None
    require(staged is None, "仍有 node.stage 暂存或隔离记录，请核实交付并保全原件，禁止清理隔离件。")
    require(pending is None, "媒体目录库仍有 pending 记录，请核实未交付对象，禁止清理隔离件。")


def check_stage_directory(catalog, before=None):
    folder = catalog.parent / "stage"
    try:
        info = directory(folder).lstat()
        with os.scandir(folder) as entries:
            empty = next(entries, None) is None
    except (OSError, RuntimeError, Stop):
        raise Stop("媒体目录库同级 stage/ 必须存在、可读且不含链接，禁止清理隔离件。") from None
    require(empty, "stage/ 中仍有残件，请核实交付并保全原件，禁止清理隔离件。")
    stamp = info.st_dev, info.st_ino, info.st_mtime_ns, info.st_ctime_ns
    require(before is None or stamp == before, "stage/ 在检查期间发生变化，批次无效，禁止清理隔离件。")
    return stamp


def facts(db):
    names = db.execute("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*' ORDER BY name")
    counts = {}
    for (name,) in names:
        quoted = '"' + name.replace('"', '""') + '"'
        counts[name] = db.execute("SELECT COUNT(*) FROM " + quoted).fetchone()[0]
    require(counts, "数据库不存在业务表。")
    return {"rows": counts, "userVersion": db.execute("PRAGMA user_version").fetchone()[0]}


def describe(path):
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(MIB), b""):
            digest.update(chunk)
    with closing(reader(path)) as db:
        if path.name == CATALOG:
            check_stage(db)
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "数据库完整性检查未通过。")
        return {"sha256": digest.hexdigest(), "bytes": path.stat().st_size, **facts(db)}


def copy_one(source, dest, with_wal):
    def progress(status, remaining, total):
        require(status in (0, 101), "备份遇到锁或读取异常，批次中止。")

    dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=dest.parent) as tmp:
        if with_wal:
            # 只暂存同名数据库和 WAL，SQLite 在私有目录重建共享内存，原库及其日志不动。
            staged = Path(tmp) / "db"
            for suffix in ("", "-wal"):
                with open(str(source) + suffix, "rb") as src, open(str(staged) + suffix, "xb") as dst:
                    shutil.copyfileobj(src, dst, MIB)
            db = sqlite3.connect(staged.as_uri() + "?mode=rw", uri=True, timeout=2)
            db.execute("PRAGMA trusted_schema=OFF")
            db.execute("PRAGMA query_only=ON")
        else:
            db = reader(source)
        with closing(db):
            if dest.name == CATALOG:
                check_stage(db)
            original = facts(db)
            dest.touch(mode=0o600, exist_ok=False)
            with closing(sqlite3.connect(dest, timeout=2)) as out:
                db.backup(out, pages=1024, progress=progress)
                require(out.execute("PRAGMA journal_mode=DELETE").fetchone()[0] == "delete", "副本合并 WAL 失败。")
    result = describe(dest)
    require(all(result[k] == v for k, v in original.items()), "副本行数或版本不匹配。")
    return result


def snapshot(data, out, stopped, reserve_mib, catalog=None):
    source = directory(data)
    target = Path(out).absolute()
    parent = directory(target.parent)
    require(target.name not in ("", ".", "..") and source not in target.parents and not os.path.lexists(target),
            "目标须为数据目录以外全新的快照目录。")
    require(reserve_mib > 0, "保留空间须为正整数 MiB。")
    if catalog is not None:
        catalog = Path(catalog)
        require(catalog.is_absolute() and catalog.name == CATALOG and source / "static" not in catalog.parents,
                "--catalog 必须是外置媒体目录库 catalog.sqlite3 的绝对路径。")
        require(catalog.parent / "stage" not in target.parents, "快照目录不得放在 stage/ 内。")
        stage_stamp = check_stage_directory(catalog)
    state = inventory(source, catalog=catalog)
    sizes = {name: group[0][2] + (group[1][2] if group[1] else 0) for name, group in state.items()}
    reserve = reserve_mib * MIB
    staging = max((sizes[k] for k, v in state.items() if v[1] and v[1][2]), default=0)
    needed = sum(sizes.values()) + staging + reserve + MIB
    free = shutil.disk_usage(parent).free
    if not stopped:
        result = {"mode": "preflight", "files": sizes, "neededBytes": needed, "freeBytes": free, "fits": free >= needed}
        if catalog:
            _, wal, shm, _ = state[CATALOG]
            # 无共享内存时禁止在预检中重建它。实际备份会在隔离目录重放 WAL，再核验暂存状态。
            if wal and wal[2] and not shm:
                result["stageCheck"] = "待停写后在隔离副本中核验 WAL"
            else:
                connection = (sqlite3.connect(catalog.as_uri() + "?mode=ro", uri=True, timeout=2)
                              if wal and wal[2] else reader(catalog))
                with closing(connection) as db:
                    db.execute("PRAGMA trusted_schema=OFF")
                    check_stage(db)
                result["stageCheck"] = "通过"
            check_stage_directory(catalog, stage_stamp)
            result["count"] = len(state)
        return result
    require(free >= needed, "磁盘剩余空间不足。")
    check_writers(state)
    if catalog:
        check_stage_directory(catalog, stage_stamp)
    target.mkdir(mode=0o700)
    if os.name == "posix":
        require(not target.stat().st_mode & 0o077, "快照目录权限不满足要求。")
    copies = {}
    for name, (_, wal, _, _) in state.items():
        require(shutil.disk_usage(parent).free >= reserve + sizes[name] * (2 if wal and wal[2] else 1) + MIB,
                "备份期间磁盘余量不足。")
        copies[name] = copy_one(catalog if name == CATALOG else source / name, target / name, bool(wal and wal[2]))
    inventory(target, standalone=True, catalog=target / CATALOG if catalog else None)
    check_writers(state)
    require(inventory(source, catalog=catalog) == state, "快照期间源库或辅助文件发生变化，批次无效。")
    if catalog:
        check_stage_directory(catalog, stage_stamp)
    require(shutil.disk_usage(parent).free >= reserve + MIB, "备份后剩余空间不足。")
    manifest = {"format": CATALOG_VERSION if catalog else VERSION,
                "createdAt": datetime.now(timezone.utc).isoformat(), "files": copies}
    raw = (json.dumps(manifest, ensure_ascii=False, indent=2) + "\n").encode()
    with os.fdopen(os.open(target / "manifest.json", os.O_WRONLY | os.O_CREAT | os.O_EXCL |
                          getattr(os, "O_BINARY", 0), 0o600), "wb") as handle:
        handle.write(raw)
        handle.flush()
        os.fsync(handle.fileno())
    return {"mode": "snapshot", "count": len(copies), "manifestSha256": hashlib.sha256(raw).hexdigest()}


def verify(path, pin):
    target = directory(path)
    filename = target / "manifest.json"
    info = fingerprint(filename)
    require(info[2] <= MIB, "清单大小异常。")
    raw = filename.read_bytes()
    digest = hashlib.sha256(raw).hexdigest()
    if pin is not None:
        require(hmac.compare_digest(digest, pin), "清单摘要不符。")
    manifest = json.loads(raw)
    require(isinstance(manifest, dict) and manifest.get("format") in (VERSION, CATALOG_VERSION)
            and isinstance(manifest.get("files"), dict), "恢复清单格式错误。")
    catalog = target / CATALOG if manifest["format"] == CATALOG_VERSION else None
    names = FILES + ([CATALOG] if catalog else [])
    require(set(manifest["files"]) == set(names) and bool(catalog) == os.path.lexists(target / CATALOG),
            "快照数据库数量或清单不符。")
    before = inventory(target, standalone=True, catalog=catalog)
    for name in names:
        require(describe(target / name) == manifest["files"][name], f"{name} 摘要或行数不符。")
    require(inventory(target, standalone=True, catalog=catalog) == before and fingerprint(filename) == info,
            "验证期间快照发生变化。")
    return {"mode": "verified", "count": len(names), "manifestSha256": digest, "pinned": pin is not None}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter,
                                     allow_abbrev=False)
    parser.add_argument("--data", help="生产 data 目录")
    parser.add_argument("--catalog", help="切换后同时备份媒体目录库，须指定 catalog.sqlite3 的绝对路径")
    parser.add_argument("--out", help="全新快照目录，父目录须存在")
    parser.add_argument("--stopped", action="store_true", help="确认整个备份窗口已停止写入")
    parser.add_argument("--reserve-mib", type=int, help="最低保留空间，默认 1024 MiB")
    parser.add_argument("--verify", help="只读验证快照，不访问原库")
    parser.add_argument("--manifest-sha256", help="独立保存的清单摘要")
    args = parser.parse_args(argv)
    try:
        if args.verify is not None:
            require(args.verify and not (args.stopped or args.data or args.out or args.catalog is not None
                                         or args.reserve_mib is not None),
                    "验证不能与备份参数混用。")
            result = verify(args.verify, args.manifest_sha256)
        else:
            require(args.data and args.out and args.manifest_sha256 is None, "请指定 --data 和 --out。")
            result = snapshot(args.data, args.out, args.stopped, 1024 if args.reserve_mib is None else args.reserve_mib,
                              args.catalog)
        print(json.dumps(result))
        return 0
    except Stop as error:
        print(error, file=sys.stderr)
    except (OSError, sqlite3.Error, ValueError, RecursionError):
        print("操作失败。请检查主机权限、数据库状态、文件布局和空间，勿使用未完成的批次。", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
