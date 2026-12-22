#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Generic 8-Gate Hard QC + drama-pack-v1 Single-Episode / Multi-Episode Merger & Final Auditor.

Single-episode QC & pack:
  python qc_and_pack.py --drama-name "剧名" --out-dir "D:/out" --ep 1 --draft "D:/out/_work/ep001_draft.txt" --axis "D:/out/_work/ep001_axis.txt"

Merge range into drama-pack-v1 JSON:
  python qc_and_pack.py --out-dir "D:/out" --merge-all --start-ep 1 --end-ep 100 --out-merged "D:/out/剧名_合并分镜导入包.json"

Final completeness & schema audit:
  python qc_and_pack.py --out-dir "D:/out" --final-audit --start-ep 1 --end-ep 100 --out-merged "D:/out/剧名_合并分镜导入包.json"
"""

import argparse
import json
import pathlib
import re
import sys

QUALITY_SIG = "8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质"
IMPACT_SIGNATURES = {
    "轻碰撞": "黑白红高反差漫画冲击帧+0.05s Hitstop打击顿帧",
    "重碰撞": "高反差黑白猩红放射冲击帧+0.1s强打击顿帧",
    "大招爆发": "全屏黑白红硬派漫改冲击帧+高密放射状黑白速度线+0.15s极限Hitstop顿帧定格",
}
REQUIRED_SHOT_FIELDS = [
    "【复合运镜】：",
    "【极速动势与拆招】：",
    "【锚定特效与碰撞】：",
    "【环境反馈】：",
    "【音效】：",
    "【台词】：",
    "【信息音频】：",
]


def safe_filename(s: str) -> str:
    return re.sub(r'[\\/:*?"<>|\s]+', "_", s).strip("_")


def split_meta_items(val: str):
    if not val or val == "无":
        return []
    parts = re.split(r"[、，,→]+|->", val)
    return [p.strip() for p in parts if p.strip() and p.strip() != "无"]


def parse_standard_script(script_raw: str):
    lines = script_raw.strip().splitlines()
    ep_title = ""
    if lines:
        m0 = re.match(r"^第(\d+)集[：:]\s*(.+)$", lines[0].strip())
        if m0:
            ep_title = m0.group(2).strip()

    whitelist = set()
    char_assets = set()
    orig_spoken = []  # Ordered list of (kind, speaker, exact_text)
    in_info_block = False

    for raw_ln in lines:
        ln = raw_ln.strip()
        if not ln:
            continue
        m_meta = re.match(r"^\*{0,2}(场景|人物|角色|道具|生物|群众)\*{0,2}[：:]\s*(.+)$", ln)
        if m_meta:
            kind_cn = m_meta.group(1)
            for item in split_meta_items(m_meta.group(2).strip()):
                whitelist.add(item)
                if kind_cn in ("人物", "角色", "群众"):
                    char_assets.add(item)
            continue

        if ln.startswith("【信息音频："):
            in_info_block = True
            continue

        if in_info_block:
            if ln.startswith("【") and ln.endswith("】"):
                orig_spoken.append(("INFO", "系统信息音轨", ln[1:-1]))
            in_info_block = False
            continue

        if ln.startswith("△"):
            m_tri = re.match(r"^△([^：:（）()]+)(?:（([^）]*)）|\(([^)]*)\))?[：:]\s*(.+)$", ln)
            if m_tri:
                spk = m_tri.group(1).strip()
                txt = m_tri.group(4).strip()
                orig_spoken.append(("DLG", spk, txt))

    return ep_title, whitelist, char_assets, orig_spoken


def load_project_assets_whitelist(json_path: pathlib.Path):
    data = json.loads(json_path.read_text(encoding="utf-8-sig"))
    items = data.get("assets", data) if isinstance(data, dict) else data
    style_profile = data.get("styleProfile") if isinstance(data, dict) and isinstance(data.get("styleProfile"), dict) else None
    whitelist = set()
    char_assets = set()
    scene_assets = set()
    if isinstance(items, list):
        for item in items:
            if not isinstance(item, dict):
                continue
            name = str(item.get("name", "")).strip()
            kind = str(item.get("kind", "")).strip().lower()
            if not name:
                continue
            whitelist.add(name)
            if kind in ("character", "crowd", "人物", "角色", "群众"):
                char_assets.add(name)
            elif kind in ("scene", "场景"):
                scene_assets.add(name)
    return whitelist, char_assets, scene_assets, style_profile


def normalize_asset_pipe_spacing(text: str, known_names):
    """Ensure `@AssetName｜` has a single ASCII space before `｜` so drama-plus mention parser never collides."""
    names = sorted({n for n in known_names if n}, key=len, reverse=True)
    if not names:
        return text
    pat = re.compile(r"@(" + "|".join(re.escape(n) for n in names) + r")([｜|])")
    return pat.sub(r"@\1 \2", text)


def strip_quoted_dialogue(ln: str) -> str:
    if ln.startswith(("【台词】：", "【信息音频】：")):
        return re.sub(r"「.+」(?=｜|$)", "", ln)
    return ln


# ---------------------------------------------------------------------------
# Gate 13 (female-only): 女频心动特写门禁
# ---------------------------------------------------------------------------
ROMANCE_TOUCH_RE = re.compile(
    r"指尖[^，。；\n]{0,6}(?:擦过|碰到|触到|相触|相碰|轻触|划过)|"
    r"指腹[^，。；\n]{0,12}(?:落在|拭去|擦去|擦过|轻触|抚过)|"
    r"不经意[^，。；\n]{0,8}(?:擦过|触碰|碰到|相触|相碰)|"
    r"手背相碰|手指相触|掌心相贴|掌心[^，。；\n]{0,8}擦过|"
    r"(?:擦去|拭去)[^，。；\n]{0,12}唇角|"
    r"扶住[^，。；\n]{0,10}(?:腰|肩)|揽住[^，。；\n]{0,8}腰|"
    r"(?:跌进|撞进|扑进|跌入)[^，。；\n]{0,10}怀|"
    r"额头相抵|鼻尖几乎相触|呼吸交缠|四目相对"
)
ROMANCE_CLOSEUP_CAM_RE = re.compile(r"特写|大特写|微距|面部近景")
ROMANCE_REACTION_RE = re.compile(
    r"薄红|红晕|粉晕|绯色|耳尖|耳廓|耳根|睫毛|长睫|眼睫|目光怔|视线[^，。；\n]{0,6}(?:错开|移开|垂落|躲闪)|"
    r"瞳孔微微|喉结|呼吸[^，。；\n]{0,4}(?:一滞|骤停|微促)|咬住下唇|轻咬下唇|唇角[^，。；\n]{0,8}(?:上扬|抿)"
)
ROMANCE_FORBIDDEN_RE = re.compile(
    r"满脸通红|面红耳赤|脸红得|涨红|红透|血红|通红|眼里有光|眼含星光|眸中星光|眸光潋滟|眼波流光"
)


def check_romance_closeups(shot_blocks, snum):
    """Return Gate 13 errors for one segment's shot blocks."""
    errs = []
    parsed = []
    for sb in shot_blocks:
        ms = re.match(r"^\[镜头(\d+)\]", sb)
        if not ms:
            continue
        sn = int(ms.group(1))
        hdr = sb.splitlines()[0] if sb else ""
        m_cam = re.search(r"^【复合运镜】：([^\n]+)", sb, re.M)
        m_act = re.search(r"^【极速动势与拆招】：([^\n]+)", sb, re.M)
        cam = f"{hdr} {m_cam.group(1) if m_cam else ''}"
        act = m_act.group(1) if m_act else ""
        parsed.append((sn, cam, act))
        bad = ROMANCE_FORBIDDEN_RE.search(act)
        if bad:
            errs.append(
                f"[Gate13-RomanceOverdose] Seg {snum} Shot {sn}: '{bad.group(0)}' renders as heavy red/glowing eyes; "
                f"use subtle wording like '两颊浮起极淡自然薄红 / 耳尖悄然泛起淡淡薄红 / 目光怔住半拍'."
            )

    for idx, (sn, _cam, act) in enumerate(parsed):
        m_touch = ROMANCE_TOUCH_RE.search(act)
        if not m_touch:
            continue
        has_reaction = any(
            ROMANCE_CLOSEUP_CAM_RE.search(c2) and ROMANCE_REACTION_RE.search(a2)
            for (_s2, c2, a2) in parsed[idx:idx + 4]
        )
        if not has_reaction:
            errs.append(
                f"[Gate13-RomanceCloseup] Seg {snum} Shot {sn}: romantic touch '{m_touch.group(0)}' must be followed (same or next 3 shots) "
                f"by a single-subject close-up reaction (脸颊薄红/耳尖薄红/睫毛轻颤/目光怔住/喉结滚动) in 【极速动势与拆招】."
            )
    return errs


# ---------------------------------------------------------------------------
# Gate 14 (female-only): 机位相对坐标与纵深调度门禁
# ---------------------------------------------------------------------------
SCREEN_BRACKET_RE = re.compile(r"【画面[^】\n]{1,6}】")
SCREEN_PLAIN_RE = re.compile(r"画面(?:左侧|右侧|左边|右边|中左|中右)")
CAM_FACING_RE = re.compile(r"朝向|面朝|正对|背对|对准")


def check_camera_relative(shot_blocks, snum):
    """Return (errors, warnings) for Gate 14 on one segment's shot blocks."""
    errs, warns = [], []
    for sb in shot_blocks:
        ms = re.match(r"^\[镜头(\d+)\]", sb)
        if not ms:
            continue
        sn = int(ms.group(1))
        for m in SCREEN_BRACKET_RE.finditer(sb):
            errs.append(
                f"[Gate14-ScreenCoord] Seg {snum} Shot {sn}: bracket screen coordinate '{m.group(0)}' causes flat PPT staging; "
                f"describe positions relative to the camera and scene landmarks instead."
            )
        m_cam = re.search(r"^【复合运镜】：([^\n]+)", sb, re.M)
        cam = m_cam.group(1) if m_cam else ""
        if cam and not ("机位" in cam and CAM_FACING_RE.search(cam)):
            errs.append(
                f"[Gate14-CameraAnchor] Seg {snum} Shot {sn}: 【复合运镜】 must open with a camera anchor "
                f"('机位位于<地标/某人身后>，离地约X米，朝向<地标>')."
            )
        plain = SCREEN_PLAIN_RE.findall(sb)
        if plain:
            warns.append(
                f"[Gate14-ScreenWord] Seg {snum} Shot {sn}: uses '{plain[0]}' ({len(plain)}x); prefer camera-relative wording."
            )
    # Filler tail shot: last shot silent, >=1.8s and title signals a static/no-function beat
    if shot_blocks:
        last = shot_blocks[-1]
        ml = re.match(r"^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^｜\n]+)", last)
        silent = "【台词】：无。" in last and "【信息音频】：无。" in last
        if ml and silent and float(ml.group(4)) >= 1.8 and re.search(r"僵立|对望|定格|空镜|环顾|伫立|静立|凝望", ml.group(5)):
            warns.append(
                f"[Gate14-FillerShot] Seg {snum} Shot {ml.group(1)}: silent tail shot '{ml.group(5).strip()}' ({ml.group(4)}s) looks like filler; "
                f"merge the ending hold into the last meaningful shot."
            )
    return errs, warns


SLOW_WORD_RE = re.compile(r"缓缓|缓慢|慢慢|一点点|一点一点|渐渐|徐徐|悠悠|良久|久久")
SLOWMO_OK_RE = re.compile(r"0\.[3-7]x|慢镜|升格|心动|心跳")


def check_pacing(shot_blocks, snum):
    """Gate 15 (female-only, warnings): fast-pacing guard. Users were speeding renders up 1.2x in editing."""
    warns = []
    slow_hits = 0
    for sb in shot_blocks:
        ml = re.match(r"^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^｜\n]+)", sb)
        if not ml:
            continue
        sn, du, title = int(ml.group(1)), float(ml.group(4)), ml.group(5)
        body = strip_quoted_dialogue("\n".join(
            ln for ln in sb.splitlines() if ln.startswith(("【复合运镜】", "【极速动势与拆招】"))
        ))
        slow_ok = bool(SLOWMO_OK_RE.search(sb))
        if not slow_ok:
            slow_hits += len(SLOW_WORD_RE.findall(body))
        if du > 3.5 and not slow_ok:
            warns.append(
                f"[Gate15-LongShot] Seg {snum} Shot {sn}: '{title.strip()}' lasts {du}s (>3.5s); split it or tighten to 1.8–3.2s."
            )
    # Narration-continuous mode: OS/dialogue lines act as voice-over, avoid long silent gaps between lines
    spans = []
    for sb in shot_blocks:
        for m in re.finditer(r"^【(?:台词|信息音频)】：([\d.]+)[–-]([\d.]+)s", sb, re.M):
            spans.append((float(m.group(1)), float(m.group(2))))
    spans.sort()
    for (a1, a2), (b1, _b2) in zip(spans, spans[1:]):
        if b1 - a2 > 1.0:
            warns.append(
                f"[Gate15-NarrationGap] Seg {snum}: {b1 - a2:.1f}s silence between voice lines ({a2}s→{b1}s); "
                f"keep OS/dialogue flowing like voice-over (gap ≤ 0.4s), cut the silent beat or lay voice over it."
            )
    if slow_hits >= 3:
        warns.append(
            f"[Gate15-SlowWords] Seg {snum}: {slow_hits} slow-motion words (缓缓/慢慢/一点点/渐渐...) outside slow-mo shots; "
            f"Seedance stretches these actions — rewrite as brisk verbs (利落/一把/快步/猛地)."
        )
    return warns


def normalize_quality_text(s: str) -> str:
    return re.sub(r"\*\*|\s+", "", s or "")


def derive_quality_signature(style_profile):
    """Pick a stable header signature from the project style profile."""
    if not isinstance(style_profile, dict):
        return None
    if style_profile.get("qualitySignature"):
        return str(style_profile["qualitySignature"]).strip()
    header = normalize_quality_text(str(style_profile.get("qualityHeader", "")))
    if not header:
        return None
    first = re.split(r"[，,]", header, maxsplit=1)[0]
    return first if len(first) >= 8 else header[:30]


def qc_and_build_episode(args):
    out_dir = pathlib.Path(args.out_dir)
    ep_src_dir = out_dir / "_episodes_src"
    ep_num = args.ep
    drama_name = args.drama_name or "短剧"

    script_path = pathlib.Path(args.script) if args.script else (ep_src_dir / f"ep{ep_num:03d}.txt")
    if not script_path.exists():
        sys.exit(f"[FATAL] Script file not found: {script_path}")

    script_raw = script_path.read_text(encoding="utf-8-sig")
    parsed_title, script_whitelist, char_assets, orig_spoken = parse_standard_script(script_raw)
    ep_title = args.title or parsed_title or f"第{ep_num}集"
    full_title = f"第{ep_num}集·{ep_title}" if not ep_title.startswith(f"第{ep_num}集") else ep_title

    using_project_assets = False
    scene_assets = set()
    style_profile = None
    if args.project_assets:
        pa_path = pathlib.Path(args.project_assets)
        if not pa_path.exists():
            sys.exit(f"[FATAL] --project-assets file not found: {pa_path}")
        proj_wl, proj_chars, proj_scenes, style_profile = load_project_assets_whitelist(pa_path)
        if proj_wl:
            using_project_assets = True
            whitelist = set(proj_wl)
            char_assets = set(proj_chars)
            scene_assets = set(proj_scenes)
        else:
            whitelist = set(script_whitelist)
    else:
        whitelist = set(script_whitelist)

    active_quality_sig = derive_quality_signature(style_profile) or QUALITY_SIG
    active_style_name = (
        str(style_profile.get("name", "3D 漫剧")).strip()
        if isinstance(style_profile, dict)
        else "3D 漫剧"
    )
    allow_comic_impact = (
        bool(style_profile.get("allowComicImpactFrames", True))
        if isinstance(style_profile, dict)
        else True
    )
    forbidden_style_terms = (
        [str(t).strip() for t in style_profile.get("forbiddenTerms", []) if str(t).strip()]
        if isinstance(style_profile, dict) and isinstance(style_profile.get("forbiddenTerms"), list)
        else []
    )

    for ea in args.extra_assets:
        whitelist.add(ea.strip().lstrip("@"))

    draft_path = pathlib.Path(args.draft)
    if not draft_path.exists():
        sys.exit(f"[FATAL] Draft file not found: {draft_path}")

    body = draft_path.read_text(encoding="utf-8-sig").strip()
    if "←承上：" in body:
        body = body[body.index("←承上："):].strip()
    else:
        sys.exit("[FATAL] Draft contains no segment starting with '←承上：'.")

    axis_notes = ""
    if args.axis:
        ap_path = pathlib.Path(args.axis)
        if ap_path.exists():
            axis_notes = ap_path.read_text(encoding="utf-8-sig").strip()

    raw_segs = [s.strip() for s in re.split(r"(?=←承上：)", body) if s.strip()]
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
            errors.append(f"[Gate1-Markdown] Found {len(hits)} '{label}' violation(s) in draft.")
        if axis_notes and re.findall(pat, axis_notes, re.M):
            errors.append(f"[Gate1-Markdown] Found '{label}' in axis-notes file.")

    # --- GATE 2: Anti-Hallucination, Anti-Blood-Tear / Glow-Eye & Forbidden Vocabulary ---
    EYE_TEAR_GLOW_RE = re.compile(
        r"眼底血丝|眼中血丝|红血丝|眼眶泛红|眼眶发红|面部汗珠|晶莹汗珠|眼角生理泪光|眼角泪光|热泪盈眶|"
        r"双目放光|瞳孔骤燃|眼中精光|眼睛一亮|眼底寒芒|瞳孔亮起|瞳孔反光"
    )
    for i, ln in enumerate(body.splitlines(), 1):
        chk = strip_quoted_dialogue(ln)
        if re.search(r"化作|化为|变成", chk):
            errors.append(f"[Gate2-EntityTransform] Line {i} has forbidden '化作/化为/变成': {ln[:90]}")
        if re.search(r"男声|女声|音色", chk):
            errors.append(f"[Gate2-VoiceTag] Line {i} has forbidden voice label: {ln[:90]}")
        if re.search(r"水墨飞白|泼墨|宣纸质感|雾山五行", chk):
            errors.append(f"[Gate2-InkStyle] Line {i} has forbidden ink-style term: {ln[:90]}")
        if re.search(r"向前冲|向后退|面朝前方|面朝后方|向左躲|向右躲", chk):
            errors.append(f"[Gate2-RelativeDir] Line {i} has forbidden relative direction word: {ln[:90]}")
        if re.search(r"(?<![自非])主角|对手", chk):
            errors.append(f"[Gate2-PronounAlias] Line {i} uses forbidden alias '主角/对手': {ln[:90]}")
        m_eye = EYE_TEAR_GLOW_RE.search(chk)
        if m_eye:
            errors.append(
                f"[Gate2-EyeTearGlow] Line {i} has Seedance blood-tear/glow-eye trigger '{m_eye.group(0)}': {ln[:90]}"
            )
        if forbidden_style_terms:
            # Strip negative prohibition clauses like '零3D建模/不使用漫画冲击帧/禁用...' before checking drift
            pos_chk = re.sub(r"(?:不使用|严禁出现|禁用|禁止|绝不|无|零)[^，。；；\n]{0,18}", "", chk)
            for term in forbidden_style_terms:
                if term in pos_chk:
                    errors.append(
                        f"[Gate2-StyleViolation] Line {i} violates locked style '{active_style_name}' with forbidden term '{term}': {ln[:90]}"
                    )
                    break

    # --- GATE 3 & 12: @Asset Whitelist Check (Project Real Assets if provided, else Script Whitelist) ---
    found_assets = []
    for a in re.findall(r"@([^\s，。、；：！？（）()【】「」｜·\n]+)", body):
        if a not in found_assets:
            found_assets.append(a)
    unknown = [a for a in found_assets if a not in whitelist]
    if unknown:
        src_label = "project asset library (--project-assets)" if using_project_assets else f"ep{ep_num:03d} script whitelist"
        errors.append(
            f"[Gate3-UnknownAsset] Found @assets not in {src_label}: {unknown} | Allowed: {sorted(whitelist)}"
        )

    # --- GATE 4, 5, 6, 8: Segments, Timestamps, Fields, Speed, Density, Impact-Frame Integrity ---
    total_dur = 0.0
    total_silent = 0.0
    total_shots = 0
    extracted_spoken = []
    pack_segments = []
    toc_entries = []

    for expected_num, raw in enumerate(raw_segs, 1):
        m_hdr = re.search(rf"^第{ep_num}集-第(\d+)段｜([\d.]+)秒｜([^｜\n]+)｜([^\n]+)$", raw, re.M)
        if not m_hdr:
            errors.append(
                f"[Gate4-Header] Segment #{expected_num} missing valid '第{ep_num}集-第Y段｜XX.X秒｜场景 · 角色｜核心卖点' line."
            )
            continue

        snum = int(m_hdr.group(1))
        sdur = float(m_hdr.group(2))
        short_title = m_hdr.group(4).strip()
        toc_entries.append(m_hdr.group(0).strip())

        if snum != expected_num:
            errors.append(f"[Gate4-Order] Expected segment {expected_num}, got {snum}.")
        if sdur < 10.0 or sdur > 30.0:
            errors.append(f"[Gate4-DurationLimit] Seg {snum} duration {sdur}s outside [10.0, 30.0]s.")
        if normalize_quality_text(active_quality_sig) not in normalize_quality_text(raw):
            errors.append(
                f"[Gate4-QualityLine] Seg {snum} missing mandatory '{active_style_name}' quality header signature '{active_quality_sig}'."
            )

        for req_hdr in ("场景：", "人物：", "道具：", "特效基准："):
            if not re.search(rf"^{re.escape(req_hdr)}", raw, re.M):
                errors.append(f"[Gate4-SegMeta] Seg {snum} missing header field '{req_hdr}'.")

        shots = re.findall(r"^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s｜([^\n]+)$", raw, re.M)
        if not shots:
            errors.append(f"[Gate4-Shots] Seg {snum} has no valid '[镜头X] a–bs｜cs｜标题｜运镜' headers.")
            continue

        if sdur >= 18.0 and len(shots) < 5:
            errors.append(f"[Gate6-Density] Seg {snum} ({sdur:.1f}s) has only {len(shots)} shots (<5 anti-laziness minimum).")

        prev_end = 0.0
        shot_sum = 0.0
        for sh_idx, sh in enumerate(shots, 1):
            n, st, en, du = int(sh[0]), float(sh[1]), float(sh[2]), float(sh[3])
            if n != sh_idx:
                errors.append(f"[Gate4-ShotNum] Seg {snum}: expected [镜头{sh_idx}], got [镜头{n}].")
            if abs(st - prev_end) > 0.011:
                errors.append(f"[Gate4-TimeGap] Seg {snum} Shot {n}: starts at {st}s, previous ended at {prev_end}s.")
            if abs((en - st) - du) > 0.011:
                errors.append(f"[Gate4-ShotDur] Seg {snum} Shot {n}: {en}-{st}={en-st:.1f}s != declared {du}s.")
            if du > 6.5:
                warnings.append(f"[Gate6-LongShot] Seg {snum} Shot {n} is {du:.1f}s (>6.5s); verify narrative justification.")
            prev_end = en
            shot_sum += du
        total_shots += len(shots)

        if abs(shot_sum - sdur) > 0.011:
            errors.append(f"[Gate4-SumMismatch] Seg {snum}: shots sum {shot_sum:.1f}s != declared {sdur:.1f}s.")
        m_footer = re.search(r"^时间合计：([^\n]+)=\s*([\d.]+)秒整$", raw, re.M)
        if not m_footer or abs(float(m_footer.group(2)) - sdur) > 0.011:
            errors.append(f"[Gate4-FooterSum] Seg {snum}: missing or mismatched '时间合计：... = {sdur:.1f}秒整'.")
        else:
            nums = [float(x) for x in re.findall(r"[\d.]+", m_footer.group(1))]
            if abs(sum(nums) - sdur) > 0.011:
                errors.append(f"[Gate4-FooterMath] Seg {snum}: footer expression sums to {sum(nums):.1f}s != {sdur:.1f}s.")

        total_dur += sdur

        shot_blocks = re.split(r"(?=^\[镜头\d+\])", raw, flags=re.M)[1:]
        seg_last_spoken_end = None
        seg_shots_body = "\n".join(shot_blocks)
        VFX_FACE_LEAK_RE = re.compile(
            r"眼底|眼眶|血丝|红血丝|泪光|泪痕|泪水|汗珠|黑眼圈|疲惫神态|神态|表情|面色|脸色|苍白|发红|泛红|青筋|眼神光|瞳孔反光|眼角"
        )
        SILENT_MOUTH_RE = re.compile(r"沉声开口|张口喊|高声宣读|开口说道|低声说道|开口道|脱口而出|张嘴喊")
        MOUTH_CLOSED_RE = re.compile(r"双唇紧闭|闭唇|紧闭双唇|不开口")
        OS_OPEN_MOUTH_RE = re.compile(r"张了张嘴|嘴唇微颤|微张双唇|张口")
        SFX_FAKE_RE = re.compile(r"补刀声|吐槽声|挑衅声|打脸声|震撼声")
        SINGLE_LOOK_AT_RE = re.compile(
            r"(?:看向|望向|锁向|瞪向|扫向|盯向|转向|瞄向|瞥向|凝视|注视|朝向)[^，。；\n]{0,36}@([^\s，。、；：！？（）()【】「」｜·\n]+)"
        )

        # Gate 13 (female-only): romance touch must be followed by an emotional reaction close-up
        for rerr in check_romance_closeups(shot_blocks, snum):
            errors.append(rerr)

        # Gate 14 (female-only): camera-relative staging instead of flat screen coordinates
        g14_errs, g14_warns = check_camera_relative(shot_blocks, snum)
        errors.extend(g14_errs)
        warnings.extend(g14_warns)

        # Gate 15 (female-only, warnings): fast pacing guard
        warnings.extend(check_pacing(shot_blocks, snum))

        # Gate 11-GhostHeaderAsset: every header 人物/道具 @asset must appear in at least one [镜头]
        header_part = raw.split("[镜头1]", 1)[0]
        header_char_prop_lines = [
            ln for ln in header_part.splitlines()
            if ln.startswith(("人物：", "道具："))
        ]
        header_declared = []
        for hln in header_char_prop_lines:
            for a in re.findall(r"@([^\s，。、；：！？（）()【】「」｜·\n]+)", hln):
                if a not in header_declared and a not in scene_assets:
                    header_declared.append(a)
        shots_assets_set = set(re.findall(r"@([^\s，。、；：！？（）()【】「」｜·\n]+)", seg_shots_body))
        for ha in header_declared:
            if ha not in shots_assets_set:
                errors.append(
                    f"[Gate11-GhostHeaderAsset] Seg {snum}: header declares '@{ha}' with 0 appearances in [镜头1..N] (remove unused ghost asset)."
                )

        for sb in shot_blocks:
            ms = re.match(r"^\[镜头(\d+)\]\s*([\d.]+)[–-]([\d.]+)s｜([\d.]+)s", sb)
            if not ms:
                continue
            sn, sh_st, sh_en, sh_du = int(ms.group(1)), float(ms.group(2)), float(ms.group(3)), float(ms.group(4))

            for rf in REQUIRED_SHOT_FIELDS:
                if rf not in sb:
                    errors.append(f"[Gate4-ShotField] Seg {snum} Shot {sn} missing required field '{rf}'.")

            m_cam = re.search(r"^【复合运镜】：([^\n]+)", sb, re.M)
            cam_txt = m_cam.group(1).strip() if m_cam else ""
            m_act = re.search(r"^【极速动势与拆招】：([^\n]+)", sb, re.M)
            act_txt = m_act.group(1).strip() if m_act else ""
            if m_act and len(act_txt) < 28:
                errors.append(
                    f"[Gate6-ThinAction] Seg {snum} Shot {sn} action description too short ({len(act_txt)} chars < 28)."
                )

            # Gate 8 & Gate 11-VfxFaceLeak: Impact-frame verbatim signature + VFX field purity
            m_vfx = re.search(r"^【锚定特效与碰撞】：([^\n]+)", sb, re.M)
            if m_vfx:
                vfx_txt = m_vfx.group(1)
                if not allow_comic_impact:
                    if re.search(r"冲击帧\+|触发轻碰撞|触发重碰撞|触发大招", vfx_txt):
                        errors.append(
                            f"[Gate8-LiveActionNoComicImpact] Seg {snum} Shot {sn}: locked style '{active_style_name}' forbids comic impact frames; use real-camera shake/slow-mo/physical debris."
                        )
                else:
                    if "触发轻碰撞" in vfx_txt and IMPACT_SIGNATURES["轻碰撞"] not in vfx_txt:
                        errors.append(f"[Gate8-ImpactFmt] Seg {snum} Shot {sn}: 轻碰撞 triggered without full mandatory parameters.")
                    if "触发重碰撞" in vfx_txt and IMPACT_SIGNATURES["重碰撞"] not in vfx_txt:
                        errors.append(f"[Gate8-ImpactFmt] Seg {snum} Shot {sn}: 重碰撞 triggered without full mandatory parameters.")
                    if "触发大招" in vfx_txt and IMPACT_SIGNATURES["大招爆发"] not in vfx_txt:
                        errors.append(f"[Gate8-ImpactFmt] Seg {snum} Shot {sn}: 大招爆发 triggered without full mandatory parameters.")
                m_vfx_leak = VFX_FACE_LEAK_RE.search(vfx_txt)
                if m_vfx_leak:
                    errors.append(
                        f"[Gate11-VfxFaceLeak] Seg {snum} Shot {sn}: 【锚定特效与碰撞】 must only describe pure lighting/particles/combat impact, forbidden face/eye/expression term '{m_vfx_leak.group(0)}'."
                    )

            # Gate 11-SfxDirty: SFX line must be pure physical audio (no @asset, quotes, or literary buzzwords)
            m_sfx = re.search(r"^【音效】：([^\n]+)", sb, re.M)
            if m_sfx:
                sfx_txt = m_sfx.group(1)
                if re.search(r"@[^\s，。、；：！？（）()【】「」｜·\n]+", sfx_txt):
                    errors.append(f"[Gate11-SfxDirty] Seg {snum} Shot {sn}: 【音效】 must not contain @asset tag: {sfx_txt[:80]}")
                if re.search(r'[「」“”"]', sfx_txt):
                    errors.append(f"[Gate11-SfxDirty] Seg {snum} Shot {sn}: 【音效】 must not contain quotes: {sfx_txt[:80]}")
                m_fake = SFX_FAKE_RE.search(sfx_txt)
                if m_fake:
                    errors.append(f"[Gate11-SfxDirty] Seg {snum} Shot {sn}: 【音效】 has non-physical term '{m_fake.group(0)}'.")

            # Gate 11-SingleShotOffscreenLook: forbid "A looks at offscreen @B" in single-subject close/medium-close shots
            shot_hdr_line = sb.splitlines()[0] if sb else ""
            cam_scope = f"{shot_hdr_line} {cam_txt}"
            is_single_close = bool(re.search(r"单人|面部近景|特写|中近景|近景", cam_scope)) and not bool(
                re.search(r"过肩|前景|双人|三人|多人|同框|全景|中景|对峙|群像|双主", cam_scope)
            )
            if is_single_close and act_txt:
                cam_chars = [a for a in re.findall(r"@([^\s，。、；：！？（）()【】「」｜·\n]+)", cam_txt) if a in char_assets]
                act_chars = [a for a in re.findall(r"@([^\s，。、；：！？（）()【】「」｜·\n]+)", act_txt) if a in char_assets]
                primary_char = cam_chars[0] if cam_chars else (act_chars[0] if act_chars else None)
                for m_look in SINGLE_LOOK_AT_RE.finditer(act_txt):
                    target_a = m_look.group(1)
                    if target_a in char_assets and target_a != primary_char:
                        errors.append(
                            f"[Gate11-SingleShotOffscreenLook] Seg {snum} Shot {sn}: single-subject shot must not reference off-screen '@{target_a}' via gaze/look; use camera-relative wording like '目光越过镜头左侧落向铁门方向'."
                        )

            has_dlg = False
            has_live_dlg = False
            has_os_dlg = False
            has_info = False
            shot_spoken = []
            for ln in sb.splitlines():
                if ln.startswith("【台词】："):
                    if ln.strip() == "【台词】：无。":
                        continue
                    has_dlg = True
                    mt = re.search(r"^【台词】：([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「(.+)」(?=｜|$)", ln)
                    if not mt:
                        errors.append(f"[Gate5-DialogueFmt] Seg {snum} Shot {sn}: malformed 【台词】 line: {ln}")
                        continue
                    t1, t2, spk, dtxt = float(mt.group(1)), float(mt.group(2)), mt.group(3), mt.group(4)
                    if re.search(r"内心独白|OS|画外音|旁白", spk):
                        has_os_dlg = True
                    else:
                        has_live_dlg = True
                    if seg_last_spoken_end is None or t2 > seg_last_spoken_end:
                        seg_last_spoken_end = t2
                    shot_spoken.append((t1, t2, snum, sn, "DLG", spk, dtxt))
                    if t1 < sh_st - 0.05 or t2 > sh_en + 0.05 or t2 <= t1:
                        errors.append(f"[Gate5-AudioBounds] Seg {snum} Shot {sn}: dialogue {t1}-{t2}s outside shot {sh_st}-{sh_en}s.")
                    han_count = len(re.findall(r"[\u4e00-\u9fff0-9A-Za-z]", dtxt))
                    spd = han_count / (t2 - t1) if t2 > t1 else 99.0
                    if spd > args.max_speed:
                        errors.append(
                            f"[Gate5-Speed] Seg {snum} Shot {sn}: {han_count} chars / {t2-t1:.1f}s = {spd:.2f} c/s (>{args.max_speed}) | 「{dtxt}」"
                        )
                    elif han_count >= 6 and spd < 3.8:
                        warnings.append(
                            f"[Gate15-SlowSpeech] Seg {snum} Shot {sn}: {spd:.2f} c/s (<3.8) drags; target 4.0–6.0 c/s | 「{dtxt}」"
                        )
                    if re.search(r"语速偏快|语速极快|语速很快|飞快说出", ln):
                        warnings.append(
                            f"[Gate15-RushCue] Seg {snum} Shot {sn}: avoid '语速偏快/语速极快' in voice cue (causes Seedance to over-accelerate past 6 c/s); control pacing via timestamps only."
                        )
                elif ln.startswith("【信息音频】："):
                    if ln.strip() == "【信息音频】：无。":
                        continue
                    has_info = True
                    mt = re.search(r"^【信息音频】：([\d.]+)[–-]([\d.]+)s｜([^｜]+)｜「(.+)」(?=｜|$)", ln)
                    if not mt:
                        errors.append(f"[Gate5-InfoFmt] Seg {snum} Shot {sn}: malformed 【信息音频】 line: {ln}")
                        continue
                    t1, t2, spk, dtxt = float(mt.group(1)), float(mt.group(2)), mt.group(3), mt.group(4)
                    if seg_last_spoken_end is None or t2 > seg_last_spoken_end:
                        seg_last_spoken_end = t2
                    shot_spoken.append((t1, t2, snum, sn, "INFO", spk, dtxt))
                    if t1 < sh_st - 0.05 or t2 > sh_en + 0.05 or t2 <= t1:
                        errors.append(f"[Gate5-AudioBounds] Seg {snum} Shot {sn}: info audio {t1}-{t2}s outside shot {sh_st}-{sh_en}s.")
                    han_count = len(re.findall(r"[\u4e00-\u9fff0-9A-Za-z]", dtxt))
                    spd = han_count / (t2 - t1) if t2 > t1 else 99.0
                    if spd > args.max_speed:
                        errors.append(
                            f"[Gate5-Speed] Seg {snum} Shot {sn}: {han_count} chars / {t2-t1:.1f}s = {spd:.2f} c/s (>{args.max_speed}) | 「{dtxt}」"
                        )

            # Gate 10: Audio-visual mouth-closed consistency
            if not has_dlg and not has_info:
                m_sm = SILENT_MOUTH_RE.search(act_txt)
                if m_sm:
                    errors.append(
                        f"[Gate10-SilentMouth] Seg {snum} Shot {sn}: silent shot action contains speaking verb '{m_sm.group(0)}'."
                    )
            elif not has_live_dlg and (has_os_dlg or has_info):
                shot_has_char = any(
                    a in char_assets for a in re.findall(r"@([^\s，。、；：！？（）()【】「」｜·\n]+)", f"{cam_txt} {act_txt}")
                )
                if shot_has_char:
                    if not MOUTH_CLOSED_RE.search(act_txt):
                        errors.append(
                            f"[Gate10-OSMouthClosed] Seg {snum} Shot {sn}: OS/off-screen/info-audio shot with visible character must explicitly state '双唇紧闭不开口说话' in 【极速动势与拆招】."
                        )
                    m_om = OS_OPEN_MOUTH_RE.search(act_txt)
                    if m_om:
                        errors.append(
                            f"[Gate10-OSMouthClosed] Seg {snum} Shot {sn}: OS/info-audio shot must not contain open-mouth phrase '{m_om.group(0)}'."
                        )

            # Chronological sort ensures 【信息音频】 playing before 【台词】 in the same shot keeps exact original order
            shot_spoken.sort(key=lambda x: (x[0], x[1]))
            for item in shot_spoken:
                extracted_spoken.append((item[2], item[3], item[4], item[5], item[6]))

            if not has_dlg and not has_info:
                total_silent += sh_du

        # Gate 9: Segment ending hold >= 0.5s after last spoken/info audio
        if seg_last_spoken_end is not None and (sdur - seg_last_spoken_end) < 0.49:
            errors.append(
                f"[Gate9-EndingHold] Seg {snum}: segment ends at {sdur:.1f}s while last audio ends at {seg_last_spoken_end:.1f}s "
                f"(hold={sdur - seg_last_spoken_end:.2f}s < 0.50s; extend last shot or trim last audio end by >=0.5s)."
            )

        m_up = re.search(r"^←承上：([^\n]+)", raw, re.M)
        m_dn = re.search(r"^→承下：([^\n]+)", raw, re.M)
        if not m_up or not m_dn:
            errors.append(f"[Gate4-Hooks] Seg {snum} missing '←承上：' or '→承下：'.")
        summary = f"承上：{m_up.group(1).strip() if m_up else ''} 承下：{m_dn.group(1).strip() if m_dn else ''}".strip()
        if len(summary) > 980:
            summary = summary[:980]

        clean_prompt_lines = [
            ln for ln in raw.splitlines()
            if not (ln.startswith("←承上：") or ln.startswith("时间合计：") or ln.startswith("→承下："))
        ]
        clean_prompt = normalize_asset_pipe_spacing("\n".join(clean_prompt_lines).strip(), whitelist)
        if len(clean_prompt) > 20000:
            errors.append(f"[Gate4-PromptLen] Seg {snum} prompt length {len(clean_prompt)} exceeds 20000.")

        seg_assets = []
        for a in re.findall(r"@([^\s，。、；：！？（）()【】「」｜·\n]+)", clean_prompt):
            if a not in seg_assets:
                seg_assets.append(a)
        if len(seg_assets) > 30:
            errors.append(
                f"[Gate12-ImageQuota] Seg {snum} references {len(seg_assets)} unique @assets (>30 Seedance 2.5 max)."
            )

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
    if silent_pct > 15.0:
        warnings.append(f"[Gate6-SilentRatio] Silent ratio {silent_pct:.1f}% ({total_silent:.1f}s / {total_dur:.1f}s) > 15%.")

    # --- GATE 7: 100% Character-for-Character Original Dialogue + Info-Audio Fidelity ---
    if orig_spoken:
        orig_joined = "".join(x[2] for x in orig_spoken)
        ext_joined = "".join(x[4] for x in extracted_spoken)
        if orig_joined != ext_joined:
            min_len = min(len(orig_joined), len(ext_joined))
            diff_pos = min_len
            for idx in range(min_len):
                if orig_joined[idx] != ext_joined[idx]:
                    diff_pos = idx
                    break
            s_ctx = orig_joined[max(0, diff_pos - 20):diff_pos + 30]
            e_ctx = ext_joined[max(0, diff_pos - 20):diff_pos + 30]
            errors.append(
                f"[Gate7-DialogueFidelity] Mismatch at char #{diff_pos} (orig_len={len(orig_joined)}, ext_len={len(ext_joined)})!\n"
                f"  Original : ...{s_ctx}...\n"
                f"  Extracted: ...{e_ctx}..."
            )

    if errors:
        print(f"=== QC FAILED FOR EP {ep_num:03d} WITH {len(errors)} ERROR(S) ===", file=sys.stderr)
        for e in errors:
            print(" -", e, file=sys.stderr)
        sys.exit(1)

    safe_t = safe_filename(ep_title)[:36]
    base_name = f"ep{ep_num:03d}_第{ep_num}集_{safe_t}"
    out_txt_path = pathlib.Path(args.out_txt) if args.out_txt else (out_dir / f"{base_name}_分镜.txt")
    out_json_path = pathlib.Path(args.out_json) if args.out_json else (out_dir / f"{base_name}_分镜导入包.json")

    header_lines = [
        f"《{drama_name}》第{ep_num}集 全集分镜脚本（疯子导演手艺 × 小李短剧标准纯文本版）",
        f"本集标题：{full_title}",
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
    out_txt_path.parent.mkdir(parents=True, exist_ok=True)
    out_txt_path.write_text("\n".join(header_lines) + normalize_asset_pipe_spacing(body, whitelist) + "\n", encoding="utf-8")

    pack_obj = {
        "schema": "drama-pack-v1",
        "assets": [],
        "episodes": [
            {
                "number": ep_num,
                "title": full_title,
                "script": script_raw.strip(),
                "assetNames": found_assets,
                "segments": pack_segments,
            }
        ],
    }
    out_json_path.parent.mkdir(parents=True, exist_ok=True)
    out_json_path.write_text(json.dumps(pack_obj, ensure_ascii=False, indent=2), encoding="utf-8")

    print("=== ALL 14 QC GATES PASSED (100% ZERO-DEFECT) ===")
    print(f"Episode        : #{ep_num:03d} ({full_title})")
    print(f"Segments/Shots : {len(pack_segments)} segments | {total_shots} shots | {total_dur:.1f}s total")
    print(f"Silent Ratio   : {total_silent:.1f}s / {total_dur:.1f}s ({silent_pct:.1f}%)")
    print(f"Bound @Assets  : {len(found_assets)} -> {found_assets}")
    print(f"Dialogue Match : 100% exact ({len(orig_spoken)} original items -> {len(extracted_spoken)} shot audio lines)")
    if warnings:
        for w in warnings:
            print("WARN:", w)
    print(f"Plain-Text Out : {out_txt_path}")
    print(f"Drama-Pack Out : {out_json_path}")


def merge_all_packs(out_dir: pathlib.Path, out_path: pathlib.Path, start_ep: int, end_ep: int):
    episodes = []
    for fp in sorted(out_dir.glob("ep*_分镜导入包.json")):
        m = re.match(r"ep(\d+)_", fp.name)
        if not m:
            continue
        ep_n = int(m.group(1))
        if ep_n < start_ep or ep_n > end_ep:
            continue
        data = json.loads(fp.read_text(encoding="utf-8"))
        episodes.extend(data.get("episodes", []))
    episodes.sort(key=lambda x: x["number"])
    merged = {
        "schema": "drama-pack-v1",
        "assets": [],
        "episodes": episodes,
    }
    out_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.write_text(json.dumps(merged, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"Merged {len(episodes)} episodes (ep {start_ep}-{end_ep}) -> {out_path}")


def final_audit(out_dir: pathlib.Path, start_ep: int, end_ep: int, merged_path: pathlib.Path = None):
    missing_txt, missing_json, dup_json, schema_errors = [], [], [], []
    total_segs = total_shots = combat_segs = 0
    total_dur = 0.0
    unique_assets = set()

    for ep in range(start_ep, end_ep + 1):
        txts = sorted(out_dir.glob(f"ep{ep:03d}_*_分镜.txt"))
        jsons = sorted(out_dir.glob(f"ep{ep:03d}_*_分镜导入包.json"))
        if not txts:
            missing_txt.append(ep)
        if not jsons:
            missing_json.append(ep)
            continue
        if len(jsons) > 1:
            dup_json.append((ep, [p.name for p in jsons]))
        data = json.loads(jsons[0].read_text(encoding="utf-8"))
        if data.get("schema") != "drama-pack-v1":
            schema_errors.append(f"ep{ep:03d}: bad schema")
        if data.get("assets") != []:
            schema_errors.append(f"ep{ep:03d}: non-empty assets")
        eps = data.get("episodes", [])
        if len(eps) != 1 or eps[0].get("number") != ep:
            schema_errors.append(f"ep{ep:03d}: invalid episode entry")
            continue
        for a in eps[0].get("assetNames", []):
            unique_assets.add(a)
        for seg in eps[0].get("segments", []):
            total_segs += 1
            total_dur += float(seg.get("duration", 0.0))
            if seg.get("combat"):
                combat_segs += 1
            if seg.get("preservePromptFormat") is not True:
                schema_errors.append(f"ep{ep:03d}: preservePromptFormat != True")
            total_shots += len(re.findall(r"^\[镜头\d+\]", seg.get("prompt", ""), re.M))

    merged_ok = True
    merged_info = "(not checked)"
    if merged_path:
        if not merged_path.exists():
            merged_ok = False
            merged_info = f"MISSING: {merged_path}"
        else:
            mb = merged_path.stat().st_size / (1024 * 1024)
            mdata = json.loads(merged_path.read_text(encoding="utf-8"))
            nums = [e.get("number") for e in mdata.get("episodes", [])]
            merged_ok = (
                mdata.get("schema") == "drama-pack-v1"
                and mdata.get("assets") == []
                and nums == list(range(start_ep, end_ep + 1))
            )
            merged_info = f"{merged_path.name} | {mb:.2f} MB | eps={len(nums)} | valid={merged_ok}"

    print(f"=== FINAL AUDIT (Ep {start_ep:03d}-{end_ep:03d}, expected {end_ep - start_ep + 1}) ===")
    print(f"  Missing .txt    : {len(missing_txt)} {missing_txt[:10]}")
    print(f"  Missing .json   : {len(missing_json)} {missing_json[:10]}")
    print(f"  Duplicate .json : {len(dup_json)} {dup_json[:5]}")
    print(f"  Schema errors   : {len(schema_errors)} {schema_errors[:5]}")
    print(f"  Segments/Shots  : {total_segs} segments | {total_shots} shots")
    print(f"  Total Duration  : {total_dur:.1f}s ({total_dur/60:.1f} min / {total_dur/3600:.2f} hr)")
    print(f"  Combat Segments : {combat_segs}")
    print(f"  Unique @Assets  : {len(unique_assets)}")
    print(f"  Merged Pack     : {merged_info}")

    if missing_txt or missing_json or dup_json or schema_errors or not merged_ok:
        sys.exit(1)
    print("=== FINAL AUDIT PASSED 100% ===")


def main():
    ap = argparse.ArgumentParser(description="Generic 8-Gate Storyboard QC & drama-pack-v1 Builder")
    ap.add_argument("--drama-name", default="短剧", help="Drama title for header")
    ap.add_argument("--out-dir", required=True, help="Output directory root")
    ap.add_argument("--ep", type=int, help="Episode number")
    ap.add_argument("--draft", help="Plain-text storyboard draft file")
    ap.add_argument("--axis", default="", help="Optional plain-text 180-degree axis lock file")
    ap.add_argument("--script", default="", help="Optional override script file path")
    ap.add_argument("--title", default="", help="Optional override episode title")
    ap.add_argument("--extra-assets", nargs="*", default=[], help="Extra allowed @assets")
    ap.add_argument("--project-assets", default="", help="Optional JSON file exporting real drama-plus project assets whitelist")
    ap.add_argument("--max-speed", type=float, default=6.05, help="Max speaking speed chars/sec (female-drama target 4.0-6.0)")
    ap.add_argument("--out-txt", default="", help="Optional override out txt")
    ap.add_argument("--out-json", default="", help="Optional override out json")
    ap.add_argument("--merge-all", action="store_true", help="Merge episode JSON packs in [start-ep, end-ep]")
    ap.add_argument("--final-audit", action="store_true", help="Audit completeness, schema, and merged pack")
    ap.add_argument("--start-ep", type=int, default=1)
    ap.add_argument("--end-ep", type=int, default=9999)
    ap.add_argument("--out-merged", default="", help="Path for merged JSON pack")
    args = ap.parse_args()

    out_dir = pathlib.Path(args.out_dir)
    if args.merge_all:
        merged_p = pathlib.Path(args.out_merged) if args.out_merged else (out_dir / f"{args.drama_name}_合并分镜导入包.json")
        merge_all_packs(out_dir, merged_p, args.start_ep, args.end_ep)
    elif args.final_audit:
        merged_p = pathlib.Path(args.out_merged) if args.out_merged else None
        final_audit(out_dir, args.start_ep, args.end_ep, merged_p)
    elif args.ep and args.draft:
        qc_and_build_episode(args)
    else:
        ap.error("Provide (--ep and --draft), --merge-all, or --final-audit.")


if __name__ == "__main__":
    main()
