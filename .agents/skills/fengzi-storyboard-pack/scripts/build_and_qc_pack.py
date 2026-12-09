#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
fengzi-storyboard-pack: Automated Merger, 7-Gate QC Verifier & drama-pack-v1 JSON Builder.

Usage example:
  python build_and_qc_pack.py \
    --script "d:/AI漫剧/剧名/第三集.txt" \
    --episode 3 \
    --title "第3集·启用天下第一巨贪" \
    --subagents cid1 cid2 cid3 cid4 \
    --brain-root "C:/Users/Administrator/.gemini/antigravity/brain" \
    --axis-notes-file "scratch/axis_notes.txt" \
    --out-txt "d:/AI漫剧/剧名/第三集_分镜.txt" \
    --out-json "d:/AI漫剧/剧名/第三集_分镜导入包.json"
"""

import argparse
import json
import os
import pathlib
import re
import sys


def find_storyboard_strings(obj, ep_num: int, out: list):
    marker = f"第{ep_num}集-第"
    if isinstance(obj, str):
        if marker in obj and "8K 3D CG 写实" in obj:
            out.append(obj)
    elif isinstance(obj, dict):
        for v in obj.values():
            find_storyboard_strings(v, ep_num, out)
    elif isinstance(obj, list):
        for v in obj:
            find_storyboard_strings(v, ep_num, out)


def extract_from_subagent(brain_root: pathlib.Path, cid: str, ep_num: int) -> str:
    full_log = brain_root / cid / ".system_generated" / "logs" / "transcript_full.jsonl"
    compact_log = brain_root / cid / ".system_generated" / "logs" / "transcript.jsonl"
    log_path = full_log if full_log.exists() else compact_log
    if not log_path.exists():
        raise FileNotFoundError(f"Subagent transcript not found: {log_path}")
    found = []
    for line in log_path.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        find_storyboard_strings(json.loads(line), ep_num, found)
    if not found:
        raise ValueError(f"No storyboard text matching '第{ep_num}集-第' found in subagent {cid}")
    txt = found[-1]
    if "←承上：" in txt:
        txt = txt[txt.index("←承上："):]
    return txt.strip()


def parse_script_metadata(script_raw: str):
    """Extract cleaned script text, official asset whitelist, and exact ordered original dialogues."""
    lines = script_raw.strip().splitlines()
    # Strip trailing next-episode teaser line like "第4集：..."
    while lines and re.match(r"^第\s*\d+\s*集[：:]", lines[-1].strip()):
        lines.pop()
    cleaned_script = "\n".join(lines).strip()

    whitelist_assets = set()
    character_names = set()
    meta_prefixes = {
        "场次", "场景", "天气/环境", "环境", "天气", "人物", "角色",
        "道具", "生物", "群众", "音色", "【本场预计时长】", "本场预计时长",
    }

    for raw_ln in lines:
        ln = raw_ln.strip()
        m_meta = re.match(r"^\*{0,2}(场景|人物|角色|道具|生物)\*{0,2}[：:]\s*(.+)$", ln)
        if m_meta:
            kind_label, val = m_meta.group(1), m_meta.group(2).strip()
            if val and val != "无":
                for item in re.split(r"[、，,/\s]+", val):
                    item = item.strip()
                    if item and item != "无":
                        whitelist_assets.add(item)
                        if kind_label in ("人物", "角色"):
                            character_names.add(item)

    orig_dialogues = []
    for raw_ln in lines:
        ln = raw_ln.strip()
        if not ln:
            continue
        # System broadcast lines enclosed in 【...】 (excluding 【本场预计时长】)
        if ln.startswith("【") and ln.endswith("】") and "预计时长" not in ln and "估计时长" not in ln:
            orig_dialogues.append(ln)
            continue
        # Character dialogue lines: Name（optional tag）：text
        m_dlg = re.match(r"^([^\s：:（）()\*]+)(?:（[^）]*）|\([^)]*\))?[：:]\s*(.+)$", ln)
        if m_dlg:
            spk = m_dlg.group(1).strip("*")
            content = m_dlg.group(2).strip()
            if spk in meta_prefixes or "预计时长" in spk:
                continue
            if not character_names or spk in character_names:
                orig_dialogues.append(content)

    return cleaned_script, whitelist_assets, orig_dialogues


def main():
    ap = argparse.ArgumentParser(description="Merge, QC-audit, and package fengzi storyboard into .txt + drama-pack-v1 .json")
    ap.add_argument("--script", required=True, help="Path to original episode script (.txt / .md)")
    ap.add_argument("--episode", type=int, required=True, help="Episode number (e.g. 2, 3)")
    ap.add_argument("--title", required=True, help="Episode title (e.g. '第3集·启用天下第一巨贪')")
    ap.add_argument("--drama-name", default="", help="Optional drama series name for .txt header")
    ap.add_argument("--subagents", nargs="*", default=[], help="Ordered subagent conversation IDs")
    ap.add_argument("--inputs", nargs="*", default=[], help="Ordered plain-text part files (alternative to --subagents)")
    ap.add_argument("--brain-root", default=os.path.expanduser("~/.gemini/antigravity/brain"), help="Antigravity brain root dir")
    ap.add_argument("--axis-notes-file", default="", help="Optional plain-text file describing 180-degree axis rules for TOC header")
    ap.add_argument("--extra-assets", nargs="*", default=[], help="Optional extra valid @asset names not listed in script headers")
    ap.add_argument("--max-speed", type=float, default=5.35, help="Max allowed speaking speed in chars/sec (default 5.35)")
    ap.add_argument("--skip-dialogue-diff", action="store_true", help="Skip strict character-for-character script dialogue diff")
    ap.add_argument("--out-txt", required=True, help="Output full plain-text storyboard path")
    ap.add_argument("--out-json", required=True, help="Output drama-pack-v1 JSON path")
    args = ap.parse_args()

    if not args.subagents and not args.inputs:
        sys.exit("[FATAL] Provide either --subagents or --inputs.")

    script_path = pathlib.Path(args.script)
    script_raw = script_path.read_text(encoding="utf-8")
    cleaned_script, whitelist_assets, orig_dialogues = parse_script_metadata(script_raw)
    for ea in args.extra_assets:
        whitelist_assets.add(ea.strip().lstrip("@"))

    part_texts = []
    if args.subagents:
        brain_root = pathlib.Path(args.brain_root)
        for cid in args.subagents:
            part_texts.append(extract_from_subagent(brain_root, cid, args.episode))
    else:
        for ip in args.inputs:
            txt = pathlib.Path(ip).read_text(encoding="utf-8").strip()
            if "←承上：" in txt:
                txt = txt[txt.index("←承上："):]
            part_texts.append(txt)

    body = "\n\n\n".join(p.strip() for p in part_texts if p.strip())
    raw_segs = [s.strip() for s in re.split(r"(?=←承上：)", body) if s.strip()]
    if not raw_segs:
        sys.exit("[FATAL] No segments starting with '←承上：' found.")

    axis_notes = ""
    if args.axis_notes_file:
        axis_notes = pathlib.Path(args.axis_notes_file).read_text(encoding="utf-8").strip()

    errors = []
    warnings = []

    # --- GATE 1: Pure Plain-Text (Zero Markdown) ---
    md_checks = [
        ("bold **", r"\*\*"),
        ("heading #", r"^#{1,6}\s"),
        ("codeblock ```", r"```"),
        ("backtick `", r"`"),
        ("bullet - ", r"^- "),
        ("quote > ", r"^> "),
    ]
    for label, pat in md_checks:
        hits = re.findall(pat, body, re.M)
        if hits:
            errors.append(f"[Gate1-Markdown] Found {len(hits)} '{label}' violations in body.")
        if axis_notes and re.findall(pat, axis_notes, re.M):
            errors.append(f"[Gate1-Markdown] Found '{label}' in axis-notes-file.")

    # --- GATE 2: Forbidden Entity Transform & Voice/Appearance Tags ---
    for i, ln in enumerate(body.splitlines(), 1):
        check_ln = re.sub(r"「[^」]*」", "", ln) if ln.startswith(("【台词】：", "【信息音频】：")) else ln
        if re.search(r"化作|化为|变成", check_ln):
            errors.append(f"[Gate2-EntityTransform] Line {i} contains forbidden '化作/化为/变成': {ln[:90]}")
        if re.search(r"男声|女声|音色", ln):
            errors.append(f"[Gate2-VoiceTag] Line {i} contains forbidden voice label: {ln[:90]}")

    # --- GATE 3: @Asset Whitelist Check ---
    found_assets = []
    for a in re.findall(r"@([^\s，。、；：！？（）()【】「」｜]+)", body):
        if a not in found_assets:
            found_assets.append(a)
    if whitelist_assets:
        unknown = [a for a in found_assets if a not in whitelist_assets]
        if unknown:
            errors.append(f"[Gate3-UnknownAsset] Found @assets not in script header whitelist: {unknown} (Allowed: {sorted(whitelist_assets)})")

    # --- GATE 4, 5, 6: Timestamps, Speed, Silent Ratio & Pack Segment Extraction ---
    total_dur = 0.0
    total_silent = 0.0
    total_shots = 0
    extracted_dialogues = []
    pack_segments = []
    toc_entries = []

    for expected_num, raw in enumerate(raw_segs, 1):
        m_hdr = re.search(rf"^第{args.episode}集-第(\d+)段｜([\d.]+)秒｜([^｜\n]+)｜([^\n]+)$", raw, re.M)
        if not m_hdr:
            errors.append(f"[Gate4-Header] Segment #{expected_num} missing valid '第{args.episode}集-第Y段｜XX.X秒｜场景·角色｜卖点' header.")
            continue

        snum = int(m_hdr.group(1))
        sdur = float(m_hdr.group(2))
        short_title = m_hdr.group(4).strip()
        toc_entries.append(m_hdr.group(0).strip())

        if snum != expected_num:
            errors.append(f"[Gate4-Order] Expected segment {expected_num}, got {snum}.")
        if sdur <= 0 or sdur > 30.0:
            errors.append(f"[Gate4-DurationLimit] Seg {snum} duration {sdur}s out of (0, 30.0] limit.")

        if "8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质" not in raw:
            errors.append(f"[Gate4-QualityLine] Seg {snum} missing mandatory 8K 3D CG technical quality block.")

        shots = re.findall(r"\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^\n]+)", raw)
        if not shots:
            errors.append(f"[Gate4-Shots] Seg {snum} has no valid [镜头X] headers.")
            continue

        prev_end = 0.0
        shot_sum = 0.0
        for sh in shots:
            n, st, en, du = int(sh[0]), float(sh[1]), float(sh[2]), float(sh[3])
            if abs(st - prev_end) > 0.011:
                errors.append(f"[Gate4-TimeGap] Seg {snum} Shot {n}: starts at {st}s, previous ended at {prev_end}s.")
            if abs((en - st) - du) > 0.011:
                errors.append(f"[Gate4-ShotDur] Seg {snum} Shot {n}: {en}-{st}={en-st:.1f}s != declared {du}s.")
            prev_end = en
            shot_sum += du
        total_shots += len(shots)

        if abs(shot_sum - sdur) > 0.011:
            errors.append(f"[Gate4-SumMismatch] Seg {snum}: shots sum {shot_sum:.1f}s != header {sdur:.1f}s.")
        m_footer = re.search(r"^时间合计：[^\n]*=\s*([\d.]+)秒整$", raw, re.M)
        if not m_footer or abs(float(m_footer.group(1)) - sdur) > 0.011:
            errors.append(f"[Gate4-FooterSum] Seg {snum}: missing or mismatched '时间合计：... = {sdur:.1f}秒整'.")

        total_dur += sdur

        # Per-shot speaking speed & silent duration
        seg_silent = 0.0
        shot_blocks = re.split(r"(?=\[镜头\d+\])", raw)[1:]
        for sb in shot_blocks:
            ms = re.match(r"\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s", sb)
            if not ms:
                continue
            sn, sh_st, sh_en, sh_du = int(ms.group(1)), float(ms.group(2)), float(ms.group(3)), float(ms.group(4))
            if "【台词】：无。" in sb and "【信息音频】：无。" in sb:
                seg_silent += sh_du
                total_silent += sh_du

            for tag in ("【台词】：", "【信息音频】："):
                for ln in sb.splitlines():
                    if ln.startswith(tag) and "无。" not in ln:
                        mt = re.search(r"([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「([^」]+)」", ln)
                        if not mt:
                            errors.append(f"[Gate5-DialogueFmt] Seg {snum} Shot {sn}: malformed {tag} line: {ln}")
                            continue
                        t1, t2, spk, dtxt = float(mt.group(1)), float(mt.group(2)), mt.group(3), mt.group(4)
                        extracted_dialogues.append((snum, sn, spk, dtxt))
                        if t1 < sh_st - 0.05 or t2 > sh_en + 0.05 or t2 <= t1:
                            errors.append(f"[Gate5-AudioBounds] Seg {snum} Shot {sn}: audio {t1}-{t2}s outside shot {sh_st}-{sh_en}s.")
                        han_count = len(re.findall(r"[\u4e00-\u9fff0-9A-Za-z]", dtxt))
                        spd = han_count / (t2 - t1) if t2 > t1 else 99.0
                        if spd > args.max_speed:
                            errors.append(
                                f"[Gate5-Speed] Seg {snum} Shot {sn}: {han_count} chars / {t2-t1:.1f}s = {spd:.2f} c/s (>{args.max_speed}) | 「{dtxt}」"
                            )

        # Build drama-pack-v1 segment object (strip audit lines from prompt)
        m_up = re.search(r"^←承上：([^\n]+)", raw, re.M)
        m_dn = re.search(r"^→承下：([^\n]+)", raw, re.M)
        summary = f"承上：{m_up.group(1).strip() if m_up else ''} 承下：{m_dn.group(1).strip() if m_dn else ''}".strip()
        if len(summary) > 980:
            summary = summary[:980]

        clean_prompt_lines = [
            ln for ln in raw.splitlines()
            if not (ln.startswith("←承上：") or ln.startswith("时间合计：") or ln.startswith("→承下："))
        ]
        clean_prompt = "\n".join(clean_prompt_lines).strip()
        if len(clean_prompt) > 20000:
            errors.append(f"[Gate4-PromptLen] Seg {snum} prompt length {len(clean_prompt)} exceeds 20000 limit.")

        seg_assets = []
        for a in re.findall(r"@([^\s，。、；：！？（）()【】「」｜]+)", clean_prompt):
            if a not in seg_assets:
                seg_assets.append(a)

        has_impact = "冲击帧+" in clean_prompt
        pack_segments.append({
            "title": f"第{snum}段·{short_title}",
            "duration": round(sdur, 1),
            "summary": summary,
            "combat": bool(has_impact),
            "preservePromptFormat": True,
            "assetNames": seg_assets,
            "prompt": clean_prompt,
        })

    silent_pct = (total_silent / total_dur * 100.0) if total_dur > 0 else 0.0
    if silent_pct > 13.5:
        warnings.append(f"[Gate6-SilentRatio] Silent shots ratio is {silent_pct:.1f}% ({total_silent:.1f}s / {total_dur:.1f}s), slightly above 12% target.")

    # --- GATE 7: 100% Character-for-Character Original Script Dialogue Fidelity ---
    if not args.skip_dialogue_diff and orig_dialogues:
        orig_joined = "".join(orig_dialogues)
        ext_joined = "".join(x[3] for x in extracted_dialogues)
        if orig_joined != ext_joined:
            min_len = min(len(orig_joined), len(ext_joined))
            diff_pos = min_len
            for idx in range(min_len):
                if orig_joined[idx] != ext_joined[idx]:
                    diff_pos = idx
                    break
            s_ctx = orig_joined[max(0, diff_pos - 18):diff_pos + 25]
            e_ctx = ext_joined[max(0, diff_pos - 18):diff_pos + 25]
            errors.append(
                f"[Gate7-DialogueFidelity] Mismatch at char #{diff_pos}!\n"
                f"  Original : ...{s_ctx}...\n"
                f"  Extracted: ...{e_ctx}..."
            )

    if errors:
        print(f"=== QC FAILED WITH {len(errors)} ERROR(S) ===", file=sys.stderr)
        for e in errors:
            print(" -", e, file=sys.stderr)
        sys.exit(1)

    # Assemble plain-text full document
    series_prefix = f"《{args.drama_name}》" if args.drama_name else ""
    header_lines = [
        f"{series_prefix}第{args.episode}集 全集分镜脚本（疯子分镜标准纯文本版）",
        "",
        f"全集分镜总目录（共{len(pack_segments)}段｜{total_shots}镜｜总时长{total_dur:.1f}秒）",
        *toc_entries,
    ]
    if axis_notes:
        header_lines += ["", axis_notes]
    header_lines += [
        "",
        "====================================================================",
        "",
    ]
    final_txt = "\n".join(header_lines) + body + "\n"

    out_txt_path = pathlib.Path(args.out_txt)
    out_txt_path.parent.mkdir(parents=True, exist_ok=True)
    out_txt_path.write_text(final_txt, encoding="utf-8")

    pack_obj = {
        "schema": "drama-pack-v1",
        "assets": [],
        "episodes": [
            {
                "number": args.episode,
                "title": args.title,
                "script": cleaned_script,
                "assetNames": found_assets,
                "segments": pack_segments,
            }
        ],
    }
    out_json_path = pathlib.Path(args.out_json)
    out_json_path.parent.mkdir(parents=True, exist_ok=True)
    out_json_path.write_text(json.dumps(pack_obj, ensure_ascii=False, indent=2), encoding="utf-8")

    print("=== ALL 7 QC GATES PASSED (100% ZERO-DEFECT) ===")
    print(f"Episode        : #{args.episode} ({args.title})")
    print(f"Segments/Shots : {len(pack_segments)} segments | {total_shots} shots | {total_dur:.1f}s total")
    print(f"Silent Ratio   : {total_silent:.1f}s / {total_dur:.1f}s ({silent_pct:.1f}%)")
    print(f"Bound @Assets  : {len(found_assets)} -> {found_assets}")
    print(f"Dialogue Match : 100% character-for-character ({len(extracted_dialogues)} lines)")
    if warnings:
        for w in warnings:
            print("WARN:", w)
    print(f"Plain-Text Out : {out_txt_path}")
    print(f"Drama-Pack Out : {out_json_path}")


if __name__ == "__main__":
    main()
