"""Async CLI bridge & persistent ledger helpers for V3.0 rolling custody workflow."""
from __future__ import annotations

import asyncio
import json
import os
import re
import time
from datetime import datetime, timezone, timedelta
from pathlib import Path
from typing import Any

TZ_CN = timezone(timedelta(hours=8))

TRANSIENT_ERR_RE = re.compile(
    r"\b(20005|20010|20061|20115|40012|429)\b|并发|繁忙|稍后重试|timeout|timed out|VOICE_CHANNEL_BUSY|生成失败|渲染失败|版权校验",
    re.IGNORECASE,
)


def now_cn_str() -> str:
    return datetime.now(TZ_CN).strftime("%Y-%m-%d %H:%M:%S")


def fmt_duration(sec: float) -> str:
    sec = max(0, int(round(sec)))
    m, s = divmod(sec, 60)
    h, m = divmod(m, 60)
    if h:
        return f"{h}h{m:02d}m{s:02d}s"
    if m:
        return f"{m}m{s:02d}s"
    return f"{s}s"


def is_transient_error(msg: str) -> bool:
    return bool(TRANSIENT_ERR_RE.search(msg or ""))


def parse_last_json(stdout: str) -> Any:
    text = (stdout or "").strip()
    if not text:
        raise ValueError("CLI returned empty stdout")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        # Fallback: locate last top-level JSON object/array
        idx_obj = text.rfind("\n{")
        idx_arr = text.rfind("\n[")
        idx = max(idx_obj, idx_arr)
        if idx >= 0:
            return json.loads(text[idx + 1 :])
        raise


class CliRunner:
    def __init__(self, workspace: str, cli_rel: str = "../.agents/skills/video-gen-custody/scripts/cli.ts"):
        self.workspace = workspace
        self.cli_rel = cli_rel
        # Limit concurrent tsx startups slightly to avoid CPU spikes while staying fast
        self._sem = asyncio.Semaphore(6)

    async def run(self, args: list[str], allow_nonzero: bool = False, timeout: int = 180) -> dict[str, Any]:
        cmd = ["pnpm", "--dir", "backend", "exec", "tsx", self.cli_rel, *args]
        async with self._sem:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                cwd=self.workspace,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            try:
                stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=timeout)
            except asyncio.TimeoutError:
                proc.kill()
                await proc.communicate()
                raise RuntimeError(f"CLI timeout ({timeout}s): {' '.join(args[:4])}")

        stdout = stdout_b.decode("utf-8", errors="replace").strip()
        stderr = stderr_b.decode("utf-8", errors="replace").strip()
        if proc.returncode != 0 and not allow_nonzero:
            detail = stderr or stdout or f"exit {proc.returncode}"
            raise RuntimeError(f"CLI failed ({proc.returncode}) [{' '.join(args[:3])}]: {detail[:500]}")

        try:
            data = parse_last_json(stdout)
        except Exception:
            data = {"rawStdout": stdout[:600], "rawStderr": stderr[:600], "exitCode": proc.returncode}
        if isinstance(data, dict):
            data["_exitCode"] = proc.returncode
        return data if isinstance(data, dict) else {"data": data, "_exitCode": proc.returncode}

    async def accounts(
        self,
        model: str | None = None,
        allowed: list[str] | None = None,
        disabled: list[str] | None = None,
    ) -> dict[str, Any]:
        args = ["accounts"]
        if model:
            args += ["--model", model]
        if allowed:
            args += ["--allowed", ",".join(allowed)]
        if disabled:
            args += ["--disabled", ",".join(disabled)]
        return await self.run(args)

    async def scan(self, project_id: str) -> dict[str, Any]:
        return await self.run(["scan", "--project-id", project_id])

    async def board(self) -> dict[str, Any]:
        return await self.run(["board"])

    async def pull(self, project_id: str, episode_number: int, out_dir: str) -> dict[str, Any]:
        return await self.run([
            "pull", "--project-id", project_id,
            "--episode-number", str(episode_number),
            "--out-dir", out_dir,
        ])

    async def gate(self, work_dir: str, critic_file: str | None = None) -> dict[str, Any]:
        args = ["gate", "--work-dir", work_dir]
        if critic_file and os.path.exists(critic_file):
            args += ["--critic-file", critic_file]
        return await self.run(args, allow_nonzero=True)

    async def apply(self, work_dir: str, critic_file: str | None = None, force_revision: bool = False) -> dict[str, Any]:
        args = ["apply", "--work-dir", work_dir]
        if critic_file and os.path.exists(critic_file):
            args += ["--critic-file", critic_file]
        if force_revision:
            args.append("--force-revision")
        return await self.run(args)

    async def status(self, project_id: str, episode_id: str) -> dict[str, Any]:
        return await self.run(["status", "--project-id", project_id, "--episode-id", episode_id])

    async def submit_one(
        self,
        project_id: str,
        episode_id: str,
        card_id: str,
        config_id: int | None = None,
        allow_redraw: bool = False,
        audio_fallback: bool = False,
        allowed: list[str] | None = None,
        disabled: list[str] | None = None,
    ) -> dict[str, Any]:
        args = [
            "submit",
            "--project-id", project_id,
            "--episode-id", episode_id,
            "--card-ids", card_id,
        ]
        if config_id is not None:
            args += ["--config-id", str(config_id)]
        if allow_redraw:
            args += ["--allow-redraw", card_id]
        if audio_fallback:
            args.append("--audio-fallback")
        if allowed:
            args += ["--allowed", ",".join(allowed)]
        if disabled:
            args += ["--disabled", ",".join(disabled)]
        return await self.run(args, timeout=240 if audio_fallback else 180)

    async def sheet(
        self,
        project_id: str,
        episode_id: str,
        card_id: str | None,
        out_dir: str,
        mode: str = "tail",
        card_ids: list[str] | None = None,
        for_card: str | None = None,
    ) -> dict[str, Any]:
        args = ["sheet", "--project-id", project_id, "--episode-id", episode_id, "--out-dir", out_dir, "--mode", mode]
        if card_ids:
            args += ["--card-ids", ",".join(card_ids)]
            if for_card:
                args += ["--for-card", for_card]
        elif card_id:
            args += ["--card-id", card_id]
        else:
            raise ValueError("sheet requires card_id or card_ids")
        return await self.run(args, timeout=240 + 120 * max(0, len(card_ids or []) - 1))

    async def lock_frame(
        self,
        project_id: str,
        episode_id: str,
        card_id: str,
        tail_off: bool = False,
        tail_card: str | None = None,
        tail_sec: float | None = None,
        style_off: bool = False,
        style_shot: int | None = None,
        style_card: str | None = None,
        style_sec: float | None = None,
        tail_manifest: str | None = None,
        style_manifest: str | None = None,
    ) -> dict[str, Any]:
        args = ["lock-frame", "--project-id", project_id, "--episode-id", episode_id, "--card-id", card_id]
        if tail_off:
            args.append("--tail-off")
        elif tail_card and tail_sec is not None:
            args += ["--tail-card", tail_card, "--tail-sec", f"{tail_sec:.3f}"]
            if tail_manifest:
                args += ["--tail-manifest", tail_manifest]
        if style_shot is not None:
            args += ["--style-shot", str(style_shot)]
            if style_off:
                args.append("--style-off")
            elif style_card and style_sec is not None:
                args += ["--style-card", style_card, "--style-sec", f"{style_sec:.3f}"]
                if style_manifest:
                    args += ["--style-manifest", style_manifest]
        return await self.run(args)


def append_episode_record(scratch_root: str, record: dict[str, Any]) -> None:
    root = Path(scratch_root)
    root.mkdir(parents=True, exist_ok=True)
    jsonl_path = root / "batch-metrics.jsonl"
    with jsonl_path.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")

    ledger_path = root / "custody_state.md"
    line = (
        f"| 第{record['episodeNumber']}集 | {record.get('status', 'done')} "
        f"| {record.get('readyCount', 0)}/{record.get('totalCards', 0)} "
        f"| 改写 {record.get('dialogueRewrites', 0)}/{record.get('dialogueTotal', 0)} 句 "
        f"| 精修 {fmt_duration(record.get('polishSec', 0))} "
        f"| 生片+审帧 {fmt_duration(record.get('renderSec', 0))} "
        f"| 总耗时 {fmt_duration(record.get('totalSec', 0))} "
        f"| {record.get('finishedAt', now_cn_str())} | {record.get('note', '')} |\n"
    )
    if not ledger_path.exists():
        header = (
            "# 《族谱》V3.0 流动蓄水托管台账\n\n"
            "| 集数 | 状态 | 成片 | 台词精修 | AI 精修耗时 | 渲染+审帧耗时 | 端到端耗时 | 完成时间 | 备注 |\n"
            "| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n"
        )
        ledger_path.write_text(header + line, encoding="utf-8")
    else:
        with ledger_path.open("a", encoding="utf-8") as f:
            f.write(line)
