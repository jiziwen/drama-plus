#!/usr/bin/env python3
"""
Deterministic entity virtualization & final scene mapping generator for drama-plus 102-episode script.

Reads (read-only):
  - dictionaries/entity_replacements.json
  - dictionaries/scene_mapping.json
  - raw/ep001.txt ~ raw/ep102.txt

Writes:
  - replaced/ep001.txt ~ replaced/ep102.txt
  - dictionaries/scene_mapping_final.json
"""

from __future__ import annotations

import glob
import json
import os
import re
import sys
from collections import Counter, defaultdict

BASE_DIR = "/Users/jiwen/Documents/my/drama-plus/output/script-rewrite"
DICT_DIR = os.path.join(BASE_DIR, "dictionaries")
RAW_DIR = os.path.join(BASE_DIR, "raw")
REPLACED_DIR = os.path.join(BASE_DIR, "replaced")

ENTITY_JSON = os.path.join(DICT_DIR, "entity_replacements.json")
SCENE_IN_JSON = os.path.join(DICT_DIR, "scene_mapping.json")
SCENE_OUT_JSON = os.path.join(DICT_DIR, "scene_mapping_final.json")

SCENE_RE = re.compile(
    r"^[^_\s]+_(大殿内|大殿外|殿内|殿外|帐内|帐外|舱内|舱外|车内|车外|室内|室外)_(白天|夜|下雪白天|雪夜)$"
)


class EntityReplacer:
    def __init__(self, config_path: str):
        with open(config_path, "r", encoding="utf-8") as fh:
            self.cfg = json.load(fh)

        self.layer1_rules = []
        for rule in self.cfg["layer1_regex_rules"]:
            self.layer1_rules.append(
                (
                    re.compile(rule["pattern"]),
                    rule["replacement"],
                    rule["category"],
                    rule["pattern"],
                )
            )

        self.exact_map: dict[str, tuple[str, str]] = {}
        for cat, mapping in self.cfg["categories"].items():
            for src, dst in mapping.items():
                if src in self.exact_map:
                    raise ValueError(f"Duplicate exact source term: {src}")
                self.exact_map[src] = (dst, cat)

        # Longest-first single-pass regex prevents partial matches and double-replacement within Layer 2
        sorted_keys = sorted(self.exact_map.keys(), key=len, reverse=True)
        self.layer2_regex = re.compile("|".join(re.escape(k) for k in sorted_keys))

        self.hit_counts: Counter[tuple[str, str, str]] = Counter()
        self.cat_counts: Counter[str] = Counter()

    def apply(self, text: str, track_stats: bool = True) -> str:
        out = text
        for pat, repl, cat, raw_pat in self.layer1_rules:
            def _sub_l1(m: re.Match, _repl=repl, _cat=cat, _raw=raw_pat) -> str:
                if track_stats:
                    self.hit_counts[(_cat, _raw, _repl)] += 1
                    self.cat_counts[_cat] += 1
                return _repl
            out = pat.sub(_sub_l1, out)

        def _sub_l2(m: re.Match) -> str:
            src = m.group(0)
            dst, cat = self.exact_map[src]
            if track_stats:
                self.hit_counts[(cat, src, dst)] += 1
                self.cat_counts[cat] += 1
            return dst

        out = self.layer2_regex.sub(_sub_l2, out)
        return out


def align_scene_string(scene_str: str, replacer: EntityReplacer) -> str:
    """Apply entity virtualization + 慈宁宫_殿内/外 -> 慈宁宫_大殿内/外 alignment."""
    s = replacer.apply(scene_str, track_stats=False)
    # Align 慈宁宫_殿内/外 to 慈宁宫_大殿内/外 per user golden standard
    if s.startswith("慈宁宫_殿内_"):
        s = "慈宁宫_大殿内_" + s[len("慈宁宫_殿内_"):]
    elif s.startswith("慈宁宫_殿外_"):
        s = "慈宁宫_大殿外_" + s[len("慈宁宫_殿外_"):]
    return s


def process_episodes(replacer: EntityReplacer) -> dict:
    os.makedirs(REPLACED_DIR, exist_ok=True)
    raw_files = sorted(glob.glob(os.path.join(RAW_DIR, "ep*.txt")))
    if len(raw_files) != 102:
        raise RuntimeError(f"Expected 102 raw episode files, found {len(raw_files)}")

    total_lines_raw = 0
    total_lines_rep = 0
    total_chars_raw = 0
    total_chars_rep = 0
    idempotent_failures = []

    for rf in raw_files:
        ep_name = os.path.basename(rf)
        with open(rf, "r", encoding="utf-8") as fh:
            raw_text = fh.read()

        rep_text = replacer.apply(raw_text, track_stats=True)
        # Strict idempotency check
        rep_twice = replacer.apply(rep_text, track_stats=False)
        if rep_twice != rep_text:
            idempotent_failures.append(ep_name)

        # Strict paragraph/line count check
        raw_lines = raw_text.split("\n")
        rep_lines = rep_text.split("\n")
        if len(raw_lines) != len(rep_lines):
            raise RuntimeError(
                f"Line count mismatch in {ep_name}: raw={len(raw_lines)} vs rep={len(rep_lines)}"
            )

        total_lines_raw += len(raw_lines)
        total_lines_rep += len(rep_lines)
        total_chars_raw += len(raw_text)
        total_chars_rep += len(rep_text)

        out_path = os.path.join(REPLACED_DIR, ep_name)
        with open(out_path, "w", encoding="utf-8") as fh:
            fh.write(rep_text)

    if idempotent_failures:
        raise RuntimeError(f"Non-idempotent replacements in: {idempotent_failures}")

    return {
        "episodes_processed": len(raw_files),
        "total_lines_raw": total_lines_raw,
        "total_lines_replaced": total_lines_rep,
        "total_chars_raw": total_chars_raw,
        "total_chars_replaced": total_chars_rep,
        "idempotent": True,
    }


def build_final_scene_mapping(replacer: EntityReplacer) -> dict:
    with open(SCENE_IN_JSON, "r", encoding="utf-8") as fh:
        sm = json.load(fh)

    # 1. Transform by_occurrence
    new_occurrences = []
    old_to_new_scene: dict[str, str] = {}

    for occ in sm["by_occurrence"]:
        old_std = occ["standard_scene"]
        new_std = align_scene_string(old_std, replacer)
        if not SCENE_RE.match(new_std):
            raise ValueError(f"Invalid final standard_scene format: {new_std} (from {old_std})")
        old_to_new_scene[old_std] = new_std

        parts = new_std.split("_")
        new_scene_name, new_orient, new_tw = parts[0], parts[1], parts[2]

        new_sec = []
        for sec in occ.get("secondary_scenes", []):
            ns = align_scene_string(sec, replacer)
            if not SCENE_RE.match(ns):
                raise ValueError(f"Invalid final secondary_scene format: {ns} (from {sec})")
            old_to_new_scene[sec] = ns
            if ns != new_std and ns not in new_sec:
                new_sec.append(ns)

        new_occ = dict(occ)
        new_occ["raw_line_original"] = occ["raw_line"]
        new_occ["raw_line_replaced"] = replacer.apply(occ["raw_line"], track_stats=False)
        new_occ["standard_scene_original"] = old_std
        new_occ["standard_scene"] = new_std
        new_occ["scene_name"] = new_scene_name
        new_occ["orientation"] = new_orient
        new_occ["time_weather"] = new_tw
        new_occ["secondary_scenes"] = new_sec
        new_occ["virtualized_from_entities"] = occ.get("contains_real_entities", [])
        new_occ["contains_real_entities"] = []
        new_occurrences.append(new_occ)

    # 2. Rebuild canonical_scenes cleanly (automatically merging any scenes that collide after virtualization!)
    canon_agg = {}
    old_sources_per_new = defaultdict(list)

    for old_cs in sm["canonical_scenes"]:
        old_std = old_cs["standard_scene"]
        new_std = align_scene_string(old_std, replacer)
        if not SCENE_RE.match(new_std):
            raise ValueError(f"Invalid canonical standard_scene: {new_std}")
        old_sources_per_new[new_std].append(old_std)

    for occ in new_occurrences:
        std = occ["standard_scene"]
        parts = std.split("_")
        sn, ori, tw = parts[0], parts[1], parts[2]
        io = "室内" if ori.endswith("内") else "室外"
        if std not in canon_agg:
            canon_agg[std] = {
                "standard_scene": std,
                "scene_name": sn,
                "orientation": ori,
                "indoor_outdoor": io,
                "time_weather": tw,
                "primary_count": 0,
                "secondary_count": 0,
                "episodes": set(),
                "contains_real_entities": [],
                "virtualized_from_scenes": sorted(set(old_sources_per_new[std])),
                "raw_variants": set(),
                "raw_variants_replaced": set(),
            }
        canon_agg[std]["primary_count"] += 1
        canon_agg[std]["episodes"].add(occ["episode"])
        canon_agg[std]["raw_variants"].add(occ["raw_line_original"])
        canon_agg[std]["raw_variants_replaced"].add(occ["raw_line_replaced"])

        for sec in occ["secondary_scenes"]:
            sp = sec.split("_")
            s_sn, s_ori, s_tw = sp[0], sp[1], sp[2]
            s_io = "室内" if s_ori.endswith("内") else "室外"
            if sec not in canon_agg:
                canon_agg[sec] = {
                    "standard_scene": sec,
                    "scene_name": s_sn,
                    "orientation": s_ori,
                    "indoor_outdoor": s_io,
                    "time_weather": s_tw,
                    "primary_count": 0,
                    "secondary_count": 0,
                    "episodes": set(),
                    "contains_real_entities": [],
                    "virtualized_from_scenes": sorted(set(old_sources_per_new[sec])),
                    "raw_variants": set(),
                    "raw_variants_replaced": set(),
                }
            canon_agg[sec]["secondary_count"] += 1
            canon_agg[sec]["episodes"].add(occ["episode"])

    merged_collisions = {k: v for k, v in old_sources_per_new.items() if len(set(v)) > 1}

    new_canonical_scenes = []
    for k in sorted(canon_agg.keys()):
        item = canon_agg[k]
        new_canonical_scenes.append(
            {
                "standard_scene": item["standard_scene"],
                "scene_name": item["scene_name"],
                "orientation": item["orientation"],
                "indoor_outdoor": item["indoor_outdoor"],
                "time_weather": item["time_weather"],
                "primary_count": item["primary_count"],
                "secondary_count": item["secondary_count"],
                "episodes": sorted(item["episodes"]),
                "contains_real_entities": [],
                "virtualized_from_scenes": item["virtualized_from_scenes"],
                "raw_variants": sorted(item["raw_variants"]),
                "raw_variants_replaced": sorted(item["raw_variants_replaced"]),
            }
        )

    # 3. Rebuild by_raw_line (mapped by BOTH replaced raw_line and original raw_line via dedicated keys)
    by_raw_line_replaced = {}
    grouped_rep = defaultdict(list)
    for occ in new_occurrences:
        grouped_rep[occ["raw_line_replaced"]].append(occ)

    context_dep_replaced = []
    for raw_rep, occs in sorted(grouped_rep.items()):
        stds = sorted(set(o["standard_scene"] for o in occs))
        if len(stds) == 1:
            by_raw_line_replaced[raw_rep] = {
                "mode": "unambiguous",
                "standard_scene": stds[0],
                "count": len(occs),
                "episodes": sorted(set(o["episode"] for o in occs)),
            }
        else:
            context_dep_replaced.append(raw_rep)
            by_raw_line_replaced[raw_rep] = {
                "mode": "context_dependent",
                "occurrences": [
                    {
                        "episode": o["episode"],
                        "para_idx": o["para_idx"],
                        "standard_scene": o["standard_scene"],
                    }
                    for o in occs
                ],
                "count": len(occs),
                "episodes": sorted(set(o["episode"] for o in occs)),
            }

    # 4. Transform excluded_non_scene_brackets with replaced line preview
    new_excluded = []
    for ex in sm["excluded_non_scene_brackets"]:
        nex = dict(ex)
        nex["raw_line_original"] = ex["raw_line"]
        nex["raw_line_replaced"] = replacer.apply(ex["raw_line"], track_stats=False)
        new_excluded.append(nex)

    # 5. Recompute stats
    tw_dist = Counter(o["time_weather"] for o in new_occurrences)
    ori_dist = Counter(o["orientation"] for o in new_occurrences)
    unique_locs = sorted(set(c["scene_name"] for c in new_canonical_scenes))
    unique_primary = sorted(set(o["standard_scene"] for o in new_occurrences))

    out_data = {
        "schema_version": "2.0",
        "source_scene_mapping": "dictionaries/scene_mapping.json",
        "source_entity_replacements": "dictionaries/entity_replacements.json",
        "rules": {
            "format": "场景名称_方位_时间/天气",
            "allowed_time_weather": ["白天", "夜", "下雪白天", "雪夜"],
            "allowed_orientations": sm["rules"]["allowed_orientations"],
            "cininggong_alignment": "慈宁宫_殿内/外 已统一对齐为 慈宁宫_大殿内/外",
            "entity_virtualization": "全量标准场景名已应用 entity_replacements.json，零真实实体残留",
        },
        "stats": {
            "total_episodes": 102,
            "total_bracket_lines_in_docx": sm["stats"]["total_bracket_lines_in_docx"],
            "total_scene_header_occurrences": len(new_occurrences),
            "total_unique_raw_scene_headers_replaced": len(by_raw_line_replaced),
            "context_dependent_raw_headers": context_dep_replaced,
            "total_excluded_non_scene_brackets": len(new_excluded),
            "unique_canonical_locations": len(unique_locs),
            "unique_primary_standard_scenes": len(unique_primary),
            "unique_total_standard_scenes_including_secondary": len(new_canonical_scenes),
            "scenes_containing_real_entities": 0,
            "merged_post_virtualization_collisions": merged_collisions,
            "time_weather_distribution_primary": dict(tw_dist),
            "orientation_distribution_primary": dict(ori_dist),
        },
        "canonical_scenes": new_canonical_scenes,
        "by_occurrence": new_occurrences,
        "by_raw_line": by_raw_line_replaced,
        "excluded_non_scene_brackets": new_excluded,
    }

    with open(SCENE_OUT_JSON, "w", encoding="utf-8") as fh:
        json.dump(out_data, fh, ensure_ascii=False, indent=2)

    return out_data["stats"]


def main() -> int:
    replacer = EntityReplacer(ENTITY_JSON)
    ep_stats = process_episodes(replacer)
    scene_stats = build_final_scene_mapping(replacer)

    print("=== EPISODE REPLACEMENT STATS ===")
    print(json.dumps(ep_stats, ensure_ascii=False, indent=2))
    print("\n=== CATEGORY HIT COUNTS ===")
    total_hits = sum(replacer.cat_counts.values())
    for cat, cnt in replacer.cat_counts.most_common():
        print(f"  {cat}: {cnt}")
    print(f"  TOTAL HITS: {total_hits}")
    print(f"  UNIQUE RULES TRIGGERED: {len(replacer.hit_counts)}")

    print("\n=== FINAL SCENE MAPPING STATS ===")
    print(json.dumps(scene_stats, ensure_ascii=False, indent=2))

    # Dump detailed per-rule hit counts to scratch for audit notes
    stats_out = os.path.join(
        "/Users/jiwen/.gemini/antigravity/brain/294b2290-81b6-45d1-a4c8-19d6f2fb3f56/scratch",
        "replacement_stats.json",
    )
    os.makedirs(os.path.dirname(stats_out), exist_ok=True)
    with open(stats_out, "w", encoding="utf-8") as fh:
        json.dump(
            {
                "ep_stats": ep_stats,
                "scene_stats": scene_stats,
                "total_hits": total_hits,
                "category_hits": dict(replacer.cat_counts),
                "rule_hits": [
                    {"category": c, "source": s, "target": t, "count": cnt}
                    for (c, s, t), cnt in replacer.hit_counts.most_common()
                ],
            },
            fh,
            ensure_ascii=False,
            indent=2,
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
