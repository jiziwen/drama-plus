#!/usr/bin/env python3
"""
Shared constants, regex patterns, and helper utilities for `novel-to-standard-script` validation.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field

HEADER_FIELDS = [
    "场次",
    "标题",
    "场景",
    "天气/环境",
    "人物",
    "道具",
    "生物",
    "群众",
    "音色",
    "【台词字数】",
]

ALLOWED_SCENE_TIMES = {"白天", "夜", "下雪白天", "雪夜"}
ALLOWED_PROP_STATES = {"碎裂状态", "断裂状态", "撕裂状态"}
FORBIDDEN_OUTFIT_WORDS = (
    "褶皱", "病弱", "破损", "破烂", "染血", "带血", "带伤", "断袖", "受伤", "狼狈", "湿透",
)
FORBIDDEN_OFFSCREEN_CAST = ("系统", "旁白", "画外音", "信息音轨")
FORBIDDEN_FIXED_FURNISHINGS = (
    "龙椅", "凤椅", "宝座", "台阶", "丹陛", "盘龙柱", "巨柱", "屏风", "御案",
    "条案", "挂画", "壁画", "牌匾", "匾额", "雕花木窗", "木窗", "殿门", "床榻", "龙榻",
)
FORBIDDEN_DURATION_RE = re.compile(
    r"(?:总体时长|本场预计时长|预计总时长|预计时长|^\s*(?:\*\*)?时长(?:\*\*)?\s*[：:])"
)
FORBIDDEN_INFO_PLACEHOLDERS = ("指定人物", "某人", "相关角色", "仅屏幕显示", "仅显示，无人朗读", "无人朗读")
FORBIDDEN_VOICE_SUBSTR = ("屏幕", "画面", "字幕", "告示", "招牌")

EPISODE_LINE_RE = re.compile(r"^(?:#{1,6}\s*)?第\s*(\d+)\s*集(.*)$")
SCENE_COUNT_RE = re.compile(r"^【总场次数】\s*[：:]\s*(\d+)\s*$")
BARE_SCENE_COUNT_RE = re.compile(r"^总场次数\s*[：:]\s*\d+\s*$")
HEADER_LINE_RE = re.compile(r"^\*\*([^*]+)\*\*[：:]\s*(.+?)\s*$")
SCENE_ID_RE = re.compile(r"^(\d+)-(\d{2,})$")
VOICE_ITEM_RE = re.compile(r"^([^=＝、，,\s]+)[=＝]⏱️\[([^\]]+)\][｜|](\d+岁)$")
DIALOGUE_LINE_RE = re.compile(r"^△\s*([^：:\r\n]+?)[：:]\s*(.+)$")
UNMARKED_SPEAKER_RE = re.compile(
    r"^[\u4e00-\u9fffA-Za-z0-9_]{1,24}(?:（[^）]{1,20}）|\([^)]{1,20}\))?[：:]\s*\S+"
)
MIXED_SPEECH_PROSE_RE = re.compile(r"(?:说道|问道|答道|喊道|吼道|冷笑道|怒道|低声道|喃喃道)[：:，,]?\s*[“「『]")
COUNTABLE_CHAR_RE = re.compile(r"[0-9A-Za-z\u4e00-\u9fff]")
QUOTE_SPAN_RE = re.compile(r"“[^”]*”|「[^」]*」|『[^』]*』|\"[^\"]*\"|《[^》]*》")
BRACKET_SPAN_RE = re.compile(r"【[^】]*】")
PAREN_CUE_RE = re.compile(r"（[^）]*）|\([^)]*\)")
DIVIDER_LINE = "=" * 60


@dataclass
class AssetRegistrySummary:
    characters: set[str] = field(default_factory=set)
    scenes: dict[str, str] = field(default_factory=dict)
    props: set[str] = field(default_factory=set)
    creatures: set[str] = field(default_factory=set)
    crowds: set[str] = field(default_factory=set)
    voices: dict[str, str] = field(default_factory=dict)
    episode_scene_counts: dict[int, int] = field(default_factory=dict)


def split_items(val: str) -> list[str]:
    v = val.strip()
    if v in {"无", "暂无", "-"}:
        return []
    return [item.strip() for item in re.split(r"[、，,](?![^（(\[]*[）)\]])", v) if item.strip()]


def count_spoken_chars(text: str) -> int:
    return len(COUNTABLE_CHAR_RE.findall(text))


def strip_unquoted_parens(text: str) -> str:
    quotes = [m.span() for m in QUOTE_SPAN_RE.finditer(text)]

    def _repl(match: re.Match[str]) -> str:
        s, e = match.span()
        if any(qs <= s and e <= qe for qs, qe in quotes):
            return match.group(0)
        return ""

    return PAREN_CUE_RE.sub(_repl, text)


def check_no_asset_suffix_in_speech(
    segment: str,
    line_no: int,
    cast_by_base: dict[str, list[str]],
    creature_by_base: dict[str, list[str]],
    err_fn,
) -> None:
    for base in list(cast_by_base.keys()) + list(creature_by_base.keys()):
        if re.search(rf"{re.escape(base)}_", segment):
            err_fn(line_no, f"口播台词、引号或屏幕文字内严禁泄露资产后缀 `{base}_...`: `{segment}`")


def check_narration_assets(
    line: str,
    line_no: int,
    cast_by_base: dict[str, list[str]],
    cast_full_set: set[str],
    prop_items: list[str],
    creature_items: list[str],
    err_fn,
) -> None:
    masked = QUOTE_SPAN_RE.sub("", line)
    masked = BRACKET_SPAN_RE.sub("", masked)
    tokens = sorted(
        list(cast_full_set) + prop_items + creature_items,
        key=len,
        reverse=True,
    )
    for tok in tokens:
        masked = masked.replace(tok, " " * len(tok))
    for base, full_opts in cast_by_base.items():
        if re.search(rf"(?<![\u4e00-\u9fffA-Za-z0-9_]){re.escape(base)}(?!_)", masked):
            err_fn(line_no, f"正文/承接叙述中的在场人物 `{base}` 未绑定资产名 {full_opts}: `{line}`")
