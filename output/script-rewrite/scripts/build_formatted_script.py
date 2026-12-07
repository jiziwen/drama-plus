#!/usr/bin/env python3
"""
Lossless 9-field script formatter, validator, and final assembler for drama-plus 102 episodes.

Subcommands:
  --init-skeletons    Generate batches/skeleton_batch_1..6.json from scene_mapping_final.json,
                      scene_environments.json, and replaced/ep001..102.txt.
  --build-batch N     Validate batches/scene_meta_batch_N.json and deterministically assemble
                      batches/batch_N_epXXX_YYY.md with 100% lossless body fidelity.
  --assemble-all      Assemble all 6 batches into final/ (MD, DOCX, 全剧资产总表.md, 实体替换对照表.md).
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys

BASE_DIR = "/Users/jiwen/Documents/my/drama-plus/output/script-rewrite"
DICT_DIR = os.path.join(BASE_DIR, "dictionaries")
REPLACED_DIR = os.path.join(BASE_DIR, "replaced")
BATCH_DIR = os.path.join(BASE_DIR, "batches")
SCRIPTS_DIR = os.path.join(BASE_DIR, "scripts")

if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

from apply_entities import ENTITY_JSON, EntityReplacer
from export_final_bundle import BATCH_RANGES, assemble_all
from inject_body_assets import inject_line, inject_scene_body_lines

TRAILING_BOOK_SEP = "《朕都要死了，谁还惯着你们》"

FORBIDDEN_COSTUME_STATE_WORDS = (
    "褶皱", "病弱", "破损", "残破", "破烂", "脏污", "沾灰", "沾血", "带血",
    "带伤", "湿透", "凌乱", "焦黑", "撕裂", "碎裂", "断裂", "染血", "血污",
    "狼狈", "沾泥", "泥污", "发皱", "汗湿", "脱帽", "披头", "散发", "吐血",
)
ALLOWED_PROP_STATE_SUFFIXES = ("碎裂状态", "断裂状态", "撕裂状态")
OFFSCREEN_ONLY_SPEAKERS = {"震惊续命系统", "旁白", "画外音", "字幕", "系统音", "蓝牙音箱"}
CHAR_ASSET_RE = re.compile(r"^[^_\s]+_[^_\s]+(?:_[^_\s]+)?$")
EP_TITLE_SPACE_RE = re.compile(r"^(第\s*\d+\s*集)(?=[^\s:：|\-—–])")
DIALOGUE_LINE_RE = re.compile(
    r"^([^\s：:（）\(\)【】《》“”]{1,22})(?:（[^）]{0,24}）|\([^)]{0,24}\))?[：:](.*)$"
)


def normalize_episode_title(title_line: str) -> str:
    """Ensure 第N集 is followed by space/colon/dash so scriptVideoScriptImport.ts matches 102/102 titles."""
    return EP_TITLE_SPACE_RE.sub(r"\1 ", title_line, count=1)


def estimate_scene_duration(body_lines: list[str]) -> tuple[int, int, int]:
    """Estimate dialogue chars, action chars, and suggested duration in seconds."""
    dialogue_chars = 0
    action_chars = 0
    for raw in body_lines:
        s = raw.strip()
        if not s:
            continue
        m = DIALOGUE_LINE_RE.match(s)
        if m:
            dialogue_chars += len(m.group(2).strip())
        else:
            # Also count quoted speech inside narrative lines
            quoted = "".join(re.findall(r"[“「『]([^”」』]+)[”」』]", s))
            dialogue_chars += len(quoted)
            action_chars += max(0, len(s) - len(quoted))

    sec = dialogue_chars / 4.5 + action_chars / 18.0
    # Add small pacing buffer per scene, round to nearest integer, clamp >= 10
    suggested = max(10, int(round(sec + 4)))
    return dialogue_chars, action_chars, suggested


def detect_speakers_hint(body_lines: list[str], alias_lookup: dict[str, str], voice_flat: dict[str, str]) -> list[str]:
    """Best-effort speaker detection hint for batch extractors (advisory only)."""
    found: list[str] = []
    seen: set[str] = set()

    def _add(name: str) -> None:
        if name in voice_flat and name not in seen:
            seen.add(name)
            found.append(name)

    for raw in body_lines:
        s = raw.strip()
        if not s:
            continue
        if s.startswith(("【叮", "【触发", "【解锁", "【累计", "【恭喜", "【震惊续命系统", "【续命条件", "【奖励", "【最终评估", "【系统", "【本次震惊", "【当前寿命")):
            _add("震惊续命系统")
            continue
        m = DIALOGUE_LINE_RE.match(s)
        if m:
            raw_sp = m.group(1).strip()
            if raw_sp in voice_flat:
                _add(raw_sp)
            elif raw_sp in alias_lookup:
                _add(alias_lookup[raw_sp])
            else:
                # Try longest prefix match from canonical character names
                for cand in sorted(alias_lookup.keys(), key=len, reverse=True):
                    if len(cand) >= 2 and raw_sp.startswith(cand):
                        _add(alias_lookup[cand])
                        break
    return found


def build_episode_skeleton(
    ep: int,
    ep_occs: list[dict],
    envs: dict[str, str],
    alias_lookup: dict[str, str],
    voice_flat: dict[str, str],
) -> tuple[dict, list[dict], bool]:
    """Parse one episode into non-empty scenes with exact 1-based body line ranges."""
    ep_path = os.path.join(REPLACED_DIR, f"ep{ep:03d}.txt")
    lines = open(ep_path, "r", encoding="utf-8").read().split("\n")

    # Strip trailing 《朕都要死了，谁还惯着你们》 separator (ep001..ep027)
    effective_end = len(lines)
    removed_trailing_sep = False
    for idx in range(len(lines) - 1, max(-1, len(lines) - 5), -1):
        if lines[idx].strip() == TRAILING_BOOK_SEP:
            effective_end = idx
            removed_trailing_sep = True
            break

    # Locate each scene header (0-based line_in_episode in scene_mapping_final.json)
    occs_sorted = sorted(ep_occs, key=lambda x: x["line_in_episode"])
    located: list[tuple[int, dict]] = []
    for o in occs_sorted:
        li = o["line_in_episode"]
        if 0 <= li < effective_end and lines[li] == o["raw_line_replaced"]:
            located.append((li, o))
        else:
            raise RuntimeError(
                f"Header line mismatch in ep{ep:03d} idx={li}: "
                f"expected {o['raw_line_replaced']!r}, got {lines[li] if 0 <= li < len(lines) else None!r}"
            )

    # Extract title line and any pre-first-header lines (e.g. ep078-096 【适配原著】)
    first_hdr_idx = located[0][0]
    title_line = ""
    pre_scene_lines: list[dict] = []
    for idx in range(first_hdr_idx):
        s = lines[idx]
        if not s.strip():
            continue
        if not title_line:
            title_line = s
        else:
            pre_scene_lines.append({"line_num": idx + 1, "text": s})

    # Filter out empty-shell outer headers (where next header immediately follows with no non-empty body)
    skipped_shells: list[dict] = []
    active_headers: list[tuple[int, dict, int]] = []  # (hdr_idx, occ, next_idx)
    for i, (hdr_idx, occ) in enumerate(located):
        next_idx = located[i + 1][0] if i + 1 < len(located) else effective_end
        body_nonempty = [l for l in lines[hdr_idx + 1 : next_idx] if l.strip()]
        if not body_nonempty:
            skipped_shells.append({
                "episode": ep, "line_num": hdr_idx + 1,
                "raw_header_line": occ["raw_line_replaced"],
                "standard_scene": occ["standard_scene"],
                "reason": "empty_outer_shell_header_merged_with_following_scene",
            })
            continue
        active_headers.append((hdr_idx, occ, next_idx))

    scenes: list[dict] = []
    for sc_num, (hdr_idx, occ, next_idx) in enumerate(active_headers, 1):
        b_start, b_end = hdr_idx + 1, next_idx - 1
        while b_start <= b_end and not lines[b_start].strip():
            b_start += 1
        while b_end >= b_start and not lines[b_end].strip():
            b_end -= 1
        body_slice = lines[b_start : b_end + 1]
        std_scene = occ["standard_scene"]
        if std_scene not in envs:
            raise KeyError(f"Scene {std_scene!r} missing from scene_environments.json")
        d_chars, a_chars, dur = estimate_scene_duration(body_slice)
        scenes.append({
            "episode": ep, "scene_id": f"{ep}-{sc_num:02d}", "scene_index": sc_num,
            "raw_header_line": occ["raw_line_replaced"], "raw_header_line_num": hdr_idx + 1,
            "standard_scene": std_scene, "weather_env": envs[std_scene],
            "body_line_start": b_start + 1, "body_line_end": b_end + 1,
            "dialogue_char_count": d_chars, "action_char_count": a_chars,
            "suggested_duration_sec": dur,
            "detected_speakers_hint": detect_speakers_hint(body_slice, alias_lookup, voice_flat),
        })

    ep_obj = {
        "episode": ep, "title_line": title_line, "pre_scene_lines": pre_scene_lines,
        "removed_trailing_book_separator": removed_trailing_sep, "scenes": scenes,
    }
    return ep_obj, skipped_shells, removed_trailing_sep


def cmd_init_skeletons() -> None:
    os.makedirs(BATCH_DIR, exist_ok=True)
    smf = json.load(open(os.path.join(DICT_DIR, "scene_mapping_final.json"), encoding="utf-8"))
    envs = json.load(open(os.path.join(DICT_DIR, "scene_environments.json"), encoding="utf-8"))
    cv = json.load(open(os.path.join(DICT_DIR, "character_voice_registry.json"), encoding="utf-8"))

    by_ep: dict[int, list[dict]] = {}
    for occ in smf["by_occurrence"]:
        by_ep.setdefault(occ["episode"], []).append(occ)

    total_scenes_all = 0
    total_skipped_all = 0
    total_sep_removed = 0

    for batch_num, ep_start, ep_end in BATCH_RANGES:
        episodes_data, skipped_shells, batch_scenes = [], [], 0
        for ep in range(ep_start, ep_end + 1):
            ep_obj, shells, sep_rm = build_episode_skeleton(
                ep, by_ep[ep], envs, cv["speaker_alias_lookup"], cv["voice_table_flat"]
            )
            episodes_data.append(ep_obj)
            skipped_shells.extend(shells)
            batch_scenes += len(ep_obj["scenes"])
            total_sep_removed += int(sep_rm)
        total_scenes_all += batch_scenes
        total_skipped_all += len(skipped_shells)
        skel_out = {
            "batch": batch_num, "episode_start": ep_start, "episode_end": ep_end,
            "total_episodes": ep_end - ep_start + 1, "total_scenes": batch_scenes,
            "skipped_empty_shell_headers": skipped_shells, "episodes": episodes_data,
        }
        out_path = os.path.join(BATCH_DIR, f"skeleton_batch_{batch_num}.json")
        with open(out_path, "w", encoding="utf-8") as fh:
            json.dump(skel_out, fh, ensure_ascii=False, indent=2)
        print(f"  [batch-{batch_num}] ep{ep_start:03d}~ep{ep_end:03d}: {batch_scenes} scenes (skipped shells: {len(skipped_shells)})")
    print(f"Skeletons initialized! Total scenes: {total_scenes_all}, skipped shells: {total_skipped_all}, book seps cleaned: {total_sep_removed}")


def load_excluded_fixed_props() -> set[str]:
    pr = json.load(open(os.path.join(DICT_DIR, "prop_naming_rules.json"), encoding="utf-8"))
    excluded: set[str] = set()
    for k, v in pr["scene_fixed_furnishings_excluded"].items():
        if k == "edge_case_guidelines":
            continue
        if isinstance(v, list):
            for item in v:
                excluded.add(item.strip())
    return excluded


def validate_batch_meta(
    batch_num: int,
    skel: dict,
    meta: dict,
    cv: dict,
    excluded_props: set[str],
    replacer: EntityReplacer,
) -> list[str]:
    errors: list[str] = []
    if meta.get("batch") != batch_num:
        errors.append(f"meta.batch={meta.get('batch')} != {batch_num}")

    skel_ids = [sc["scene_id"] for ep in skel["episodes"] for sc in ep["scenes"]]
    meta_scenes = meta.get("scenes", [])
    meta_ids = [s.get("scene_id") for s in meta_scenes]

    if len(meta_ids) != len(set(meta_ids)):
        seen = set()
        dups = [x for x in meta_ids if x in seen or seen.add(x)]
        errors.append(f"Duplicate scene_ids in meta: {dups}")
    missing = [x for x in skel_ids if x not in set(meta_ids)]
    extra = [x for x in meta_ids if x not in set(skel_ids)]
    if missing:
        errors.append(f"Missing scene_ids ({len(missing)}): {missing[:10]}")
    if extra:
        errors.append(f"Unexpected scene_ids ({len(extra)}): {extra[:10]}")

    voice_flat = cv["voice_table_flat"]
    alias_lookup = cv["speaker_alias_lookup"]
    char_registry = cv["characters"]

    for sc in meta_scenes:
        sid = sc.get("scene_id", "<missing>")
        for field in ("characters", "props", "creatures", "crowds", "speakers"):
            if not isinstance(sc.get(field), list):
                errors.append(f"[{sid}] field '{field}' must be a list")

        dur = sc.get("duration_sec")
        if not isinstance(dur, int) or dur < 5 or dur > 600:
            errors.append(f"[{sid}] invalid duration_sec={dur!r} (expected int 5..600)")

        # Validate characters
        for ch in sc.get("characters", []):
            if not isinstance(ch, str) or not CHAR_ASSET_RE.match(ch):
                errors.append(f"[{sid}] invalid character format (must be 人物_服装[_状态]): {ch!r}")
                continue
            parts = ch.split("_")
            cname, costume = parts[0], parts[1]
            if cname in OFFSCREEN_ONLY_SPEAKERS:
                errors.append(f"[{sid}] off-screen speaker must NOT appear in characters: {ch!r}")
            for bad_w in FORBIDDEN_COSTUME_STATE_WORDS:
                if bad_w in costume:
                    errors.append(f"[{sid}] forbidden state word '{bad_w}' mixed into costume: {ch!r}")
            if cname in char_registry:
                allowed = char_registry[cname].get("costumes", [])
                if allowed and costume not in allowed:
                    errors.append(
                        f"[{sid}] character '{cname}' costume '{costume}' not in registry pool {allowed}"
                    )
            if replacer.apply(ch, track_stats=False) != ch or "倭寇" in ch:
                errors.append(f"[{sid}] real entity residual in character: {ch!r}")

        # Validate props
        for prop in sc.get("props", []):
            if not isinstance(prop, str) or not prop.strip():
                errors.append(f"[{sid}] empty/invalid prop entry: {prop!r}")
                continue
            base_prop = prop.split("_")[0]
            # Strip optional ownership prefix (e.g. "楚逸的龙椅" -> "龙椅")
            core_prop = base_prop.split("的", 1)[-1] if "的" in base_prop else base_prop
            if base_prop in excluded_props or core_prop in excluded_props:
                errors.append(f"[{sid}] scene-fixed furnishing must NOT appear in props: {prop!r}")
            if "_" in prop:
                parts = prop.split("_")
                if len(parts) != 2 or parts[1] not in ALLOWED_PROP_STATE_SUFFIXES:
                    errors.append(
                        f"[{sid}] invalid prop state suffix in {prop!r} "
                        f"(allowed only {ALLOWED_PROP_STATE_SUFFIXES}; intact props take NO suffix)"
                    )
            if replacer.apply(prop, track_stats=False) != prop or "倭寇" in prop:
                errors.append(f"[{sid}] real entity residual in prop: {prop!r}")

        # Validate creatures & crowds
        for fld in ("creatures", "crowds"):
            for item in sc.get(fld, []):
                if not isinstance(item, str) or not item.strip():
                    errors.append(f"[{sid}] empty/invalid {fld} entry: {item!r}")
                elif replacer.apply(item, track_stats=False) != item or "倭寇" in item:
                    errors.append(f"[{sid}] real entity residual in {fld}: {item!r}")

        # Validate speakers against voice_table_flat
        for sp in sc.get("speakers", []):
            if sp not in voice_flat:
                hint = alias_lookup.get(sp)
                extra_msg = f" (did you mean canonical '{hint}'?)" if hint else ""
                errors.append(f"[{sid}] speaker {sp!r} not in character_voice_registry.voice_table_flat{extra_msg}")

    return errors


def render_field_list(items: list[str]) -> str:
    dedup = list(dict.fromkeys(items))
    return "、".join(dedup) if dedup else "无"


def verify_batch_lossless(batch_num: int, skel: dict, meta_by_id: dict[str, dict], rendered_md: str) -> None:
    """Strip 9-field headers from rendered_md and verify 100% 1:1 line match with injected replaced/epNNN.txt."""
    header_prefixes = (
        "**场次**：", "**场景**：", "**天气/环境**：", "**人物**：",
        "**道具**：", "**生物**：", "**群众**：", "**音色**：", "**【本场预计时长】**：",
    )
    extracted_nonempty: list[str] = []
    in_voice_block = False
    for line in rendered_md.splitlines():
        s = line.strip()
        if not s:
            continue
        if s.startswith("**音色**："):
            in_voice_block = (s == "**音色**：")
            continue
        if s.startswith("**【本场预计时长】**："):
            in_voice_block = False
            continue
        if in_voice_block and "＝⏱️[" in s:
            continue
        if any(s.startswith(p) for p in header_prefixes):
            continue
        extracted_nonempty.append(line)

    expected_nonempty: list[str] = []
    for ep_obj in skel["episodes"]:
        ep = ep_obj["episode"]
        raw_lines = open(os.path.join(REPLACED_DIR, f"ep{ep:03d}.txt"), encoding="utf-8").read().split("\n")
        skip_line_nums = {sc["raw_header_line_num"] for sc in ep_obj["scenes"]}
        for sh in skel["skipped_empty_shell_headers"]:
            if sh["episode"] == ep:
                skip_line_nums.add(sh["line_num"])
        scene_ranges = [
            (sc["body_line_start"], sc["body_line_end"], sc["scene_id"], meta_by_id[sc["scene_id"]])
            for sc in ep_obj["scenes"]
        ]
        for idx, line in enumerate(raw_lines, 1):
            if idx in skip_line_nums:
                continue
            if not line.strip():
                continue
            if ep_obj["removed_trailing_book_separator"] and line.strip() == TRAILING_BOOK_SEP and idx >= len(raw_lines) - 4:
                continue
            if line == ep_obj["title_line"]:
                expected_nonempty.append(normalize_episode_title(line))
            else:
                matched_sc = next(((sid, m) for s0, s1, sid, m in scene_ranges if s0 <= idx <= s1), None)
                if matched_sc is not None:
                    sid, m = matched_sc
                    expected_nonempty.append(inject_line(line, sid, idx, m["characters"], m["props"]))
                else:
                    expected_nonempty.append(line)

    if extracted_nonempty != expected_nonempty:
        for i, (a, b) in enumerate(zip(extracted_nonempty, expected_nonempty)):
            if a != b:
                raise RuntimeError(
                    f"Lossless check FAILED in batch-{batch_num} at non-empty line #{i + 1}:\n"
                    f"  rendered: {a!r}\n  expected: {b!r}"
                )
        raise RuntimeError(
            f"Lossless line count mismatch in batch-{batch_num}: "
            f"rendered={len(extracted_nonempty)} vs expected={len(expected_nonempty)}"
        )


def cmd_build_batch(batch_num: int) -> None:
    skel_path = os.path.join(BATCH_DIR, f"skeleton_batch_{batch_num}.json")
    meta_path = os.path.join(BATCH_DIR, f"scene_meta_batch_{batch_num}.json")
    if not os.path.exists(skel_path):
        raise FileNotFoundError(f"Missing skeleton file: {skel_path}. Run --init-skeletons first.")
    if not os.path.exists(meta_path):
        raise FileNotFoundError(f"Missing scene metadata file: {meta_path}")

    skel = json.load(open(skel_path, encoding="utf-8"))
    meta = json.load(open(meta_path, encoding="utf-8"))
    cv = json.load(open(os.path.join(DICT_DIR, "character_voice_registry.json"), encoding="utf-8"))
    excluded_props = load_excluded_fixed_props()
    replacer = EntityReplacer(ENTITY_JSON)

    errors = validate_batch_meta(batch_num, skel, meta, cv, excluded_props, replacer)
    if errors:
        print(f"VALIDATION FAILED for batch-{batch_num} ({len(errors)} errors):", file=sys.stderr)
        for e in errors[:50]:
            print("  -", e, file=sys.stderr)
        if len(errors) > 50:
            print(f"  ... ({len(errors) - 50} more)", file=sys.stderr)
        sys.exit(1)

    meta_by_id = {s["scene_id"]: s for s in meta["scenes"]}
    voice_flat = cv["voice_table_flat"]
    ep_blocks: list[str] = []

    for ep_obj in skel["episodes"]:
        ep = ep_obj["episode"]
        ep_lines = open(os.path.join(REPLACED_DIR, f"ep{ep:03d}.txt"), encoding="utf-8").read().split("\n")
        parts: list[str] = [normalize_episode_title(ep_obj["title_line"])] + [p["text"] for p in ep_obj["pre_scene_lines"]] + [""]
        for sc in ep_obj["scenes"]:
            m = meta_by_id[sc["scene_id"]]
            speakers_dedup = list(dict.fromkeys(m["speakers"]))
            parts.extend([
                f"**场次**：{sc['scene_id']}",
                f"**场景**：{sc['standard_scene']}",
                f"**天气/环境**：{sc['weather_env']}",
                f"**人物**：{render_field_list(m['characters'])}",
                f"**道具**：{render_field_list(m['props'])}",
                f"**生物**：{render_field_list(m['creatures'])}",
                f"**群众**：{render_field_list(m['crowds'])}",
            ])
            if speakers_dedup:
                parts.append(f"**音色**：{'、'.join(voice_flat[sp] for sp in speakers_dedup)}")
            else:
                parts.append("**音色**：无")
            parts.extend([f"**【本场预计时长】**：{m['duration_sec']}秒", ""])
            parts.extend(
                inject_scene_body_lines(
                    ep_lines[sc["body_line_start"] - 1 : sc["body_line_end"]],
                    sc["scene_id"],
                    sc["body_line_start"],
                    m["characters"],
                    m["props"],
                )
            )
            parts.append("")
        ep_blocks.append("\n".join(parts).rstrip("\n"))

    rendered_md = "\n\n".join(ep_blocks) + "\n"
    verify_batch_lossless(batch_num, skel, meta_by_id, rendered_md)

    ep_start, ep_end = skel["episode_start"], skel["episode_end"]
    out_path = os.path.join(BATCH_DIR, f"batch_{batch_num}_ep{ep_start:03d}_{ep_end:03d}.md")
    with open(out_path, "w", encoding="utf-8") as fh:
        fh.write(rendered_md)

    print(
        f"[OK] batch-{batch_num} (ep{ep_start:03d}~ep{ep_end:03d}, {skel['total_scenes']} scenes) "
        f"validated & assembled losslessly -> {out_path}"
    )


def main() -> int:
    parser = argparse.ArgumentParser(description="drama-plus 102-episode lossless formatter & assembler")
    group = parser.add_mutually_exclusive_group(required=True)
    group.add_argument("--init-skeletons", action="store_true", help="Generate batches/skeleton_batch_1..6.json")
    group.add_argument("--build-batch", type=int, choices=[1, 2, 3, 4, 5, 6], help="Build & validate batch N")
    group.add_argument("--assemble-all", action="store_true", help="Assemble all 6 batches into final/")
    args = parser.parse_args()

    if args.init_skeletons:
        cmd_init_skeletons()
    elif args.build_batch is not None:
        cmd_build_batch(args.build_batch)
    elif args.assemble_all:
        res = assemble_all()
        print(json.dumps(res, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
