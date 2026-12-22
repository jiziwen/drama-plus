#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Generic multi-volume / multi-episode standard script splitter, V6.4 parser edge-case pre-validator,
and full-series asset + cross-episode continuity anchor generator.

Usage:
  python split_and_index_series.py \
    --drama-name "剧名" \
    --out-dir "D:/AI漫剧/剧名/分镜" \
    --volumes "第一卷:D:/path/vol1.txt" "第二卷:D:/path/vol2.txt"
"""

import argparse
import collections
import json
import pathlib
import re
import sys

ASSET_VALID_RE = re.compile(r"^[^\s，。、；：！？（）()【】「」｜·\n]+$")
TRI_RE = re.compile(r"^△([^：:（）()]+)(?:（([^）]*)）|\(([^)]*)\))?[：:]\s*(.+)$")


def read_text_auto(path: pathlib.Path) -> str:
    raw = path.read_bytes()
    for enc in ("utf-8-sig", "utf-8", "gb18030"):
        try:
            return raw.decode(enc)
        except Exception:
            continue
    return raw.decode("utf-8", errors="replace")


def split_meta_items(val: str):
    if not val or val == "无":
        return []
    parts = re.split(r"[、，,→]+|->", val)
    return [p.strip() for p in parts if p.strip() and p.strip() != "无"]


def split_volume_file(src_path: pathlib.Path):
    raw = read_text_auto(src_path)
    chunks = re.split(r"(?m)(?=^第\d+集[：:])", raw)
    episodes = []
    seen = set()
    for ch in chunks:
        ch = ch.strip()
        if not ch:
            continue
        m = re.match(r"^第(\d+)集[：:]\s*([^\r\n]+)", ch)
        if not m:
            continue
        ep_num = int(m.group(1))
        ep_title = m.group(2).strip()
        if ep_num in seen:
            raise RuntimeError(f"Duplicate episode {ep_num} in {src_path}")
        seen.add(ep_num)
        episodes.append((ep_num, ep_title, ch))
    episodes.sort(key=lambda x: x[0])
    if not episodes:
        raise RuntimeError(f"No episodes matching '^第N集：' found in {src_path}")
    return episodes


def analyze_episode(ep_num: int, ep_title: str, ep_text: str, out_file: pathlib.Path, vol_idx: int, vol_label: str):
    out_file.write_text(ep_text + "\n", encoding="utf-8")
    lines = ep_text.splitlines()

    scenes, characters, props, creatures = [], [], [], []
    scene_count = 0
    dlg_count = 0
    info_count = 0
    spoken_chars = 0
    first_action = ""
    ending_hook = ""
    edge_errors = []

    in_info = False
    passed_first_meta = False

    def add_unique(lst, item):
        if item not in lst:
            lst.append(item)

    for ln_idx, raw_ln in enumerate(lines, 1):
        ln = raw_ln.strip()
        if not ln:
            continue
        if re.match(r"^\*{0,2}场次\*{0,2}[：:]", ln):
            scene_count += 1
            continue
        m_meta = re.match(r"^\*{0,2}(场景|人物|角色|道具|生物)\*{0,2}[：:]\s*(.+)$", ln)
        if m_meta:
            k = m_meta.group(1)
            for it in split_meta_items(m_meta.group(2).strip()):
                if not ASSET_VALID_RE.match(it):
                    edge_errors.append(f"ep{ep_num:03d} L{ln_idx}: invalid @asset char in '{it}'")
                if k == "场景":
                    add_unique(scenes, it)
                elif k in ("人物", "角色"):
                    add_unique(characters, it)
                elif k == "道具":
                    add_unique(props, it)
                elif k == "生物":
                    add_unique(creatures, it)
            continue

        if ln.startswith("**【台词字数】**") or ln.startswith("【台词字数】"):
            passed_first_meta = True
            continue

        m_hook = re.match(r"^【下一(?:段|集)分镜承接】[：:]\s*(.+)$", ln)
        if m_hook:
            ending_hook = m_hook.group(1).strip()
            continue

        if ln.startswith("【信息音频："):
            in_info = True
            continue
        if in_info:
            if ln.startswith("【") and ln.endswith("】"):
                info_count += 1
                spoken_chars += len(re.findall(r"[\u4e00-\u9fff0-9A-Za-z]", ln[1:-1]))
            else:
                edge_errors.append(f"ep{ep_num:03d} L{ln_idx}: info-audio block not wrapped in 【...】: {ln[:60]}")
            in_info = False
            continue

        if ln.startswith("△"):
            m_tri = TRI_RE.match(ln)
            if m_tri:
                dlg_count += 1
                spoken_chars += len(re.findall(r"[\u4e00-\u9fff0-9A-Za-z]", m_tri.group(4).strip()))
            else:
                edge_errors.append(f"ep{ep_num:03d} L{ln_idx}: malformed △ line: {ln[:60]}")
            continue

        if passed_first_meta and not first_action and not ln.startswith(("=", "*", "【", "第")):
            first_action = ln[:220]

    if scene_count == 0:
        edge_errors.append(f"ep{ep_num:03d}: scene_count == 0")
    if dlg_count + info_count == 0:
        edge_errors.append(f"ep{ep_num:03d}: zero spoken lines/info-audio found")
    if not ending_hook:
        ending_hook = f"第{ep_num}集收束，承接下一集剧情推进。"

    rec = {
        "episode": ep_num,
        "vol": vol_idx,
        "vol_label": vol_label,
        "title": ep_title,
        "file": str(out_file),
        "scene_count": scene_count,
        "dialogue_count": dlg_count,
        "info_audio_count": info_count,
        "total_spoken_chars": spoken_chars,
        "scenes": scenes,
        "characters": characters,
        "props": props,
        "creatures": creatures,
        "first_action": first_action,
        "ending_hook": ending_hook,
    }
    return rec, edge_errors


def parse_volume_specs(specs):
    parsed = []
    for idx, spec in enumerate(specs, 1):
        # Support "Label:Path" without breaking Windows drive letters like "D:\..."
        m = re.match(r"^([^:\\/]{2,}):(.+)$", spec)
        if m:
            label, p = m.group(1).strip(), m.group(2).strip()
        else:
            label, p = f"第{idx}卷", spec.strip()
        path = pathlib.Path(p)
        if not path.exists():
            sys.exit(f"[FATAL] Volume script file not found: {path}")
        parsed.append((idx, label, path))
    return parsed


def main():
    ap = argparse.ArgumentParser(description="Generic Series Splitter, V6.4 Edge Validator & Anchor Generator")
    ap.add_argument("--drama-name", required=True, help="Drama title")
    ap.add_argument("--out-dir", required=True, help="Storyboard output root directory")
    ap.add_argument("--volumes", nargs="+", required=True, help='One or more "[VolLabel:]<script_path>" specs')
    ap.add_argument("--batch-size", type=int, default=5, help="Episodes per chat batch (default 5)")
    ap.add_argument("--lead-in-hook", default="全剧开篇零帧入画，承接首集首场开场情境。", help="Opening hook for first episode")
    args = ap.parse_args()

    out_dir = pathlib.Path(args.out_dir)
    ep_src_dir = out_dir / "_episodes_src"
    pipe_dir = out_dir / "_pipeline"
    ep_src_dir.mkdir(parents=True, exist_ok=True)
    pipe_dir.mkdir(parents=True, exist_ok=True)

    vol_specs = parse_volume_specs(args.volumes)
    all_episodes = []
    all_errors = []
    vol_summaries = []
    global_seen_eps = set()

    sc_cnt, ch_cnt, pr_cnt, cr_cnt = (
        collections.Counter(),
        collections.Counter(),
        collections.Counter(),
        collections.Counter(),
    )

    for vol_idx, vol_label, src_path in vol_specs:
        eps = split_volume_file(src_path)
        vol_ep_nums = []
        for ep_num, ep_title, ep_text in eps:
            if ep_num in global_seen_eps:
                all_errors.append(f"Duplicate episode #{ep_num} across volumes ({vol_label})")
                continue
            global_seen_eps.add(ep_num)
            vol_ep_nums.append(ep_num)
            out_file = ep_src_dir / f"ep{ep_num:03d}.txt"
            rec, errs = analyze_episode(ep_num, ep_title, ep_text, out_file, vol_idx, vol_label)
            all_episodes.append(rec)
            all_errors.extend(errs)
            for s in rec["scenes"]:
                sc_cnt[s] += 1
            for c in rec["characters"]:
                ch_cnt[c] += 1
            for p in rec["props"]:
                pr_cnt[p] += 1
            for b in rec["creatures"]:
                cr_cnt[b] += 1

        vol_summaries.append({
            "vol": vol_idx,
            "vol_label": vol_label,
            "source": str(src_path),
            "start_ep": min(vol_ep_nums),
            "end_ep": max(vol_ep_nums),
            "count": len(vol_ep_nums),
        })

    all_episodes.sort(key=lambda x: x["episode"])
    # Check continuity within range
    ep_nums_sorted = [e["episode"] for e in all_episodes]
    expected_range = list(range(ep_nums_sorted[0], ep_nums_sorted[-1] + 1))
    gaps = sorted(set(expected_range) - set(ep_nums_sorted))
    if gaps:
        all_errors.append(f"Episode number gap(s) detected: {gaps[:20]}")

    # Build batches grouped by volume (keeping batch boundaries clean per volume)
    batches = []
    ep_by_num = {e["episode"]: e for e in all_episodes}
    for vs in vol_summaries:
        v_eps = [e for e in all_episodes if e["vol"] == vs["vol"]]
        for i in range(0, len(v_eps), args.batch_size):
            bnum = i // args.batch_size + 1
            chunk = v_eps[i : i + args.batch_size]
            first_ep = chunk[0]["episode"]
            prev_ep = ep_by_num.get(first_ep - 1)
            prev_hook = prev_ep["ending_hook"] if prev_ep else args.lead_in_hook
            key = f"v{vs['vol']}-{bnum:02d}"
            batches.append({
                "key": key,
                "vol": vs["vol"],
                "vol_label": vs["vol_label"],
                "batch_num": bnum,
                "episodes": [c["episode"] for c in chunk],
                "prev_hook": prev_hook,
            })

    def fmt_top(counter: collections.Counter, n: int = 25):
        if not counter:
            return "无"
        return "、".join(f"`@{k}`({v}集)" for k, v in counter.most_common(n))

    top_scenes_for_axis = [k for k, _ in sc_cnt.most_common(8)]
    md_lines = [
        f"# 《{args.drama_name}》全剧资产与跨集衔接锚点总表",
        "",
        f"- 总集数：{len(all_episodes)} 集（第 {ep_nums_sorted[0]} 集 ～ 第 {ep_nums_sorted[-1]} 集）｜分卷数：{len(vol_summaries)}｜总批次数：{len(batches)}（每批最多 {args.batch_size} 集）",
        f"- 独立场景资产：{len(sc_cnt)} 项｜独立人物资产：{len(ch_cnt)} 项｜独立道具资产：{len(pr_cnt)} 项｜独立生物资产：{len(cr_cnt)} 项",
        f"- V6.4 解析边界异常数：{len(all_errors)}",
        "",
        "## 一、高频核心场景固定 180° 主轴线总锚点（全剧跨卷统一，严禁跳轴）",
        "",
        "所有批次独立聊天框必须严格遵守以下统一空间默认法则（避免同场景跨集左右翻转）：",
        "- **室内通用轴线默认**：机位恒在东南偏南面向北偏西拍摄；主墙/主位/牌匾/药柜/案台标志物恒在【画面深处偏右】，中央主桌居【画面中央】，出入口大门恒在【画面左侧】。",
        "- **室外门院/广场轴线默认**：机位恒在南偏西朝北偏东拍摄；主体建筑大门与门匾恒在【画面深处偏右】，东侧参照物在【画面右侧】，西侧来路/退路在【画面左侧】。",
        "- **本剧高频核心场景（重点锁死）**：" + ("、".join(f"`@{s}`" for s in top_scenes_for_axis) if top_scenes_for_axis else "按单集场头锁死") + "。",
        "- 每集动笔前必须在 `_work/epNNN_axis.txt` 显式写明本集全部场景的机位侧向、角色左右站位与过肩左右肩绑定，同场景跨集严格沿用同一左右关系。",
        "",
        "## 二、全剧高频核心资产 Top 25（参考）",
        "",
        f"- **高频场景**：{fmt_top(sc_cnt, 25)}",
        f"- **高频人物**：{fmt_top(ch_cnt, 25)}",
        f"- **高频道具**：{fmt_top(pr_cnt, 25)}",
        f"- **高频生物**：{fmt_top(cr_cnt, 25)}",
        "",
        f"## 三、全剧批次划分（共 {len(batches)} 批）与跨集衔接锚点",
        "",
    ]

    for b in batches:
        eps_chunk = [ep_by_num[n] for n in b["episodes"]]
        e0, e1 = b["episodes"][0], b["episodes"][-1]
        md_lines.append(f"### {b['key']}（{b['vol_label']}批 {b['batch_num']:02d}）｜第 {e0:03d}–{e1:03d} 集")
        md_lines.append(f"- **承接上集钩子（第 {e0 - 1} 集尾）**：{b['prev_hook']}")
        for ep in eps_chunk:
            sc_str = "、".join(f"`{s}`" for s in ep["scenes"])
            md_lines.append(
                f"- **第{ep['episode']:03d}集《{ep['title']}》**（{ep['scene_count']}场｜{ep['dialogue_count']}句台词+{ep['info_audio_count']}条信息音｜约{ep['total_spoken_chars']}字）"
            )
            md_lines.append(f"  - 场景：{sc_str}")
            md_lines.append(f"  - 集尾承下：{ep['ending_hook']}")
        md_lines.append("")

    anchor_path = pipe_dir / "02_全剧资产与跨集衔接锚点表.md"
    anchor_path.write_text("\n".join(md_lines), encoding="utf-8")

    index_obj = {
        "drama_name": args.drama_name,
        "out_dir": str(out_dir),
        "batch_size": args.batch_size,
        "anchor_path": str(anchor_path),
        "volumes": vol_summaries,
        "batches": batches,
        "episodes": all_episodes,
    }
    index_path = pipe_dir / "series_index.json"
    index_path.write_text(json.dumps(index_obj, ensure_ascii=False, indent=2), encoding="utf-8")

    print(f"=== SPLIT & INDEX COMPLETE: 《{args.drama_name}》 ===")
    for vs in vol_summaries:
        print(f"  [{vs['vol_label']}] Ep {vs['start_ep']:03d}-{vs['end_ep']:03d} ({vs['count']} eps) <- {vs['source']}")
    print(f"  Total Episodes : {len(all_episodes)} eps | {len(batches)} batches (size={args.batch_size})")
    print(f"  Unique Assets  : {len(sc_cnt)} scenes, {len(ch_cnt)} chars, {len(pr_cnt)} props, {len(cr_cnt)} creatures")
    print(f"  Index File     : {index_path}")
    print(f"  Anchor File    : {anchor_path}")
    print(f"  Parser Edge-Case Errors: {len(all_errors)}")
    if all_errors:
        for err in all_errors[:25]:
            print("   !", err, file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
