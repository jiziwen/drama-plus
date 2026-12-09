#!/usr/bin/env python3
"""
Hard validator for `novel-to-standard-script` output files.
"""

from __future__ import annotations

import argparse
import re
import sys
from collections import defaultdict
from pathlib import Path

from script_rules import (
    ALLOWED_PROP_STATES,
    ALLOWED_SCENE_TIMES,
    AssetRegistrySummary,
    BARE_SCENE_COUNT_RE,
    DIALOGUE_LINE_RE,
    DIVIDER_LINE,
    EPISODE_LINE_RE,
    FORBIDDEN_DURATION_RE,
    FORBIDDEN_FIXED_FURNISHINGS,
    FORBIDDEN_INFO_PLACEHOLDERS,
    FORBIDDEN_OFFSCREEN_CAST,
    FORBIDDEN_OUTFIT_WORDS,
    FORBIDDEN_VOICE_SUBSTR,
    HEADER_FIELDS,
    HEADER_LINE_RE,
    MIXED_SPEECH_PROSE_RE,
    PAREN_CUE_RE,
    QUOTE_SPAN_RE,
    SCENE_COUNT_RE,
    SCENE_ID_RE,
    UNMARKED_SPEAKER_RE,
    VOICE_ITEM_RE,
    check_narration_assets,
    check_no_asset_suffix_in_speech,
    count_spoken_chars,
    split_items,
    strip_unquoted_parens,
)


def validate_text(
    text: str,
    source_name: str = "<input>",
    summary: AssetRegistrySummary | None = None,
    fix_word_count: bool = False,
) -> tuple[list[str], str]:
    errors: list[str] = []
    reg = summary if summary is not None else AssetRegistrySummary()
    raw_lines = text.replace("\r\n", "\n").split("\n")
    lines = [ln.rstrip() for ln in raw_lines]

    def err(line_no: int, msg: str) -> None:
        errors.append(f"{source_name}:L{line_no}: {msg}")

    for idx, ln in enumerate(lines, start=1):
        if FORBIDDEN_DURATION_RE.search(ln):
            err(idx, f"严禁输出任何时长字段或时长字样: `{ln}`")
        if BARE_SCENE_COUNT_RE.match(ln):
            err(idx, "集头总场次数必须加方括号写为 `【总场次数】：X`（避免站内误判为说话人）")
        if re.match(r"^\s*[▲▶▸]", ln):
            err(idx, "台词/OS 前缀必须统一使用空心三角形 `△`，禁止使用实心三角")
        hm = HEADER_LINE_RE.match(ln)
        if hm and hm.group(1) in HEADER_FIELDS:
            if "**" in hm.group(2):
                err(idx, f"场头字段值内禁止包含 `**`: `{ln}`")
        elif "**" in ln:
            err(idx, f"除场头10个标签外严禁出现 `**`: `{ln}`")

    i = 0
    n = len(lines)
    current_ep: int | None = None
    expected_ep_scenes: int | None = None
    actual_ep_scenes = 0
    dividers_in_ep = 0

    def finalize_episode(end_line: int) -> None:
        nonlocal actual_ep_scenes, dividers_in_ep, expected_ep_scenes, current_ep
        if current_ep is None:
            return
        if expected_ep_scenes is None:
            err(end_line, f"第{current_ep}集缺少 `【总场次数】：X` 行")
        elif expected_ep_scenes != actual_ep_scenes:
            err(end_line, f"第{current_ep}集 `【总场次数】：{expected_ep_scenes}` 与实际场次数 {actual_ep_scenes} 不一致")
        expected_divs = max(actual_ep_scenes - 1, 0)
        if dividers_in_ep != expected_divs:
            err(end_line, f"第{current_ep}集60等号分割线数量应为 {expected_divs} 条，实际为 {dividers_in_ep} 条")
        reg.episode_scene_counts[current_ep] = actual_ep_scenes

    while i < n:
        ln = lines[i]
        line_no = i + 1
        if not ln:
            i += 1
            continue

        ep_m = EPISODE_LINE_RE.match(ln)
        if ep_m:
            finalize_episode(line_no)
            current_ep = int(ep_m.group(1))
            rest = ep_m.group(2)
            if rest and not re.match(r"^[\s:：|\-—–]", rest):
                err(line_no, f"集标题 `第{current_ep}集` 后必须紧跟冒号或空格以兼容站内导入: `{ln}`")
            expected_ep_scenes = None
            actual_ep_scenes = 0
            dividers_in_ep = 0
            i += 1
            while i < n and not lines[i]:
                i += 1
            if i < n:
                sc_m = SCENE_COUNT_RE.match(lines[i])
                if sc_m:
                    expected_ep_scenes = int(sc_m.group(1))
                    i += 1
                else:
                    err(i + 1, f"集标题正下方必须紧跟 `【总场次数】：X`，当前为: `{lines[i]}`")
            continue

        if ln == DIVIDER_LINE:
            dividers_in_ep += 1
            i += 1
            continue

        if ln.startswith("【30秒编排冲突】"):
            i += 1
            while i < n and not EPISODE_LINE_RE.match(lines[i]):
                i += 1
            continue

        if ln.startswith("**场次**"):
            if current_ep is None:
                err(line_no, "出现 `**场次**` 前缺少 `第X集：标题` 集头")
            actual_ep_scenes += 1
            header_vals: dict[str, tuple[int, str]] = {}
            word_count_line_idx = -1
            for f_idx, expected_field in enumerate(HEADER_FIELDS):
                if i + f_idx >= n:
                    err(line_no, f"场头不完整，缺少 `**{expected_field}**`")
                    break
                h_line = lines[i + f_idx]
                h_no = i + f_idx + 1
                if h_line.count("**") > 2:
                    err(h_no, f"场头每一类必须独立换行，禁止同行拼接多个字段: `{h_line}`")
                hm = HEADER_LINE_RE.match(h_line)
                if not hm or hm.group(1) != expected_field:
                    err(h_no, f"场头第 {f_idx + 1} 行应为 `**{expected_field}**：...`，实际为: `{h_line}`")
                else:
                    header_vals[expected_field] = (h_no, hm.group(2).strip())
                    if expected_field == "【台词字数】":
                        word_count_line_idx = i + f_idx
            i += len(HEADER_FIELDS)

            if "场次" in header_vals:
                h_no, val = header_vals["场次"]
                sm = SCENE_ID_RE.match(val)
                if not sm:
                    err(h_no, f"`**场次**` 必须严格为 `集-两位序号` 且行尾无其他内容，实际为: `{val}`")
                else:
                    if current_ep is not None and int(sm.group(1)) != current_ep:
                        err(h_no, f"场次集号 {sm.group(1)} 与当前第 {current_ep} 集不一致")
                    if int(sm.group(2)) != actual_ep_scenes:
                        err(h_no, f"场次序号 `{val}` 未按 {actual_ep_scenes:02d} 顺序递增")

            if "场景" in header_vals:
                h_no, val = header_vals["场景"]
                env_text = header_vals.get("天气/环境", (h_no, ""))[1]
                for seg in [s.strip() for s in val.split("→") if s.strip()]:
                    parts = seg.split("_")
                    if len(parts) != 3 or any(not p for p in parts):
                        err(h_no, f"`**场景**` 必须严格为三段式 `场景名称_方位_时间/天气`: `{seg}`")
                    else:
                        _, loc, tw = parts
                        if not (loc.endswith("内") or loc.endswith("外")):
                            err(h_no, f"场景第二段方位 `{loc}` 必须以 `内` 或 `外` 结尾（仅区分室内/室外）: `{seg}`")
                        if tw not in ALLOWED_SCENE_TIMES:
                            err(h_no, f"场景第三段 `{tw}` 非法，仅允许 {sorted(ALLOWED_SCENE_TIMES)}: `{seg}`")
                        reg.scenes.setdefault(seg, env_text)

            cast_by_base: dict[str, list[str]] = defaultdict(list)
            cast_full_set: set[str] = set()
            if "人物" in header_vals:
                h_no, val = header_vals["人物"]
                for item in split_items(val):
                    if any(k in item for k in FORBIDDEN_OFFSCREEN_CAST):
                        err(h_no, f"仅发声不出镜的系统/旁白严禁列入 `**人物**`: `{item}`")
                    parts = item.split("_")
                    if len(parts) not in (2, 3) or any(not p for p in parts):
                        err(h_no, f"`**人物**` 资产必须为 `人物_服装` 或 `人物_服装_状态`: `{item}`")
                    else:
                        if any(fw in parts[1] for fw in FORBIDDEN_OUTFIT_WORDS):
                            err(h_no, f"服装名 `{parts[1]}` 内禁止夹杂褶皱/病弱/带血/断袖等状态词（状态须放第3段）: `{item}`")
                        cast_by_base[parts[0]].append(item)
                        cast_full_set.add(item)
                        reg.characters.add(item)

            prop_items: list[str] = []
            if "道具" in header_vals:
                h_no, val = header_vals["道具"]
                for item in split_items(val):
                    if any(ff in item for ff in FORBIDDEN_FIXED_FURNISHINGS):
                        err(h_no, f"场景自带固定陈设禁止提取进 `**道具**`（请移入天气/环境）: `{item}`")
                    parts = item.split("_")
                    if len(parts) == 2 and parts[1] not in ALLOWED_PROP_STATES:
                        err(h_no, f"道具状态 `{parts[1]}` 非法，未破损省略后缀，破损仅限 {sorted(ALLOWED_PROP_STATES)}: `{item}`")
                    elif len(parts) > 2:
                        err(h_no, f"道具最多两段 `道具名[_破损状态]`: `{item}`")
                    prop_items.append(item)
                    reg.props.add(item)

            creature_by_base: dict[str, list[str]] = defaultdict(list)
            creature_items: list[str] = []
            if "生物" in header_vals:
                h_no, val = header_vals["生物"]
                for item in split_items(val):
                    parts = item.split("_")
                    if len(parts) > 2 or any(not p for p in parts):
                        err(h_no, f"生物资产必须为 `[归属人]生物名` 或 `[归属人]生物名_状态`: `{item}`")
                    elif len(parts) == 2 and parts[1] in {"完好", "正常", "默认"}:
                        err(h_no, f"生物常态完好时应省略后缀: `{item}`")
                    creature_by_base[parts[0]].append(item)
                    creature_items.append(item)
                    reg.creatures.add(item)

            if "群众" in header_vals:
                for item in split_items(header_vals["群众"][1]):
                    reg.crowds.add(item)

            scene_voices: set[str] = set()
            if "音色" in header_vals:
                h_no, val = header_vals["音色"]
                for entry in split_items(val):
                    vm = VOICE_ITEM_RE.match(entry)
                    if not vm:
                        err(h_no, f"`**音色**` 单项格式必须为 `角色名＝⏱️[描述]｜XX岁`: `{entry}`")
                        continue
                    v_name, v_desc, v_age = vm.group(1), vm.group(2), vm.group(3)
                    if "_" in v_name:
                        err(h_no, f"`**音色**` 等号前必须用纯名称，不能带 `_服装` 后缀: `{v_name}`")
                    if any(sub in v_name for sub in FORBIDDEN_VOICE_SUBSTR):
                        err(h_no, f"`**音色**` 名称 `{v_name}` 禁止含 屏幕/画面/字幕/告示/招牌 字样")
                    canonical_voice = f"⏱️[{v_desc}]｜{v_age}"
                    if v_name in reg.voices and reg.voices[v_name] != canonical_voice:
                        err(h_no, f"角色 `{v_name}` 音色跨场不一致！先前锁定为 `{reg.voices[v_name]}`，本场为 `{canonical_voice}`")
                    else:
                        reg.voices[v_name] = canonical_voice
                    scene_voices.add(v_name)

            computed_words = 0
            screen_plot_words = 0
            social_words = 0
            expect_info_target = False
            has_transition = False

            while i < n:
                b_line = lines[i]
                b_no = i + 1
                if (
                    b_line == DIVIDER_LINE
                    or b_line.startswith("**场次**")
                    or b_line.startswith("【30秒编排冲突】")
                    or EPISODE_LINE_RE.match(b_line)
                ):
                    break
                if not b_line:
                    i += 1
                    continue

                if b_line.startswith("【下一段分镜承接】") or b_line.startswith("【下一集分镜承接】"):
                    has_transition = True
                    check_narration_assets(b_line, b_no, cast_by_base, cast_full_set, prop_items, creature_items, err)
                    i += 1
                    continue

                if b_line.startswith("【信息音频："):
                    if any(ph in b_line for ph in FORBIDDEN_INFO_PLACEHOLDERS):
                        err(b_no, f"`【信息音频】` 含有禁用占位词或禁令表述: `{b_line}`")
                    for req_key in ("发声主体：", "可闻范围：", "朗读对象：", "同步状态："):
                        if req_key not in b_line:
                            err(b_no, f"`【信息音频】` 缺少 `{req_key}` 字段: `{b_line}`")
                    sm_voice = re.search(r"发声主体：([^；;】]+)", b_line)
                    if sm_voice:
                        subj = sm_voice.group(1).strip()
                        if subj not in {"系统信息音轨", "界面信息音轨"} and subj not in scene_voices:
                            err(b_no, f"`【信息音频】` 发声主体 `{subj}` 未在本场 `**音色**` 中声明")
                    expect_info_target = "无同文画面" not in b_line
                    i += 1
                    continue

                if b_line.startswith("△"):
                    if expect_info_target:
                        err(b_no, "`【信息音频】` 紧接行应为屏幕原文块，不能直接跳到 `△` 人物台词")
                        expect_info_target = False
                    if "△" in b_line[1:]:
                        err(b_no, f"同一行严禁包含两条 `△` 台词: `{b_line}`")
                    dm = DIALOGUE_LINE_RE.match(b_line)
                    if not dm:
                        err(b_no, f"`△` 台词行格式必须为 `△说话人[（OS/状态）]：台词内容`: `{b_line}`")
                    else:
                        raw_spk, spoken_body = dm.group(1).strip(), dm.group(2).strip()
                        spk_clean = PAREN_CUE_RE.sub("", raw_spk).strip()
                        base_spk = spk_clean.split("_")[0]
                        if base_spk in cast_by_base and spk_clean not in cast_full_set:
                            err(b_no, f"`△` 在场说话人 `{spk_clean}` 必须绑定本场 `**人物**` 资产名 {cast_by_base[base_spk]}")
                        if base_spk not in scene_voices:
                            err(b_no, f"`△` 说话人 `{base_spk}` 未在本场 `**音色**` 中声明")
                        check_no_asset_suffix_in_speech(spoken_body, b_no, cast_by_base, creature_by_base, err)
                        computed_words += count_spoken_chars(strip_unquoted_parens(spoken_body))
                    i += 1
                    continue

                if expect_info_target or (b_line.startswith("【") and b_line.endswith("】")):
                    check_no_asset_suffix_in_speech(b_line, b_no, cast_by_base, creature_by_base, err)
                    c = count_spoken_chars(b_line)
                    if expect_info_target:
                        computed_words += c
                        screen_plot_words += c
                        expect_info_target = False
                    elif not re.match(r"^【第.+集完】$", b_line):
                        err(b_no, f"屏幕原文块 `{b_line}` 缺少上方的 `【信息音频：……】` 元数据行（若非屏幕文字请改用「」或纯叙述）")
                    i += 1
                    continue

                if b_line.startswith("「") and b_line.endswith("」"):
                    check_no_asset_suffix_in_speech(b_line, b_no, cast_by_base, creature_by_base, err)
                    c = count_spoken_chars(b_line)
                    computed_words += c
                    social_words += c
                    i += 1
                    continue

                if UNMARKED_SPEAKER_RE.match(b_line) or MIXED_SPEECH_PROSE_RE.search(b_line):
                    err(b_no, f"疑似未拆分的台词/OS混排或漏加空心三角形 `△`: `{b_line}`")
                for qm in QUOTE_SPAN_RE.finditer(b_line):
                    check_no_asset_suffix_in_speech(qm.group(0), b_no, cast_by_base, creature_by_base, err)
                check_narration_assets(b_line, b_no, cast_by_base, cast_full_set, prop_items, creature_items, err)
                i += 1

            if expect_info_target:
                err(i, "场尾残留 `【信息音频：……】` 未紧接屏幕原文块")
            if screen_plot_words > 80:
                err(line_no, f"本场剧情承载型屏幕信息共 {screen_plot_words} 字，超过 V6.4 每场 80 字硬上限")
            if social_words > 80:
                err(line_no, f"本场非关键社交展示文字共 {social_words} 字，超过 V6.4 每场 80 字硬上限")
            if not has_transition:
                err(line_no, "本场末尾缺少 `【下一段分镜承接】：...` 或 `【下一集分镜承接】：...`")

            if "【台词字数】" in header_vals:
                wc_no, wc_val = header_vals["【台词字数】"]
                wm = re.match(r"^(\d+)字$", wc_val)
                if not wm:
                    err(wc_no, f"`**【台词字数】**` 格式必须为 `X字`，实际为 `{wc_val}`")
                else:
                    declared_wc = int(wm.group(1))
                    if declared_wc != computed_words:
                        if fix_word_count and word_count_line_idx >= 0:
                            lines[word_count_line_idx] = f"**【台词字数】**：{computed_words}字"
                        else:
                            err(wc_no, f"`**【台词字数】**：{declared_wc}字` 与按 V6.4 规则实算的 {computed_words} 字不一致")
            continue

        err(line_no, f"集头与首个 `**场次**` 之间存在未归属行: `{ln}`")
        i += 1

    finalize_episode(n)
    return errors, "\n".join(lines) + ("\n" if text.endswith("\n") else "")


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate novel-to-standard-script markdown/txt files.")
    parser.add_argument("paths", nargs="+", help="Script file(s) to validate")
    parser.add_argument("--fix-word-count", action="store_true", help="Auto-update **【台词字数】** in-place")
    args = parser.parse_args()

    shared_summary = AssetRegistrySummary()
    all_errors: list[str] = []
    for raw_p in args.paths:
        p = Path(raw_p)
        content = p.read_text(encoding="utf-8")
        errs, fixed_text = validate_text(
            content,
            source_name=str(p),
            summary=shared_summary,
            fix_word_count=args.fix_word_count,
        )
        if args.fix_word_count and fixed_text != content:
            p.write_text(fixed_text, encoding="utf-8")
        all_errors.extend(errs)

    if all_errors:
        print(f"VALIDATION FAILED ({len(all_errors)} error(s)):")
        for e in all_errors:
            print(f"  - {e}")
        return 1

    total_eps = len(shared_summary.episode_scene_counts)
    total_scenes = sum(shared_summary.episode_scene_counts.values())
    print(
        f"VALIDATION PASSED: {total_eps} episode(s), {total_scenes} formal 30s scene(s), "
        f"{len(shared_summary.characters)} character asset(s), {len(shared_summary.scenes)} scene asset(s), "
        f"{len(shared_summary.props)} prop(s), {len(shared_summary.creatures)} creature(s), "
        f"{len(shared_summary.voices)} locked voice(s)."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
