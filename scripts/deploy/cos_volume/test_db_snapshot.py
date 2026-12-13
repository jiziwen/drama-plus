"""独立假库演练。非 Linux 环境仅模拟宿主机的写句柄检查。"""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
import unittest
from unittest import mock


spec = importlib.util.spec_from_file_location("snapshot", Path(__file__).with_name("db_snapshot.py"))
snapshot = importlib.util.module_from_spec(spec)
spec.loader.exec_module(snapshot)


class SnapshotTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.data = self.root / "data"
        self.target = self.root / "point"
        self.args = ["--data", str(self.data), "--out", str(self.target), "--reserve-mib", "1"]
        self.verify = ["--verify", str(self.target)]
        for name in snapshot.FILES:
            source = self.data / name
            source.parent.mkdir(parents=True, exist_ok=True)
            with contextlib.closing(sqlite3.connect(source)) as db:
                db.execute("PRAGMA journal_mode=WAL")
                db.execute("CREATE TABLE example(secret TEXT)")
                db.execute("INSERT INTO example VALUES ('sensitive-text')")
                db.commit()
        self.db = self.data / "huobao.sqlite3"
        (self.data / "static").mkdir()
        (self.data / "static" / "movie.mp4").write_bytes(b"ignore")

    def execute(self, *args, status=0):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            result = snapshot.main(args)
        self.assertEqual(result, status, out.getvalue() + err.getvalue())
        self.assertNotIn("sensitive-text", out.getvalue() + err.getvalue())
        return json.loads(out.getvalue()) if not status else err.getvalue()

    def catalog(self, pending=False):
        path = self.root / "state" / "catalog.sqlite3"
        path.parent.mkdir()
        (path.parent / "stage").mkdir()
        with contextlib.closing(sqlite3.connect(path)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("CREATE TABLE node (id INTEGER PRIMARY KEY, stage TEXT, deleted INTEGER)")
            db.execute("CREATE TABLE pending (inode INTEGER PRIMARY KEY, stage TEXT)")
            db.execute("INSERT INTO node VALUES (1,NULL,NULL), (2,NULL,1)")
            if pending:
                db.execute("INSERT INTO node VALUES (3,'sensitive-text',NULL)")
            db.commit()
        return path

    def backup(self, *extra):
        with mock.patch.object(snapshot, "check_writers") as guard:
            result = self.execute(*self.args, *extra, "--stopped")
            self.assertEqual(guard.call_count, 2)
            for call in guard.call_args_list:
                self.assertEqual(len(call.args[0]), result["count"])
        return result

    def test_catalog_is_optional_and_six_files_verify_without_sources(self):
        catalog = self.catalog()
        args = ["--catalog", str(catalog)]
        self.assertEqual(len(self.execute(*self.args)["files"]), 5)
        plan = self.execute(*self.args, *args)
        self.assertEqual(plan["count"], 6)
        self.assertEqual(plan["stageCheck"], "通过")
        self.assertIn("catalog.sqlite3", plan["files"])
        self.assertFalse(self.target.exists())
        result = self.backup(*args)
        self.assertEqual(result["count"], 6)
        manifest = json.loads((self.target / "manifest.json").read_bytes())
        self.assertEqual(manifest["files"]["catalog.sqlite3"]["rows"]["node"], 2)
        self.data.rename(self.root / "hidden")
        catalog.parent.rename(self.root / "removed-state")
        self.assertEqual(self.execute(*self.verify, "--manifest-sha256", result["manifestSha256"])["count"], 6)
        (self.target / "catalog.sqlite3").rename(self.root / "misplaced")
        self.execute(*self.verify, status=1)

    def test_missing_relative_or_active_catalog_rejected(self):
        self.execute(*self.args, "--catalog", "catalog.sqlite3", status=1)
        self.execute(*self.args, "--catalog", str(self.root / "catalog.sqlite3"), status=1)
        args = ["--catalog", str(self.catalog(pending=True))]
        self.assertIn("node.stage", self.execute(*self.args, *args, status=1))
        self.assertFalse(self.target.exists())
        with mock.patch.object(snapshot, "check_writers"):
            self.assertIn("node.stage", self.execute(*self.args, *args, "--stopped", status=1))
        self.assertFalse((self.target / "manifest.json").exists())

    def test_quarantined_stage_blocks_catalog_backup_even_when_deleted(self):
        catalog = self.catalog()
        with contextlib.closing(sqlite3.connect(catalog)) as db:
            db.execute("UPDATE node SET stage='sensitive-text' WHERE deleted IS NOT NULL")
            db.commit()
        args = ["--catalog", str(catalog)]
        self.assertIn("node.stage", self.execute(*self.args, *args, status=1))
        with mock.patch.object(snapshot, "check_writers"):
            self.assertIn("隔离", self.execute(*self.args, *args, "--stopped", status=1))
        self.assertFalse((self.target / "manifest.json").exists())

    def test_pending_alone_blocks_preflight_backup_and_verification(self):
        catalog = self.catalog()
        args = ["--catalog", str(catalog)]
        self.backup(*args)
        for path in (catalog, self.target / "catalog.sqlite3"):
            with contextlib.closing(sqlite3.connect(path)) as db:
                db.execute("INSERT INTO pending VALUES (1,'sensitive-text')")
                db.commit()
        self.assertIn("pending", self.execute(*self.verify, status=1))
        self.target.rename(self.root / "invalid")
        self.assertIn("pending", self.execute(*self.args, *args, status=1))
        with mock.patch.object(snapshot, "check_writers"):
            self.assertIn("pending", self.execute(*self.args, *args, "--stopped", status=1))
        self.assertFalse((self.target / "manifest.json").exists())

    def test_catalog_requires_empty_existing_stage_and_preserves_hidden_residue(self):
        catalog = self.catalog()
        args = ["--catalog", str(catalog)]
        stage = catalog.parent / "stage"
        stage.rmdir()
        for case in ("missing", "residue"):
            if case == "residue":
                stage.mkdir()
                (stage / ".sensitive-text").write_bytes(b"preserve")
            with self.subTest(case=case), mock.patch.object(snapshot, "check_writers"):
                self.assertIn("stage/", self.execute(*self.args, *args, status=1))
                self.assertIn("禁止清理隔离件", self.execute(*self.args, *args, "--stopped", status=1))
                self.assertFalse(self.target.exists())
        self.assertEqual((stage / ".sensitive-text").read_bytes(), b"preserve")
        self.assertEqual(self.backup()["count"], 5)

    def test_snapshot_cannot_write_into_stage(self):
        catalog = self.catalog()
        stage = catalog.parent / "stage"
        args = ["--data", str(self.data), "--catalog", str(catalog), "--out", str(stage / "bad")]
        with mock.patch.object(snapshot, "check_writers"):
            self.assertIn("stage/", self.execute(*args, "--stopped", status=1))
        self.assertEqual(list(stage.iterdir()), [])

    def test_stage_activity_at_either_writer_check_prevents_manifest(self):
        catalog = self.catalog()
        args = ["--catalog", str(catalog)]
        residue = catalog.parent / "stage" / ".sensitive-text"
        for after_copy in (False, True):
            def simulate(state):
                if self.target.exists() == after_copy:
                    residue.write_bytes(b"preserve")

            with self.subTest(after_copy=after_copy), mock.patch.object(snapshot, "check_writers", side_effect=simulate):
                self.assertIn("stage/", self.execute(*self.args, *args, "--stopped", status=1))
                self.assertEqual(self.target.exists(), after_copy)
                self.assertFalse((self.target / "manifest.json").exists())
                self.assertEqual(residue.read_bytes(), b"preserve")
                residue.rename(self.root / str(after_copy))

    def test_stage_replaced_with_empty_directory_invalidates_batch(self):
        catalog = self.catalog()
        stage = catalog.parent / "stage"

        def replace_stage(state):
            if self.target.exists():
                stage.rename(self.root / "original-stage")
                stage.mkdir()

        with mock.patch.object(snapshot, "check_writers", side_effect=replace_stage):
            error = self.execute(*self.args, "--catalog", str(catalog), "--stopped", status=1)
            self.assertIn("stage/", error)
        self.assertFalse((self.target / "manifest.json").exists())

    def test_active_catalog_stage_in_wal_rejected_and_source_unchanged(self):
        catalog = self.catalog()
        external = self.root / "external"
        shutil.copyfile(catalog, external)
        with contextlib.closing(sqlite3.connect(external)) as db:
            db.execute("INSERT INTO node VALUES (3,'pending',NULL)")
            db.commit()
            shutil.copyfile(str(external) + "-wal", str(catalog) + "-wal")
        before = snapshot.inventory(self.data, catalog=catalog)
        args = ["--catalog", str(catalog)]
        self.assertIn("WAL", self.execute(*self.args, *args)["stageCheck"])
        with mock.patch.object(snapshot, "check_writers"):
            self.assertIn("node.stage", self.execute(*self.args, *args, "--stopped", status=1))
        self.assertEqual(snapshot.inventory(self.data, catalog=catalog), before)
        self.assertFalse((self.target / "manifest.json").exists())

    def test_verify_rejects_active_catalog_or_downgrade(self):
        self.backup("--catalog", str(self.catalog()))
        copy = self.target / "catalog.sqlite3"
        with contextlib.closing(sqlite3.connect(copy)) as db:
            db.execute("UPDATE node SET stage='pending' WHERE id=1")
            db.commit()
        self.assertIn("node.stage", self.execute(*self.verify, status=1))
        path = self.target / "manifest.json"
        manifest = json.loads(path.read_bytes())
        manifest["format"] = snapshot.VERSION
        del manifest["files"]["catalog.sqlite3"]
        path.write_text(json.dumps(manifest))
        self.assertIn("数量", self.execute(*self.verify, status=1))

    def test_preflight_only_reads_headers_and_fails_closed(self):
        before = snapshot.inventory(self.data)
        result = self.execute(*self.args)
        self.assertEqual(result["mode"], "preflight")
        self.assertEqual(len(result["files"]), 5)
        self.assertEqual(snapshot.inventory(self.data), before)
        with mock.patch.object(snapshot.shutil, "disk_usage", return_value=mock.Mock(free=1)):
            self.assertFalse(self.execute(*self.args)["fits"])
            self.assertIn("空间", self.execute(*self.args, "--stopped", status=1))
        self.assertFalse(self.target.exists())
        (self.data / snapshot.FILES[4]).rename(self.root / "hidden")
        self.assertIn("缺少", self.execute(*self.args, status=1))
        self.assertFalse(self.target.exists())

    def test_proc_guard_refuses_writable_db_or_wal_and_ignores_unrelated(self):
        proc = self.root / "proc"
        fd = proc / "1/fd"
        info = proc / "1/fdinfo"
        fd.mkdir(parents=True)
        info.mkdir()
        (fd / "8").write_bytes(b"unrelated")
        state = snapshot.inventory(self.data)
        with mock.patch.object(snapshot.sys, "platform", "linux"), \
                mock.patch.object(snapshot.os, "geteuid", create=True, return_value=0):
            for idx, filename in enumerate([self.db, Path(str(self.db) + "-wal")]):
                if idx:
                    filename.write_bytes(b"fixture")
                    state = snapshot.inventory(self.data)
                os.link(filename, fd / str(idx))
                (info / str(idx)).write_text("flags:\t0100002\n")
                with self.assertRaisesRegex(snapshot.Stop, "写句柄"):
                    snapshot.check_writers(state, proc)
                (info / str(idx)).write_text("flags:\t0100000\n")
                snapshot.check_writers(state, proc)
                (fd / str(idx)).unlink()

    def test_wal_commits_included_original_unchanged_and_verify_independent(self):
        # 让隔离来源包含未检查点的 WAL，不需要共享内存文件。
        external = self.root / "external"
        shutil.copyfile(self.db, external)
        with contextlib.closing(sqlite3.connect(external)) as db:
            db.execute("INSERT INTO example VALUES ('second')")
            db.commit()
            shutil.copyfile(str(external) + "-wal", str(self.db) + "-wal")
        before = snapshot.inventory(self.data)
        result = self.backup()
        self.assertEqual(snapshot.inventory(self.data), before)
        self.assertEqual(result["count"], 5)
        actual_files = {f.relative_to(self.target).as_posix() for f in self.target.rglob("*") if f.is_file()}
        self.assertEqual(actual_files, {*snapshot.FILES, "manifest.json"})
        manifest = (self.target / "manifest.json").read_bytes()
        self.assertNotIn(b"sensitive-text", manifest)
        self.assertEqual(result["manifestSha256"], hashlib.sha256(manifest).hexdigest())
        self.assertEqual(json.loads(manifest)["files"]["huobao.sqlite3"]["rows"]["example"], 2)
        self.data.rename(self.root / "hidden")
        self.assertTrue(self.execute(*self.verify, "--manifest-sha256", result["manifestSha256"])["pinned"])
        self.assertIn("清单摘要", self.execute(*self.verify, "--manifest-sha256", "0" * 64, status=1))

    def test_changed_source_prevents_final_manifest(self):
        def simulate(state):
            if self.target.exists():
                (self.data / snapshot.FILES[1]).touch()
                Path(str(self.db) + "-wal").write_bytes(b"change")
        with mock.patch.object(snapshot, "check_writers", side_effect=simulate):
            self.assertIn("变化", self.execute(*self.args, "--stopped", status=1))
        self.assertFalse((self.target / "manifest.json").exists())
        self.execute(*self.verify, status=1)

    def test_refuse_nonisolated_target_existing_target_or_tampered_backup(self):
        self.execute("--data", str(self.data), "--out", str(self.data / "static" / "bad"), "--stopped", status=1)
        self.backup()
        self.assertIn("全新", self.execute(*self.args, "--stopped", status=1))
        with contextlib.closing(sqlite3.connect(self.target / "huobao.sqlite3")) as db:
            db.execute("UPDATE example SET secret='changed'")
            db.commit()
        self.assertIn("不符", self.execute(*self.verify, status=1))


if __name__ == "__main__":
    unittest.main()
