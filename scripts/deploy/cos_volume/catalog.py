"""私有静态媒体目录索引。内容只按不可覆盖的对象键取回。"""
import errno
import hashlib
import json
import mimetypes
import os
import re
import shutil
import sqlite3
import stat
import threading
import time
import uuid
from pathlib import Path

PREFIX = "prod/server/static/"


def require(ok, code=errno.EINVAL):
    if not ok:
        raise OSError(code, os.strerror(code))


def safe(name):
    require(name and name not in (".", "..") and len(name.encode()) <= 255
            and not re.search(r"[/\\\x00-\x1f\x7f]", name))


class Catalog:
    def __init__(self, state, store, create=False):
        self.store = store
        self.state = Path(state)
        self.stage = self.state / "stage"
        self.lock = threading.RLock()
        self.busy = set()
        db = self.state / "catalog.sqlite3"
        if create:
            self.stage.mkdir(mode=0o700)
            with db.open("xb"):
                pass
        require(self.stage.is_dir() and not self.stage.is_symlink() and db.is_file() and not db.is_symlink(), errno.ENOENT)
        self.sql = sqlite3.connect(db, check_same_thread=False)
        self.sql.row_factory = sqlite3.Row
        self.sql.execute("PRAGMA trusted_schema=OFF")
        self.sql.execute("PRAGMA journal_mode=WAL")
        self.sql.execute("PRAGMA synchronous=FULL")
        if create:
            self.sql.executescript("""
                CREATE TABLE node(
                    id INTEGER PRIMARY KEY AUTOINCREMENT, parent INTEGER, name TEXT NOT NULL,
                    folder INTEGER NOT NULL, size INTEGER NOT NULL DEFAULT 0, mtime INTEGER NOT NULL,
                    object TEXT, sha TEXT, stage TEXT, deleted INTEGER
                );
                CREATE UNIQUE INDEX active ON node(parent,name) WHERE deleted IS NULL;
                CREATE INDEX children ON node(parent,id) WHERE deleted IS NULL;
                CREATE TABLE pending(inode INTEGER PRIMARY KEY, parent INTEGER, name TEXT, object TEXT, stage TEXT);
                INSERT INTO node(id,parent,name,folder,mtime) VALUES (1,0,'',1,0);
                CREATE TABLE events(
                    seq INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER, action TEXT, inode INTEGER,
                    parent INTEGER, name TEXT, object TEXT, size INTEGER, sha TEXT
                );
            """)
        require(self.sql.execute("PRAGMA quick_check").fetchone()[0] == "ok", errno.EIO)
        self.sql.execute("SELECT inode,object,stage FROM pending LIMIT 0")
        self.get(1)

    def close(self):
        self.sql.close()

    def seed(self, records):
        with self.lock, self.sql:
            require(self.sql.execute("SELECT count(*) FROM node").fetchone()[0] == 1)
            folders = {"": 1}
            for rel, stamp, sha, _, _, status, _ in records:
                parts = rel.split("/")
                require(len(parts) >= 2 and parts[0] in {"videos", "images", "uploads", "system", "merged"})
                require(status in (200, 409) and re.fullmatch("[0-9a-f]{64}", sha) and stamp[0] > 0)
                require(re.fullmatch(r"[A-Za-z0-9_./-]+", rel))
                parent = 1
                path = ""
                for part in parts:
                    safe(part)
                    require(not part.startswith("."))
                for part in parts[:-1]:
                    path += "/" + part
                    if path not in folders:
                        folders[path] = self.sql.execute("INSERT INTO node(parent,name,folder,mtime) VALUES(?,?,1,?)",
                                                         (parent, part, stamp[3])).lastrowid
                    parent = folders[path]
                self.sql.execute("INSERT INTO node(parent,name,folder,size,mtime,object,sha) VALUES(?,?,0,?,?,?,?)",
                                 (parent, parts[-1], stamp[0], stamp[3], PREFIX + rel, sha))
            require(len(folders) > 1)

    def get(self, inode):
        with self.lock:
            row = self.sql.execute("SELECT * FROM node WHERE id=?", (inode,)).fetchone()
            require(row, errno.ENOENT)
            result = dict(row)
            if result["stage"]:
                require(re.fullmatch("[0-9a-f]{32}", result["stage"]), errno.EIO)
                info = (self.stage / result["stage"]).lstat()
                require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1, errno.EIO)
                result.update(size=info.st_size, mtime=info.st_mtime_ns)
            return result

    def lookup(self, parent, name):
        with self.lock:
            if name == ".":
                return self.get(parent)
            if name == "..":
                return self.get(self.get(parent)["parent"] or 1)
            safe(name)
            row = self.sql.execute("SELECT id FROM node WHERE parent=? AND name=? AND deleted IS NULL",
                                   (parent, name)).fetchone()
            require(row, errno.ENOENT)
            return self.get(row[0])

    def children(self, parent, after=0):
        with self.lock:
            return [row[0] for row in self.sql.execute(
                "SELECT id FROM node WHERE parent=? AND id>? AND deleted IS NULL ORDER BY id", (parent, after))]

    def read(self, inode, offset, length):
        with self.lock:
            row = self.get(inode)
            require(not row["folder"], errno.EISDIR)
            if offset >= row["size"] or not length:
                return b""
            if row["stage"]:
                with (self.stage / row["stage"]).open("rb") as f:
                    f.seek(offset)
                    return f.read(length)
        return self.store.read(row["object"], offset, min(length, row["size"] - offset), row["size"])

    def _event(self, inode, action):
        self.sql.execute("""INSERT INTO events(at,action,inode,parent,name,object,size,sha)
                         SELECT ?,?,id,parent,name,object,size,sha FROM node WHERE id=?""",
                         (time.time_ns(), action, inode))

    def _target(self, parent, name):
        safe(name)
        directory = self.get(parent)
        require(directory["folder"] and not directory["deleted"], errno.ENOTDIR)
        try:
            return self.lookup(parent, name)
        except FileNotFoundError:
            return None

    def create(self, parent, name, folder=False):
        with self.lock, self.sql:
            require(self._target(parent, name) is None, errno.EEXIST)
            token = None if folder else uuid.uuid4().hex
            if token:
                (self.stage / token).touch(mode=0o600, exist_ok=False)
            inode = self.sql.execute("INSERT INTO node(parent,name,folder,mtime,stage) VALUES(?,?,?,?,?)",
                                     (parent, name, folder, time.time_ns(), token)).lastrowid
            self._event(inode, "create")
            return self.get(inode)

    def write(self, inode, offset, data):
        with self.lock:
            row = self.get(inode)
            require(not self._pending(inode), errno.EBUSY)
            require(row["stage"] and inode not in self.busy, errno.EBUSY)
            require(offset + len(data) <= 5 * 1024**3, errno.EFBIG)
            require(shutil.disk_usage(self.stage).free > 1024**3 + len(data), errno.ENOSPC)
            with (self.stage / row["stage"]).open("r+b", buffering=0) as f:
                f.seek(offset)
                return f.write(data)

    def permanent(self, parent, name):
        # 传入原有图片接口的文件可能任意后缀。配音也会先保存同形文件再改名。
        if re.fullmatch(r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\.(part|tmp)", name):
            folder = self.get(parent)
            if folder["parent"] == 1 and folder["name"] == "uploads":
                return True
        if name.startswith(".") or name.endswith((".tmp", ".part")) or ".tmp." in name:
            return False
        while parent > 1:
            p = self.get(parent)
            if p["name"].startswith(".") or (p["name"] == "temp" and p["parent"] == 1):
                return False
            parent = p["parent"]
        return True

    def _pending(self, inode):
        return self.sql.execute("SELECT * FROM pending WHERE inode=?", (inode,)).fetchone()

    def _commit(self, inode, move=None, exclusive=False):
        with self.lock:
            row = self.get(inode)
            require(inode not in self.busy, errno.EBUSY)
            if row["deleted"]:
                require(not move, errno.ENOENT)
                return
            parent, name = move or (row["parent"], row["name"])
            publish = row["stage"] and self.permanent(parent, name)
            if not publish and not move:
                return
            if publish:
                require(row["size"] > 0, errno.EINVAL)
                stage = self.stage / row["stage"]
                previous = self._pending(inode)
                if previous:
                    require((parent, name) == (previous["parent"], previous["name"]), errno.EBUSY)
                    key = previous["object"]
                else:
                    key = PREFIX + "_objects/" + uuid.uuid4().hex
                    with self.sql:
                        self.sql.execute("INSERT INTO pending VALUES(?,?,?,?,?)", (inode, parent, name, key, row["stage"]))
            self.busy.add(inode)
        try:
            if publish:
                with stage.open("r+b") as f:
                    os.fsync(f.fileno())
                mime = mimetypes.guess_type(name)[0] or "application/octet-stream"
                size, sha = self.store.put(key, stage, mime)
                require(size == row["size"], errno.EIO)
            with self.lock, self.sql:
                if move:
                    previous = self._target(parent, name)
                    if previous:
                        require(not exclusive, errno.EEXIST)
                        require(not previous["folder"], errno.EISDIR)
                        self._retire(previous["id"])
                    self.sql.execute("UPDATE node SET parent=?,name=? WHERE id=?", (parent, name, inode))
                if publish:
                    self.sql.execute("DELETE FROM pending WHERE inode=?", (inode,))
                    self.sql.execute("UPDATE node SET stage=NULL,size=?,mtime=?,object=?,sha=? WHERE id=?",
                                     (size, row["mtime"], key, sha, inode))
                self._event(inode, "rename" if move else "publish")
            if publish:
                try:
                    stage.unlink(missing_ok=True)
                except OSError:
                    print("已验证的暂存文件未清理", inode, flush=True)
        finally:
            with self.lock:
                self.busy.discard(inode)

    def flush(self, inode):
        try:
            self._commit(inode)
        except Exception:
            with self.lock, self.sql:
                if inode not in self.busy:
                    self.quarantine(inode)
            raise

    def quarantine(self, inode):
        row = self.get(inode)
        if not row["deleted"] and row["stage"] and self.permanent(row["parent"], row["name"]):
            self._event(inode, "quarantine")
            self.sql.execute("UPDATE node SET deleted=? WHERE id=?", (time.time_ns(), inode))
            return 1
        return 0

    def quarantine_pending(self):
        with self.lock, self.sql:
            staged = self.sql.execute("SELECT id FROM node WHERE deleted IS NULL AND stage IS NOT NULL").fetchall()
            return sum(self.quarantine(row[0]) for row in staged)

    def rename(self, parent, name, target, dest, exclusive=False):
        with self.lock:
            safe(name)
            row = self.lookup(parent, name)
            require(name not in (".", "..") and not row["folder"], errno.EOPNOTSUPP)
            if parent == target and name == dest:
                return
            prev = self._target(target, dest)
            require(not (prev and exclusive), errno.EEXIST)
        self._commit(row["id"], (target, dest), exclusive)

    def resize(self, inode, size):
        with self.lock:
            row = self.get(inode)
            require(not self._pending(inode), errno.EBUSY)
            require(inode not in self.busy, errno.EBUSY)
            require(not row["folder"], errno.EISDIR)
            require(row["stage"], errno.EROFS)
            require(0 <= size <= 5 * 1024**3, errno.EFBIG)
            with (self.stage / row["stage"]).open("r+b") as f:
                f.truncate(size)

    def _retire(self, inode):
        require(inode not in self.busy, errno.EBUSY)
        self._event(inode, "unlink")
        self.sql.execute("UPDATE node SET deleted=? WHERE id=?", (time.time_ns(), inode))

    def remove(self, parent, name, folder):
        with self.lock, self.sql:
            safe(name)
            row = self.lookup(parent, name)
            require(bool(row["folder"]) == folder, errno.ENOTDIR if folder else errno.EISDIR)
            if folder:
                require(not self.children(row["id"]), errno.ENOTEMPTY)
            self._retire(row["id"])
            return row["id"]

    def collect(self, inode):
        with self.lock:
            row = self.get(inode)
            if row["deleted"] and row["stage"] and not self._pending(inode) and not self.permanent(row["parent"], row["name"]):
                with self.sql:
                    self.sql.execute("UPDATE node SET stage=NULL WHERE id=?", (inode,))
                (self.stage / row["stage"]).unlink(missing_ok=True)


if __name__ == "__main__":
    import argparse

    parser = argparse.ArgumentParser(description="将已核验的静态文件清单转换成独立的媒体索引")
    parser.add_argument("state", type=Path)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("sha256")
    args = parser.parse_args()
    os.umask(0o077)
    data = args.manifest.read_bytes()
    require(hashlib.sha256(data).hexdigest() == args.sha256)
    args.state.mkdir(mode=0o700)
    volume = Catalog(args.state, None, create=True)
    try:
        volume.seed(map(json.loads, data.splitlines()))
        print("已建索引", tuple(volume.sql.execute("SELECT count(*),sum(size) FROM node WHERE object IS NOT NULL").fetchone()))
    finally:
        volume.close()
