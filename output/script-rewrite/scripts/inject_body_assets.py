#!/usr/bin/env python3
"""Deterministic, lossless character-asset injection for scene body text.

Replaces appearing character mentions in scene narration & speaker labels with
their exact scene-locked asset names (e.g., `楚逸` -> `楚逸_龙袍`,
`韩正道` -> `韩正道_红色官袍_带血迹`, `太后李氏` -> `李太后_紫色宫装`), while
strictly protecting:
  1. Spoken dialogue after an unquoted speaker colon (`：`) and quoted speech
     (`“...”`, `「...」`, `『...』`) so TTS/voiceover never reads `_龙袍` aloud.
  2. System popups and adaptation notes (`【叮...】`, `【触发...】`, etc.).
  3. Scene prop ownership names (e.g., `赵横的佩刀`, `楚逸的扳指`).
  4. Clan/estate compounds (`韩府`, `苏家`, `李氏`) and already-suffixed names.
"""

from __future__ import annotations

import re

SYSTEM_LINE_PREFIXES = (
    "【叮",
    "【触发",
    "【检测",
    "【震惊",
    "【续命",
    "【累计",
    "【解锁",
    "【说明",
    "【系统",
    "【警告",
    "【恭喜",
    "【祝宿主",
    "【适配原著",
    "【武装原著",
    "【坦克原著",
    "【武器原著",
    "【重构原著",
    "【火箭原著",
    "【系统永久休眠",
)

# Exact, unambiguous full-name aliases mapped to their canonical base name.
# Generic titles (e.g. 陛下/皇后/丞相/太监/侍郎) are intentionally excluded so
# prose phrases like "丞相苏威" or "皇后娘娘" are never doubled or broken.
SAFE_EXACT_ALIASES: dict[str, list[str]] = {
    "李太后": ["太后李氏"],
    "钱多多": ["钱有德"],
    "保罗": ["保罗·梅尔"],
    "阿尔瓦雷斯": ["唐·阿尔瓦雷斯"],
    "蒙洛": ["让·德·蒙洛"],
    "安亲王": ["安亲王楚衡"],
    "雷金纳德": ["雷金的支持者", "雷金的"],
    "李三": ["鬼手李三"],
    "掌事嬷嬷刘氏": ["刘嬷嬷"],
    "刘嬷嬷": ["掌事嬷嬷刘氏"],
}

# Exact 1-based line-number switch points for the only 2 mid-scene outfit changes
# across all 540 scenes in the 102-episode script.
MID_SCENE_SWITCHES: dict[str, dict[str, list[tuple[int, str]]]] = {
    "42-02": {
        "明珠公主": [(0, "明珠公主_红色皮袄"), (67, "明珠公主_丝绸长裙")],
    },
    "68-04": {
        "楚逸": [(0, "楚逸_常服"), (112, "楚逸_龙袍")],
    },
}

QUOTED_SPAN_RE = re.compile(r"“[^”]*”|「[^」]*」|『[^』]*』|【[^】]*】")


def find_first_unquoted_colon(line: str) -> int:
    """Return index of the first full-width `：` outside quotes/brackets, or -1."""
    depth_quote = 0
    depth_corner = 0
    depth_double_corner = 0
    depth_bracket = 0
    for idx, ch in enumerate(line):
        if ch == "“":
            depth_quote += 1
        elif ch == "”" and depth_quote > 0:
            depth_quote -= 1
        elif ch == "「":
            depth_corner += 1
        elif ch == "」" and depth_corner > 0:
            depth_corner -= 1
        elif ch == "『":
            depth_double_corner += 1
        elif ch == "』" and depth_double_corner > 0:
            depth_double_corner -= 1
        elif ch == "【":
            depth_bracket += 1
        elif ch == "】" and depth_bracket > 0:
            depth_bracket -= 1
        elif (
            ch == "："
            and depth_quote == 0
            and depth_corner == 0
            and depth_double_corner == 0
            and depth_bracket == 0
        ):
            return idx
    return -1


def build_char_map_for_line(
    scene_id: str,
    line_num: int,
    scene_characters: list[str],
) -> dict[str, str]:
    """Build {surface_name -> full_asset_name} for one line in a scene."""
    base_to_asset: dict[str, str] = {}
    for asset in scene_characters:
        base = asset.split("_", 1)[0]
        if base not in base_to_asset:
            base_to_asset[base] = asset

    # Apply exact mid-scene outfit transitions where applicable
    switches = MID_SCENE_SWITCHES.get(scene_id)
    if switches:
        for base, steps in switches.items():
            chosen = steps[0][1]
            for start_ln, variant in steps:
                if line_num >= start_ln:
                    chosen = variant
            base_to_asset[base] = chosen

    surface_map: dict[str, str] = {}
    for base, full_asset in base_to_asset.items():
        if len(base) >= 2:
            surface_map[base] = full_asset
        for alias in SAFE_EXACT_ALIASES.get(base, []):
            if alias not in surface_map:
                surface_map[alias] = full_asset
    return surface_map


def build_prop_mask_patterns(scene_props: list[str]) -> list[str]:
    """Collect prop surface strings (with/without state suffix) to protect from partial replacement."""
    terms: set[str] = set()
    for p in scene_props:
        if not p:
            continue
        terms.add(p)
        base = p.split("_", 1)[0]
        if base:
            terms.add(base)
    return sorted(terms, key=len, reverse=True)


def replace_segment(
    segment: str,
    surface_map: dict[str, str],
    prop_terms: list[str],
) -> str:
    """Replace character names in a non-spoken text segment safely."""
    if not segment or not surface_map:
        return segment

    # Mask quoted spans & inline brackets first
    masks: list[str] = []

    def _mask(match: re.Match[str]) -> str:
        token = f"\x00M{len(masks)}\x00"
        masks.append(match.group(0))
        return token

    masked = QUOTED_SPAN_RE.sub(_mask, segment)

    # Mask prop names containing character ownership (e.g., 赵横的佩刀, 楚逸的扳指)
    if prop_terms:
        prop_re = re.compile("|".join(re.escape(t) for t in prop_terms))
        masked = prop_re.sub(_mask, masked)

    # Mask already-injected full asset names to guarantee strict idempotency
    full_assets = sorted(set(surface_map.values()), key=len, reverse=True)
    if full_assets:
        full_re = re.compile("|".join(re.escape(a) for a in full_assets))
        masked = full_re.sub(_mask, masked)

    # Single-pass longest-match-first character replacement with safe lookaround:
    # - Not preceded by `_` (never touch inside an existing suffix)
    # - Not followed by `_` (never double-suffix)
    # - Not followed by `府`/`家`/`氏` (never break `韩府`, `苏家`, `李氏` except `太后李氏` matched whole)
    keys = sorted(surface_map.keys(), key=len, reverse=True)
    pattern = re.compile(
        r"(?<!_)(" + "|".join(re.escape(k) for k in keys) + r")(?!_|府|家|氏)"
    )

    def _sub(match: re.Match[str]) -> str:
        return surface_map[match.group(1)]

    replaced = pattern.sub(_sub, masked)

    # Restore masks in reverse order (handles nested masks cleanly)
    for idx in range(len(masks) - 1, -1, -1):
        replaced = replaced.replace(f"\x00M{idx}\x00", masks[idx])
    return replaced


def inject_line(
    line: str,
    scene_id: str,
    line_num: int,
    scene_characters: list[str],
    scene_props: list[str],
) -> str:
    """Inject character asset names into a single body line."""
    stripped = line.strip()
    if not stripped or not scene_characters:
        return line
    if stripped.startswith(SYSTEM_LINE_PREFIXES):
        return line

    surface_map = build_char_map_for_line(scene_id, line_num, scene_characters)
    if not surface_map:
        return line
    prop_terms = build_prop_mask_patterns(scene_props)

    colon_idx = find_first_unquoted_colon(line)
    if colon_idx >= 0:
        left = line[:colon_idx]
        right = line[colon_idx:]  # includes `：` and all spoken words verbatim
        return replace_segment(left, surface_map, prop_terms) + right
    return replace_segment(line, surface_map, prop_terms)


def inject_scene_body_lines(
    raw_body_lines: list[str],
    scene_id: str,
    body_line_start: int,
    scene_characters: list[str],
    scene_props: list[str],
) -> list[str]:
    """Inject character asset names across all lines of one scene body."""
    return [
        inject_line(line, scene_id, body_line_start + offset, scene_characters, scene_props)
        for offset, line in enumerate(raw_body_lines)
    ]
