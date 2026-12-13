"""仅限单台 Linux 宿主机的私有 COS 媒体目录。使用实际线上镜像测试后才能切换。"""
import errno
import fcntl
import functools
import os
import signal
import stat
import sys
import time
from collections import Counter, OrderedDict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path[:0] = [str(HERE), str(HERE.parent / "deps/lib/usr/lib/python3/dist-packages")]
import pyfuse3 as fuse
import trio
from catalog import Catalog, require
from store import Store


def checked(operation):
    @functools.wraps(operation)
    async def wrapped(*args, **kwargs):
        try:
            return await operation(*args, **kwargs)
        except fuse.FUSEError:
            raise
        except Exception as exc:
            code = getattr(exc, "errno", None) or errno.EIO
            if code not in (errno.ENOENT, errno.EEXIST, errno.ENOTEMPTY):
                print("媒体访问异常", operation.__name__, type(exc).__name__, code, flush=True)
            raise fuse.FUSEError(code) from None
    return wrapped


def attr(row):
    item = fuse.EntryAttributes()
    item.st_ino = row["id"]
    item.st_mode = stat.S_IFDIR | 0o700 if row["folder"] else stat.S_IFREG | 0o600
    item.st_nlink = 0 if row["deleted"] else (2 if row["folder"] else 1)
    item.st_uid = item.st_gid = 0
    item.st_size = row["size"]
    item.st_blksize = 131072
    item.st_blocks = (row["size"] + 511) // 512
    item.st_mtime_ns = item.st_ctime_ns = item.st_atime_ns = row["mtime"]
    item.entry_timeout = item.attr_timeout = 0 if row["stage"] else 1
    return item


class Media(fuse.Operations):
    enable_writeback_cache = False

    def __init__(self, catalog):
        super().__init__()
        self.c = catalog
        self.handles = {}
        self.opens = Counter()
        self.writers = set()
        self.serial = 0
        self.chunks = OrderedDict()
        self.read_slots = trio.CapacityLimiter(12)
        self.write_slots = trio.CapacityLimiter(4)

    @checked
    async def lookup(self, parent, name, ctx):
        return attr(self.c.lookup(parent, name.decode()))

    @checked
    async def getattr(self, inode, ctx):
        return attr(self.c.get(inode))

    @checked
    async def opendir(self, inode, ctx):
        require(self.c.get(inode)["folder"], errno.ENOTDIR)
        return inode

    @checked
    async def readdir(self, fh, after, token):
        for inode in self.c.children(fh, after):
            row = self.c.get(inode)
            if not row["deleted"] and not fuse.readdir_reply(token, row["name"].encode(), attr(row), inode):
                break

    async def releasedir(self, fh):
        pass

    async def forget(self, inode_list):
        pass

    @checked
    async def mkdir(self, parent, name, mode, ctx):
        return attr(self.c.create(parent, name.decode(), True))

    def handle(self, row, writing):
        inode = row["id"]
        require(not row["folder"], errno.EISDIR)
        if writing:
            require(row["stage"] and inode not in self.writers, errno.EBUSY)
            self.writers.add(inode)
        self.opens[inode] += 1
        self.serial += 1
        self.handles[self.serial] = (inode, writing)
        info = fuse.FileInfo(fh=self.serial)
        info.direct_io = bool(row["stage"])
        info.keep_cache = False
        return info

    @checked
    async def create(self, parent, name, mode, flags, ctx):
        row = self.c.create(parent, name.decode())
        return self.handle(row, True), attr(row)

    @checked
    async def open(self, inode, flags, ctx):
        row = self.c.get(inode)
        writing = bool(flags & (os.O_WRONLY | os.O_RDWR))
        if writing and flags & os.O_TRUNC:
            require(inode not in self.writers, errno.EBUSY)
            self.c.resize(inode, 0)
        return self.handle(row, writing)

    @checked
    async def setattr(self, inode, update, fields, fh, ctx):
        if fields.update_size:
            self.c.resize(inode, update.st_size)
        if fields.update_uid or fields.update_gid:
            raise fuse.FUSEError(errno.EPERM)
        return attr(self.c.get(inode))

    @checked
    async def read(self, fh, off, size):
        ino, _ = self.handles[fh]
        row = self.c.get(ino)
        if row["stage"]:
            return self.c.read(ino, off, size)
        # 只缓存不可变云对象，最多 64 MiB。大文件按区间取回，拖动无需下载全片。
        block = 1024**2
        chunks = []
        end = min(off + size, row["size"])
        while off < end:
            start = off // block * block
            key = (row["object"], start)
            data = self.chunks.get(key)
            if data is None:
                data = await trio.to_thread.run_sync(self.c.read, ino, start, block, limiter=self.read_slots)
                require(len(data) == min(block, row["size"] - start), errno.EIO)
                self.chunks[key] = data
                if len(self.chunks) > 64:
                    self.chunks.popitem(last=False)
            self.chunks.move_to_end(key)
            chunks.append(data[off - start:end - start])
            off = start + block
        return b"".join(chunks)

    @checked
    async def write(self, fh, off, data):
        ino, writing = self.handles[fh]
        require(writing, errno.EBADF)
        return self.c.write(ino, off, data)

    @checked
    async def flush(self, fh):
        inode, writing = self.handles[fh]
        if writing:
            await trio.to_thread.run_sync(self.c.flush, inode, limiter=self.write_slots)

    @checked
    async def fsync(self, fh, datasync):
        ino, writing = self.handles[fh]
        row = self.c.get(ino)
        if writing and row["stage"]:
            with (self.c.stage / row["stage"]).open("r+b") as f:
                os.fsync(f.fileno())

    @checked
    async def release(self, fh):
        ino, writing = self.handles.pop(fh)
        if writing:
            self.writers.discard(ino)
        self.opens[ino] -= 1
        if not self.opens[ino]:
            del self.opens[ino]
            self.c.collect(ino)

    @checked
    async def rename(self, parent, name, target, dest, flags, ctx):
        require(flags in (0, 1), errno.EOPNOTSUPP)
        await trio.to_thread.run_sync(self.c.rename, parent, name.decode(), target, dest.decode(),
                                      bool(flags), limiter=self.write_slots)

    @checked
    async def unlink(self, parent, name, ctx):
        inode = self.c.remove(parent, name.decode(), False)
        if not self.opens[inode]:
            self.c.collect(inode)

    @checked
    async def rmdir(self, parent, name, ctx):
        self.c.remove(parent, name.decode(), True)

    @checked
    async def statfs(self, ctx):
        stats = os.statvfs(self.c.stage)
        result = fuse.StatvfsData()
        for field in ("f_bsize", "f_frsize", "f_blocks", "f_bfree", "f_bavail",
                      "f_files", "f_ffree", "f_favail", "f_namemax"):
            setattr(result, field, getattr(stats, field))
        return result


async def serve():
    async def stop():
        with trio.open_signal_receiver(signal.SIGINT, signal.SIGTERM) as signals:
            async for _ in signals:
                fuse.terminate()
                break
    async with trio.open_nursery() as nursery:
        nursery.start_soon(stop)
        await fuse.main()
        nursery.cancel_scope.cancel()


if __name__ == "__main__":
    os.umask(0o077)
    state, view = map(Path, sys.argv[1:])
    for p in (state, view):
        require(p.resolve() == p and p.is_dir() and p.stat().st_uid == 0 and not p.stat().st_mode & 0o077)
    require(not os.path.ismount(view) and not any(view.iterdir()), errno.EBUSY)
    lock = (state / "lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    c = Catalog(state, Store())
    print("已隔离中断的未核验文件", c.quarantine_pending(), flush=True)
    require(c.children(1), errno.ENOENT)
    fuse.init(Media(c), str(view), set(fuse.default_options) | {"fsname=drama-media", "default_permissions", "noexec", "nosuid", "nodev"})
    try:
        trio.run(serve)
    finally:
        fuse.close(unmount=True)
        c.close()
