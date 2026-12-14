import hashlib
import tempfile
import unittest
from pathlib import Path

from catalog import Catalog


class Objects:
    def __init__(self):
        self.data = {}
        self.fail = False

    def put(self, key, path, mime):
        if self.fail:
            raise OSError("COS 不可达")
        assert key not in self.data
        data = self.data[key] = path.read_bytes()
        return len(data), hashlib.sha256(data).hexdigest()

    def read(self, key, offset, length, size):
        return self.data[key][offset:offset + length]


class VolumeTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.store = Objects()
        self.vol = Catalog(self.root, self.store, create=True)
        self.addCleanup(lambda: self.vol.close())

    def test_history_survives_restart(self):
        data = b"abcdef"
        self.store.data["prod/server/static/videos/task-1.mp4"] = data
        self.vol.seed([["videos/task-1.mp4", [6,1,2,3,4], hashlib.sha256(data).hexdigest(), None, None, 200, 1]])
        self.vol.close()
        self.vol = Catalog(self.root, self.store)
        folder = self.vol.lookup(1, "videos")
        video = self.vol.lookup(folder["id"], "task-1.mp4")
        self.assertEqual(self.vol.read(video["id"], 1, 3), b"bcd")

    def test_upload_generated_filename_is_permanent_even_for_unusual_extension(self):
        parent = self.vol.create(1, "uploads", True)["id"]
        f = self.vol.create(parent, "017ef41e-73b7-4961-bf9c-59e2db40a5c0.part")["id"]
        self.vol.write(f, 0, b"audio")
        self.vol.flush(f)
        self.assertEqual(list(self.store.data.values()), [b"audio"])

    def test_voice_staging_only_publishes_on_rename(self):
        folder = self.vol.create(1, "uploads", True)["id"]
        name = ".drama-voice-abc123.part"
        inode = self.vol.create(folder, name)["id"]
        self.vol.flush(inode)
        self.vol.write(inode, 0, b"audio")
        self.vol.flush(inode)
        self.assertFalse(self.store.data)
        self.vol.rename(folder, name, folder, "voice.mp3")
        self.assertEqual(list(self.store.data.values()), [b"audio"])
        self.assertFalse(list(self.vol.stage.iterdir()))
        self.assertIsNone(self.vol.get(inode)["stage"])

    def test_unsafe_staging_name_is_never_opened(self):
        f = self.vol.create(1, "a.png")["id"]
        with self.vol.sql:
            self.vol.sql.execute("UPDATE node SET stage='../catalog.sqlite3' WHERE id=?", (f,))
        with self.assertRaises(OSError):
            self.vol.read(f, 0, 1)

    def test_upload_and_rename_commit_only_verified_files(self):
        videos = self.vol.create(1, "videos", True)["id"]
        video = self.vol.create(videos, "task-1.part")["id"]
        self.vol.write(video, 0, b"hello")
        self.vol.flush(video)
        self.assertFalse(self.store.data)
        self.store.fail = True
        with self.assertRaises(OSError):
            self.vol.rename(videos, "task-1.part", videos, "task-1.mp4")
        self.assertEqual(self.vol.read(video, 0, 10), b"hello")
        with self.assertRaises(FileNotFoundError):
            self.vol.lookup(videos, "task-1.mp4")
        self.store.fail = False
        self.vol.rename(videos, "task-1.part", videos, "task-1.mp4")
        self.assertFalse(list(self.vol.stage.iterdir()))
        self.assertEqual(list(self.store.data.values()), [b"hello"])
        self.assertEqual(self.vol.read(video, 2, 1), b"l")

    def test_failed_promotion_retains_only_copy_after_app_cleanup(self):
        parent = self.vol.create(1, "videos", True)["id"]
        part = self.vol.create(parent, "task-5.part")["id"]
        self.vol.write(part, 0, b"video")
        self.store.fail = True
        with self.assertRaises(OSError):
            self.vol.rename(parent, "task-5.part", parent, "task-5.mp4")
        self.vol.remove(parent, "task-5.part", False)
        self.vol.collect(part)
        self.assertEqual(len(list(self.vol.stage.iterdir())), 1)
        self.assertEqual(self.vol.read(part, 0, 5), b"video")

    def test_unverified_upload_is_quarantined(self):
        parent = self.vol.create(1, "images", True)["id"]
        image = self.vol.create(parent, "a.png")["id"]
        self.vol.write(image, 0, b"test")
        self.store.fail = True
        with self.assertRaises(OSError):
            self.vol.flush(image)
        with self.assertRaises(FileNotFoundError):
            self.vol.lookup(parent, "a.png")
        self.assertEqual(self.vol.read(image, 0, 4), b"test")
        interrupted = self.vol.create(parent, "b.png")["id"]
        self.vol.write(interrupted, 0, b"abc")
        self.vol.close()
        self.vol = Catalog(self.root, self.store)
        self.assertEqual(self.vol.quarantine_pending(), 1)
        self.assertEqual(self.vol.children(parent), [])
        self.assertEqual(len(list(self.vol.stage.iterdir())), 2)

    def test_replace_and_delete_never_remove_objects(self):
        parent = self.vol.create(1, "uploads", True)["id"]
        original = self.vol.create(parent, "a.jpg")["id"]
        self.vol.write(original, 0, b"first")
        self.vol.flush(original)
        second = self.vol.create(parent, "file.tmp")["id"]
        self.vol.write(second, 0, b"second")
        self.vol.rename(parent, "file.tmp", parent, "a.jpg")
        self.assertEqual(self.vol.read(original, 0, 10), b"first")
        self.assertEqual(self.vol.read(self.vol.lookup(parent, "a.jpg")["id"], 0, 10), b"second")
        self.vol.remove(parent, "a.jpg", False)
        with self.assertRaises(FileNotFoundError):
            self.vol.lookup(parent, "a.jpg")
        self.assertEqual(sorted(self.store.data.values()), [b"first", b"second"])
        self.vol.remove(1, "uploads", True)

    def test_partial_writes_and_scratch_are_not_uploaded(self):
        parent = self.vol.create(1, "temp", True)["id"]
        f = self.vol.create(parent, "clip.mp4")["id"]
        self.vol.write(f, 0, b"123")
        self.vol.resize(f, 0)
        self.vol.write(f, 0, b"456")
        self.vol.flush(f)
        self.assertEqual(self.vol.read(f, 0, 3), b"456")
        self.assertFalse(self.store.data)
        self.vol.remove(parent, "clip.mp4", False)
        self.vol.collect(f)
        self.assertFalse(list(self.vol.stage.iterdir()))
