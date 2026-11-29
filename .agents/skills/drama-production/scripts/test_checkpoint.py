"""验证跨集隔离、重启、派工竞态及内容失效传播。"""

from contextlib import redirect_stdout
from io import StringIO
import json
from pathlib import Path
import random
import sys
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import checkpoint


class CheckpointTests(unittest.TestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def run_cli(self, *args):
        output = StringIO()
        with patch.object(sys, "argv", ["checkpoint.py", "--workdir", str(self.root), *args]), redirect_stdout(output):
            checkpoint.main()
        return json.loads(output.getvalue())

    def finish_unit(self, key, *inputs, output):
        batch = self.run_cli("begin", key, *inputs)["批次号"]
        self.run_cli("finish", key, "--token", batch, "--output", output)

    def test_fifty_episodes_resume_and_invalidate_only_affected_units(self):
        order = list(range(1, 51))
        random.Random(37).shuffle(order)
        for episode in order:
            key = f"ep{episode}"
            for name in ("剧本", "大纲", "分镜"):
                (self.root / f"{key}-{name}").write_text(f"{episode}-{name}", encoding="utf-8")
            self.finish_unit(f"{key}/大纲", "--input", f"{key}-剧本", output=f"{key}-大纲")
            self.finish_unit(f"{key}/分镜", "--after", f"{key}/大纲", output=f"{key}-分镜")
        before = self.run_cli("status")
        self.assertEqual(len(before), 100)
        self.assertEqual(set(before.values()), {"已完成"})
        (self.root / "ep51-剧本").write_text("新增", encoding="utf-8")
        self.assertEqual(before, self.run_cli("status"))
        (self.root / "ep3-剧本").write_text("仅第三集有改动", encoding="utf-8")
        after = self.run_cli("status")
        self.assertEqual({key for key in before if before[key] != after[key]}, {"ep3/大纲", "ep3/分镜"})
        self.finish_unit("ep3/大纲", "--input", "ep3-剧本", output="ep3-大纲")
        self.assertEqual(before, self.run_cli("status"))
        (self.root / "ep3-大纲").unlink()
        self.assertTrue(self.run_cli("status", "ep3/分镜")["ep3/分镜"].startswith("需重做"))

    def test_reassignment_and_changed_inputs_reject_stale_returns(self):
        script = self.root / "剧本"
        script.write_text("第一版", encoding="utf-8")
        (self.root / "草稿").write_text("工作稿", encoding="utf-8")
        first = self.run_cli("begin", "分镜", "--input", "剧本")["批次号"]
        second = self.run_cli("begin", "分镜", "--input", "剧本")["批次号"]
        with self.assertRaisesRegex(ValueError, "批次号已失效"):
            self.run_cli("finish", "分镜", "--token", first, "--output", "草稿")
        script.write_text("第二版", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "输入文件已变化"):
            self.run_cli("finish", "分镜", "--token", second, "--output", "草稿")
        self.assertEqual(self.run_cli("status", "分镜"), {"分镜": "进行中"})

    def test_cycles_and_out_of_workspace_inputs_are_rejected(self):
        (self.root / "素材").write_text("资料", encoding="utf-8")
        self.finish_unit("资产", "--input", "素材", output="素材")
        self.finish_unit("分镜", "--after", "资产", output="素材")
        with self.assertRaisesRegex(ValueError, "成环"):
            self.run_cli("begin", "资产", "--after", "分镜")
        with self.assertRaisesRegex(ValueError, "制作工作目录|不在工作目录内"):
            self.run_cli("begin", "其他", "--input", __file__)
        self.assertEqual(self.run_cli("status", "分镜"), {"分镜": "已完成"})


if __name__ == "__main__":
    unittest.main()
