"""本次单机切换。默认只读预检。停写前后核对任务和来源，保留旧目录以便回退。"""
import argparse
from contextlib import closing
import fcntl
import hashlib
import json
import os
from pathlib import Path
import shutil
import sqlite3
import stat
import subprocess
import sys
import time

BIN = Path(__file__).resolve().parent
sys.path.insert(0, str(BIN))
import db_snapshot
import smoke

SITE = Path("/opt/drama-plus")
DATA = SITE / "data"
LIVE = DATA / "static"
BASE = BIN.parent
VIEW = BASE / "live-view"
STATE = BASE / "live-state"
PREVIOUS = BASE / "rollback-static"
OVERRIDE = SITE / "compose.override.yaml"
APP = "drama-plus-private-app-1"


class Stop(Exception):
    pass


def require(ok, reason):
    if not ok:
        raise Stop(reason)


def command(*args, timeout=90):
    run = subprocess.run(args, cwd=SITE, capture_output=True, timeout=timeout, text=True)
    require(run.returncode == 0, "命令失败 " + " ".join(map(str, args[:3])))
    return run.stdout.strip()


def compose(*args):
    return command("docker", "compose", *args, timeout=140)


def idle(folder):
    def db(name):
        return closing(sqlite3.connect((folder / name).as_uri() + "?mode=ro", uri=True, timeout=2))
    with db("huobao.sqlite3") as main, db("script-video/storyboards/workspace.sqlite3") as workspace, \
            db("script-video/storyboards/video-queue.sqlite3") as queue:
        for c in (main, workspace, queue):
            c.execute("PRAGMA trusted_schema=OFF")
            c.execute("PRAGMA query_only=ON")
        for c, table in [(main, "sys_task"), (main, "video_merges"), (workspace, "asset_extraction_jobs")]:
            require(not c.execute(f"SELECT 1 FROM {table} WHERE status IS NULL OR status NOT IN "
                                  "('failed','completed','canceled') LIMIT 1").fetchone(), "处理中 " + table)
        require(not queue.execute("SELECT 1 FROM video_queue WHERE expiresAt>? LIMIT 1",
                                  (int(time.time() * 1000),)).fetchone(), "存在排队任务")
        for tid, in workspace.execute("SELECT task_id FROM jobs WHERE status NOT IN ('failed','completed','canceled')"):
            require(main.execute("SELECT status FROM sys_task WHERE id=?", (tid,)).fetchone()
                    in (("failed",), ("canceled",)), "工作区仍有任务")


def sources(pin):
    raw = (BASE / "verified.jsonl").read_bytes()
    require(hashlib.sha256(raw).hexdigest() == pin, "清单改变")
    rows = {row[0]: row for row in map(json.loads, raw.splitlines())}
    require(len(rows) == len(raw.splitlines()) and len(rows) > 0, "清单重复或为空")
    require(LIVE.resolve() == LIVE and not LIVE.is_mount() and LIVE.is_dir(), "来源异常")
    count = 0
    def fail(e):
        raise e
    for directory, dirs, files, fd in os.fwalk(LIVE, onerror=fail):
        for name in dirs:
            require(stat.S_ISDIR(os.stat(name, dir_fd=fd, follow_symlinks=False).st_mode), "链接目录")
        for name in files:
            s = os.stat(name, dir_fd=fd, follow_symlinks=False)
            r = str((Path(directory) / name).relative_to(LIVE))
            require(stat.S_ISREG(s.st_mode) and s.st_nlink == 1 and r in rows and
                    rows[r][1] == [s.st_size, s.st_dev, s.st_ino, s.st_mtime_ns, s.st_ctime_ns],
                    "来源存在增量或变动，需先同步")
            count += 1
    require(count == len(rows), "有文件被移走")
    with closing(sqlite3.connect((STATE / "catalog.sqlite3").as_uri()+"?mode=ro", uri=True)) as db:
        require(not db.execute("SELECT 1 FROM pending LIMIT 1").fetchone(), "有未验证的文件")
        require(not db.execute("SELECT 1 FROM events LIMIT 1").fetchone(), "新索引已经有变更")
        check = db.execute("""WITH RECURSIVE paths(id,path) AS (
            SELECT id,'' FROM node WHERE id=1 UNION ALL
            SELECT n.id,paths.path||'/'||n.name FROM node n JOIN paths ON n.parent=paths.id WHERE n.deleted IS NULL)
            SELECT paths.path,n.object,n.sha,n.size FROM node n JOIN paths ON n.id=paths.id WHERE n.folder=0""")
        n = 0
        for ref, key, sha, size in check:
            name = ref[1:]
            require(name in rows and key == "prod/server/static/" + name and sha == rows[name][2]
                    and size == rows[name][1][0], "媒体索引不一致")
            n += 1
        require(n == count, "索引不完整")
    return rows


def preflight(pin):
    require(os.geteuid() == 0 and not (BASE / "bound").exists(), "非管理员或已切换")
    require(not PREVIOUS.exists() and not os.path.lexists(OVERRIDE), "目标已存在")
    require(not (BASE / "precut").exists(), "快照目录已存在")
    require(VIEW.is_mount() and (VIEW / "videos").is_dir(), "目录未挂载")
    require(LIVE.stat().st_dev == BASE.stat().st_dev, "保留目录不在同一磁盘")
    current = json.loads(command("docker", "inspect", APP))[0]
    require(current["State"]["Health"]["Status"] == "healthy", "应用不健康")
    require(current["Config"]["Entrypoint"] == ["/usr/local/bin/drama-plus-jimeng-entrypoint"] and
            current["Config"]["Cmd"] == ["/app/entrypoint.sh"], "应用启动参数已改变")
    require(current["Id"] == compose("ps", "-q", "app"), "应用标识不一致")
    cfg = json.loads(compose("-f", "compose.yaml", "-f", str(BIN / OVERRIDE.name), "config", "--format", "json"))
    service = cfg["services"]["app"]
    require(command("docker", "image", "inspect", "-f", "{{.Id}}", service["image"]) == current["Image"],
            "标签已指向其它程序版本")
    require(any(v["target"] == "/app/data/static" and v["source"] == str(VIEW) for v in service["volumes"]),
            "静态目录配置未生效")
    idle(DATA)
    rows = sources(pin)
    require(db_snapshot.snapshot(str(DATA), str(BASE / "precut"), False, 4096)["fits"], "磁盘空间不足")
    chosen = [next(r for r in rows if r.startswith(p+"/") and r.endswith(ext))
              for p, ext in (("videos", ".mp4"), ("uploads", ".mp3"), ("images", ".png"), ("merged", ".mp4"))]
    for r in chosen:
        require(hashlib.sha256((VIEW / r).read_bytes()).hexdigest() == rows[r][2], "抽样失败")
    print("预检通过", len(rows), flush=True)
    return chosen


def start():
    compose("up", "-d", "--no-deps", "--pull", "never", "--no-build", "app")
    for _ in range(60):
        try:
            if json.loads(smoke.request(5679, "GET", "/api/v1/health")[1]).get("status") == "ok":
                return
        except (smoke.Failure, OSError, ValueError):
            pass
        time.sleep(1)
    raise Stop("健康检查超时")


def activate(pin, chosen):
    snapshot = BASE / "precut"
    stopped = False
    try:
        idle(DATA)
        stopped = True
        compose("stop", "-t", "60", "app")
        require(command("docker","inspect","-f","{{.State.Running}}", APP) == "false", "未停写")
        print("已停写，备份中", flush=True)
        meta = db_snapshot.snapshot(str(DATA), str(snapshot), True, 4096)
        digest = meta["manifestSha256"]
        require(db_snapshot.verify(str(snapshot), digest)["count"] == 5, "五库校验失败")
        print("五库快照通过", digest, flush=True)
        idle(snapshot)
        sources(pin)
        require(VIEW.is_mount(), "挂载丢失")
        with (BASE / "compose-before.yaml").open("xb") as f:
            f.write((SITE / "compose.yaml").read_bytes())
        with OVERRIDE.open("xb") as f:
            f.write((BIN / OVERRIDE.name).read_bytes())
        effective = json.loads(compose("config", "--format", "json"))["services"]["app"]
        require(any(v["target"] == "/app/data/static" and v["source"] == str(VIEW)
                    for v in effective["volumes"]), "默认发布未识别覆盖文件")
        LIVE.rename(PREVIOUS)
        LIVE.mkdir(mode=0o700)
        start()
        require(command("docker", "exec", APP, "stat", "-c", "%d", "/app/data/static")
                == str(VIEW.stat().st_dev), "挂载未生效")
        for name in chosen:
            smoke.check_static(5679, "/static/" + name)
        (BASE / "bound").touch(mode=0o600, exist_ok=False)
        print("已切换，旧链接检查通过", len(chosen), flush=True)
    except Exception:
        if stopped:
            if OVERRIDE.is_file() and OVERRIDE.read_bytes() == (BIN / OVERRIDE.name).read_bytes():
                compose("stop","-t","60","app")
                if PREVIOUS.exists():
                    with closing(sqlite3.connect((STATE / "catalog.sqlite3").as_uri()+"?mode=ro", uri=True)) as db:
                        changes = db.execute("SELECT 1 FROM node WHERE stage IS NOT NULL OR object LIKE "
                                             "'prod/server/static/_objects/%' OR (deleted IS NOT NULL AND object IS NOT NULL) LIMIT 1").fetchone()
                    if changes:
                        print("已有新写入，保留云端模式，禁止自动退回旧目录", flush=True)
                        start()
                        raise
                    if LIVE.exists():
                        require(not any(LIVE.iterdir()) and not LIVE.is_mount(), "挂载底层发生变更")
                        LIVE.rename(BASE / "empty-mount-point")
                    PREVIOUS.rename(LIVE)
                OVERRIDE.rename(BASE / "disabled-override.yaml")
            start()
            print("原服务已恢复", flush=True)
        raise


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("--manifest-sha256", required=True)
    parser.add_argument("--apply", action="store_true")
    args = parser.parse_args()
    with (SITE / ".release.lock").open("rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            selected = preflight(args.manifest_sha256)
            if args.apply:
                activate(args.manifest_sha256, selected)
        except (Stop, db_snapshot.Stop) as e:
            sys.exit(str(e))
        except Exception as e:
            sys.exit("操作未完成 " + type(e).__name__ + " 行号 " + str(e.__traceback__.tb_lineno))
