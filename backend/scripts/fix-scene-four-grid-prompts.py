#!/usr/bin/env python3
"""
Safely migrate drama-plus SQLite workspace (workspace.sqlite3) to fix the
scene 2x2 four-grid door-placement drift issue (Plan A):

1. Updates custom scene extraction templates in `asset_extraction_templates`
   that still instruct `90°侧视` to force-include the south entrance on the
   left edge and `45°全局俯视` to show all 5 zones including the behind-camera
   entrance.
2. Surgically rewrites existing `kind == "scene"` asset `imagePrompt` entries
   in `projects` (both built-in suffix style and custom template style),
   distinguishing enclosed indoor spaces, cutaway scenes, and open outdoor /
   courtyard scenes while preserving all original style, furniture, and
   lighting details.
3. Creates a WAL-safe SQLite hot backup via `sqlite3.Connection.backup()`
   before applying any changes, bumps `projects.revision`, and is idempotent.

Usage:
  python3 fix-scene-four-grid-prompts.py --db /path/to/workspace.sqlite3 --dry-run
  python3 fix-scene-four-grid-prompts.py --db /path/to/workspace.sqlite3 --apply
"""

from __future__ import annotations

import argparse
import datetime
import json
import os
import re
import sqlite3
import sys
from typing import Any, Tuple

NEW_CUSTOM_SCENE_SECTION = """### 4. 场景模板（`kind: "scene"`）

先锁死北、南、西、东、中央五方空间，再写同一空间的 2×2 四宫格空镜；室内写墙门家具，自然环境写地形道路，严格无人无动物。**室内封闭空间必须锁死唯一出入口方位，严禁在 90° 侧视中出现南门/入口字样，且 45° 全局俯视须明确南门在机位正后下方不入画、东西侧墙严禁开门**：

[0.画风与光影]：3D乙游中国古代风格，UE5次世代电影级高定CG场景美术，精细PBR哑光{主体材质}，细腻柔和色面，均匀漫反射环境补光结合{自然或室内光源}，ISO50光学极净画质。画面比例16:9，横向画布。
[1.空间档案]：场景名：{场景名}；类型：{室外、室内或自然环境}；时代：{时代}；制式：{建筑或环境风格}；{已知尺寸或美术建议尺寸}；{原创虚构设计或原文指定设计}。
[2.建筑骨架]：{空间形状、主体结构、南北中轴、出入口、边界、地面、梁柱或地形、相邻连接关系；室内场景必须明确“全殿/全室仅南墙正中设唯一入口大门，与北墙主体沿中轴严格正对，东西两侧墙为封闭侧墙（或仅设窗）严禁开设额外门洞或通道口”}，{关键材质与饰面}，结构完整，空间比例统一。
[3.五方十字坐标陈设]：①北墙正中主墙区：{北侧主体与陈设}；②南墙正中唯一入口区：{唯一入口大门及开闭状态、门框门槛，或室外入口通道}；③西向左侧立面区（室内注明无门）：{西侧实墙/窗/地形及固定陈设}；④东向右侧立面区（室内注明无门）：{东侧实墙/窗/地形及固定陈设}；⑤中央动线区：{地面、中轴通道、固定陈设与活动留白}。
[4.光影与色彩]：{原文时辰、天气与世界坐标来光方向}，{主色与辅色}，{柔影、空气与环境亮度}形成{剧情氛围}。
[5.四宫格多机位排版]：2×2四宫格呈现同一三维空间的建筑或环境空镜。左上格标注【{场景名}-正视（朝内）】，机位位于南侧入口内朝北平拍，正前为北侧主体，中景为中央区域，左西侧、右东侧。右上格标注【90°侧视】，机位位于东侧朝西平拍正对西侧立面，完整展示西侧陈设与进深，画面右缘仅隐约带出北侧主体一角，{室内必须写明“正前方西墙完整连贯、严禁出现门洞或入口”，且本格不要提及南门}。左下格标注【180°反打（朝门）】，机位由北向南沿中轴平拍正前唯一的南向入口，中景为中央区域，左为原东侧、右为原西侧。右下格标注【45°全局俯视】，{室内固定写“机位架于南墙正上方高位朝北斜俯瞰，完整呈现北侧主体、中央动线、左侧无门西墙与右侧东墙，南门位于机位正下方背后不入画，东西两侧墙严禁开门”；室外/庭院写“从南侧或东南高空斜俯瞰完整地形、北侧主体、东西边界与南向入口通道”}。四格结构、唯一入口方位、门窗、固定陈设、材质与世界坐标光向严格一致，纯空镜无人物或生物，8K超高清高定CG画质。"""

EXPLICIT_OUTDOOR_TYPE_RE = re.compile(
    r"类型\s*[:：]\s*(?:室外|户外|露天|自然环境|半开放|庭院|广场|街道|山林)"
)
EXPLICIT_INDOOR_TYPE_RE = re.compile(
    r"类型\s*[:：]\s*[^；。\n]*?(?:室内|殿内|房内|舱内|密室|地宫|牢房|死牢)"
)
COURTYARD_OVERRIDE_RE = re.compile(
    r"(?:经庭院|越庭院|俯全院|露天庭院|庭院平拍)"
)
OUTDOOR_CUE_RE = re.compile(
    r"(?:室外|户外|露天|大殿外|殿外|宫外|府外|城外|广场|校场|外长廊|长廊|庭院|院落|花园|御道|街道|街巷|山林|山谷|荒野|渡口|码头|竹林|城门外)"
)
INDOOR_CUE_RE = re.compile(
    r"(?:室内|殿内|大殿内|宫内|寝宫|寝殿|房内|客房|书房|书斋|大堂|正堂|偏殿|正殿|厅内|天牢|牢房|石室|密室|地牢|帐内|营帐|客栈|酒楼|茶楼|车厢|船舱|洞府)"
)
SIDE_DOOR_MENTION_RE = re.compile(r"(?:侧门|偏门|后门|角门|拱门|门口|门洞|入口|出口|窖口|通往|通道)")


def is_indoor_scene(prompt: str, name: str = "") -> bool:
    combined = f"{name}\n{prompt}"
    if EXPLICIT_OUTDOOR_TYPE_RE.search(prompt):
        return False
    if EXPLICIT_INDOOR_TYPE_RE.search(prompt):
        if COURTYARD_OVERRIDE_RE.search(prompt):
            return False
        return True
    if OUTDOOR_CUE_RE.search(name):
        return False
    if INDOOR_CUE_RE.search(combined) and not OUTDOOR_CUE_RE.search(prompt):
        return True
    return bool(re.search(r"(?:四壁|围墙内|高顶|殿门|房门|宫殿内|殿内)", prompt)) and not bool(
        OUTDOOR_CUE_RE.search(name)
    )


def has_south_north_axis(prompt: str) -> bool:
    return ("南" in prompt and "北" in prompt) and (
        bool(re.search(r"南(?:墙|向|侧|门|入口)", prompt))
        or bool(re.search(r"从南向北|自南(?:向|朝)北|位于南侧朝北|南侧朝北|南向北", prompt))
    )


def build_builtin_scene_layout(name: str, indoor: bool) -> str:
    front_label = f"{name}-正视（朝内）" if name else "正视（朝内）"
    lines = [
        "[5.四宫格多机位排版]",
        "一张横向场景设定图，等分为 2×2 四宫格，四幅都是同一三维空间的固定机位空镜。以场景档案定义的入口、空间主轴和固定地标为准。开放空间以主要通道的进入方向作为入口基准。",
        (
            f"左上【{front_label}】。从唯一入口内侧沿主轴向内平视，前景交代中轴动线，中景交代核心空间，远景正对深处主墙与主景，左右交代两侧立面。"
            if indoor
            else f"左上【{front_label}】。从入口或主通道沿主轴向内平视，前景交代通道和动线，中景交代核心空间，远景交代边界或地标。"
        ),
        (
            "右上【90°侧视】。机位与主轴垂直平拍侧墙立面，完整展示正前方侧墙陈设与空间进深，画面边缘仅可隐约带出深处主墙一角；正前方侧墙保持完整连贯，严禁在侧墙上开设入口门洞，切勿在此格强行塞入正门。"
            if indoor
            else "右上【90°侧视】。机位与主轴垂直平拍侧面立面或地形边界，展示侧面结构、进深和实际有的高差，不把主入口强行挪到侧边。"
        ),
        (
            "左下【180°反打（朝入口）】。从场景深处主景前沿主轴朝唯一入口反拍，正前清晰交代入口大门全貌，画面左右由机位自然换位，建筑、地标和通道的实际位置一致。"
            if indoor
            else "左下【180°反打（朝入口）】。从场景深处沿主轴朝入口反拍，画面左右由机位自然换位，建筑、地标和通道的实际位置一致。"
        ),
        (
            "右下【45°全局俯视】。机位架于入口墙正上方高位朝场景深处约 45° 斜俯瞰，完整呈现深处主墙、中央动线与左右两侧立面；唯一入口大门位于机位正下方背后不入画，左右两侧墙严禁开设额外门洞或通道口。"
            if indoor
            else "右下【45°全局俯视】。从入口一侧或东南高空约 45° 斜俯瞰，展示整体地形边界、核心结构、中轴动线与出入口方位，各区空间关系保持一致。"
        ),
        "四格沿用同一地点、同一时刻，唯一出入口方位、结构、尺度、陈设位置、材质、光源方向和天气严格一致，只变化机位。四格用细线分隔，各格左上角仅标注对应机位标签。全场为纯空镜，无人物、人体、剪影、镜面人影、人像照片、人形雕像、动物、可辨文字、标志和水印。",
    ]
    return "\n".join(lines)


def add_indoor_skeleton_guard(prompt: str, south_north: bool) -> str:
    if re.search(r"(?:严禁.*门|不开.*门|无门侧墙|唯一入口)", prompt):
        return prompt
    guard = (
        "全室仅南墙正中设唯一入口大门，与北侧主景沿中轴严格正对，东西两侧墙严禁开设额外门洞或通道口。"
        if south_north
        else "全室仅主入口所在墙面设唯一大门，与深处主景沿中轴严格正对，其余无门侧墙严禁开设额外门洞或通道口。"
    )
    m = re.search(r"(\[2[.．]\s*建筑骨架\][ \t]*[:：]?[^\n]*)", prompt)
    if not m:
        return prompt
    line = m.group(1)
    if line.endswith(("。", "！", "；")):
        new_line = line + guard
    else:
        new_line = line + "。" + guard
    return prompt[: m.start(1)] + new_line + prompt[m.end(1) :]


def mark_doorless_side_walls_in_section3(prompt: str) -> str:
    m = re.search(r"(\[3[.．]\s*五方十字坐标陈设\][ \t]*[:：]?[^\n]*)", prompt)
    if not m:
        return prompt
    line = m.group(1)

    def _annotate(match: re.Match[str]) -> str:
        label, body = match.group(1), match.group(2)
        if "无门" in label or SIDE_DOOR_MENTION_RE.search(body):
            return match.group(0)
        return f"{label}（无门）：{body}"

    new_line = re.sub(
        r"(③西向左侧立面区|④东向右侧立面区)\s*[:：]([^；。]*)",
        _annotate,
        line,
    )
    if new_line == line:
        return prompt
    return prompt[: m.start(1)] + new_line + prompt[m.end(1) :]


def rewrite_custom_four_grid_section(sec5: str, indoor: bool, south_north: bool) -> str:
    if (
        "严禁在侧墙上开设入口门洞" in sec5
        or "唯一入口大门位于机位正下方背后不入画" in sec5
        or "南门位于机位正下方背后不入画" in sec5
    ):
        return sec5
    updated = sec5

    # 1. Fix 右上格【90°侧视】
    m_side = re.search(r"(右上(?:格(?:标注)?)?【90°侧视】[^。；]*[。；])", updated)
    if m_side:
        sent = m_side.group(1)
        if "严禁出现门洞" not in sent and "不把" not in sent:
            # Match patterns like: ，画面左接南门、右接龙榻。 / ，左连接南向入口、右连接北侧高台。 / ，左接南仪门，右接北检阅台。
            pair_pat = re.compile(
                r"[，,]\s*(?:画面)?左(?:侧|边)?(?:连?接|连|临)[^，,。；、]*?[，,、]\s*右(?:侧|边)?(?:连?接|连|临)([^，,。；]+)"
            )
            m_pair = pair_pat.search(sent)
            if m_pair:
                right_target = m_pair.group(1).strip()
                if indoor:
                    wall_note = (
                        f"，画面右缘仅隐约带出{right_target}一角，正前方西墙完整连贯、严禁出现门洞或入口"
                        if south_north
                        else f"，画面右缘仅隐约带出{right_target}一角，正前方侧墙完整连贯、严禁出现门洞或入口"
                    )
                else:
                    wall_note = f"，画面右缘带出{right_target}一角，不把南向入口或正门强行挪到西侧边界"
                new_sent = sent[: m_pair.start()] + wall_note + sent[m_pair.end() :]
                updated = updated[: m_side.start(1)] + new_sent + updated[m_side.end(1) :]
            elif indoor and re.search(r"南门|南向入口|入口|正门", sent):
                # Fallback if phrasing mentions door without the exact pair pattern
                cleaned = re.sub(
                    r"[，,]\s*(?:画面)?左(?:侧|边)?(?:连?接|连|见)[^，,。；]*(?:门|入口)[^，,。；]*",
                    "",
                    sent,
                )
                end_punct = cleaned[-1]
                cleaned = cleaned[:-1] + "，正前方侧墙完整连贯、严禁出现门洞或入口" + end_punct
                updated = updated[: m_side.start(1)] + cleaned + updated[m_side.end(1) :]

    # 2. Fix 右下格【45°全局俯视】
    m_over = re.search(r"(右下(?:格(?:标注)?)?【45°全局俯视】[^。；]*[。；])", updated)
    if m_over and indoor:
        sent = m_over.group(1)
        end_punct = sent[-1]
        if "背后不入画" not in sent and "严禁开门" not in sent and "严禁开设额外门洞" not in sent:
            if re.search(r"剖顶|剖切|剖面", sent):
                new_sent = sent[:-1] + "，东西两侧墙严禁开设额外门洞" + end_punct
            elif south_north:
                new_sent = (
                    "右下格标注【45°全局俯视】，机位架于南墙正上方高位朝北斜俯瞰，"
                    "完整呈现北侧主景、中央动线、左侧无门西墙与右侧东墙，"
                    "南门位于机位正下方背后不入画，东西两侧墙严禁开门" + end_punct
                )
            else:
                new_sent = (
                    "右下格标注【45°全局俯视】，机位架于入口墙正上方高位朝深处斜俯瞰，"
                    "完整呈现深处主景、中央动线与左右两侧立面，"
                    "唯一入口大门位于机位正下方背后不入画，左右两侧墙严禁开门" + end_punct
                )
            updated = updated[: m_over.start(1)] + new_sent + updated[m_over.end(1) :]

    return updated


def fix_scene_prompt(prompt: str, name: str = "") -> Tuple[str, str]:
    """Return (new_prompt, reason). reason == '' means unchanged."""
    if not prompt or "[5.四宫格多机位排版]" not in prompt:
        return prompt, ""

    indoor = is_indoor_scene(prompt, name)
    south_north = has_south_north_axis(prompt)

    # Family 1: Built-in suffix generated by old scriptVideoAssetImagePrompt
    if (
        "机位从正视画面的左侧朝右平拍，视线与主轴垂直" in prompt
        or "从入口一侧的斜上方约 45° 俯看，展示整体边界、核心结构、出入口和完整动线" in prompt
    ):
        head = prompt.split("[5.四宫格多机位排版]", 1)[0].rstrip()
        if indoor:
            head = add_indoor_skeleton_guard(head, south_north)
            head = mark_doorless_side_walls_in_section3(head)
        new_prompt = head + "\n\n" + build_builtin_scene_layout(name, indoor)
        if new_prompt != prompt:
            return new_prompt, f"builtin-{'indoor' if indoor else 'outdoor'}"
        return prompt, ""

    # Family 2: Custom template (`新版通用` style)
    idx = prompt.find("[5.四宫格多机位排版]")
    head = prompt[:idx]
    sec5 = prompt[idx:]

    new_head = head
    if indoor:
        new_head = add_indoor_skeleton_guard(new_head, south_north)
        new_head = mark_doorless_side_walls_in_section3(new_head)
    new_sec5 = rewrite_custom_four_grid_section(sec5, indoor, south_north)

    new_prompt = new_head + new_sec5
    if new_prompt != prompt:
        return new_prompt, f"custom-{'indoor' if indoor else 'outdoor'}"
    return prompt, ""


def fix_custom_template_content(content: str) -> Tuple[str, bool]:
    if "### 4. 场景模板" not in content:
        return content, False
    if "南门位于机位正下方背后不入画" in content and "严禁在 90° 侧视中出现南门" in content:
        return content, False

    pattern = re.compile(
        r"### 4\. 场景模板（`kind: \"scene\"`）[\s\S]*?(?=\n---\n|\n### 5\.|\Z)"
    )
    m = pattern.search(content)
    if not m:
        return content, False
    old_block = m.group(0)
    if "左连接南向入口" not in old_block and "清晰呈现北、南、东、西及中央区域" not in old_block and "左接南门" not in old_block:
        return content, False
    new_content = content[: m.start()] + NEW_CUSTOM_SCENE_SECTION + "\n" + content[m.end() :]
    return new_content, new_content != content


def create_hot_backup(db_path: str) -> str:
    ts = datetime.datetime.now().strftime("%Y%m%d-%H%M%S")
    backup_path = f"{db_path}.bak-{ts}"
    src = sqlite3.connect(db_path, timeout=15.0)
    src.execute("PRAGMA busy_timeout = 10000")
    src.execute("PRAGMA query_only = ON")
    dst = sqlite3.connect(backup_path)
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return backup_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Fix scene four-grid prompts in workspace.sqlite3 (Plan A).")
    parser.add_argument("--db", required=True, help="Path to workspace.sqlite3")
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dry-run", action="store_true", help="Preview changes without modifying DB")
    mode.add_argument("--apply", action="store_true", help="Create hot backup and apply changes")
    parser.add_argument("--project", action="append", default=[], help="Optional project title or id filter (repeatable)")
    parser.add_argument("--verbose", action="store_true", help="Print before/after section [5] for each changed scene")
    args = parser.parse_args()

    db_path = os.path.abspath(args.db)
    if not os.path.isfile(db_path):
        print(f"ERROR: DB file not found: {db_path}", file=sys.stderr)
        return 1

    if args.apply:
        backup_path = create_hot_backup(db_path)
        print(f"[BACKUP] Created SQLite hot backup: {backup_path}")
        conn = sqlite3.connect(db_path, timeout=15.0)
        conn.execute("PRAGMA busy_timeout = 10000")
    else:
        conn = sqlite3.connect(db_path, timeout=15.0)
        conn.execute("PRAGMA busy_timeout = 10000")
        conn.execute("PRAGMA query_only = ON")
    cur = conn.cursor()

    # 1. Inspect / update custom asset extraction templates
    template_updates = []
    tables = {row[0] for row in cur.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "asset_extraction_templates" in tables:
        tcols = {row[1] for row in cur.execute("PRAGMA table_info(asset_extraction_templates)")}
        owner_sel = "owner_username" if "owner_username" in tcols else "NULL"
        for tid, tname, owner, content in cur.execute(
            f"SELECT id, name, {owner_sel}, content FROM asset_extraction_templates"
        ):
            new_content, changed = fix_custom_template_content(content or "")
            if changed:
                template_updates.append((tid, tname, new_content))
                owner_tag = f" owner={owner}" if owner else ""
                print(f"[TEMPLATE] {'UPDATE' if args.apply else 'WOULD UPDATE'} {tid} ({tname}){owner_tag}")

    # 2. Inspect / update scene assets in projects
    project_updates = []
    total_scenes = 0
    changed_scenes = 0
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")
    pcols = {row[1] for row in cur.execute("PRAGMA table_info(projects)")}
    p_owner_sel = "owner_username" if "owner_username" in pcols else "NULL"

    for pid, title, revision, owner, assets_json in cur.execute(
        f"SELECT id, title, revision, {p_owner_sel}, assets FROM projects"
    ):
        if args.project and pid not in args.project and title not in args.project:
            continue
        assets = json.loads(assets_json or "[]")
        project_changed = 0
        for asset in assets:
            if asset.get("kind") != "scene":
                continue
            total_scenes += 1
            old_prompt = asset.get("imagePrompt") or ""
            name = asset.get("name") or ""
            new_prompt, reason = fix_scene_prompt(old_prompt, name)
            if reason:
                changed_scenes += 1
                project_changed += 1
                asset["imagePrompt"] = new_prompt
                owner_tag = f"[{owner}] " if owner else ""
                print(f"  [SCENE] {owner_tag}{title} :: {name} ({reason})")
                if args.verbose:
                    old5 = old_prompt[old_prompt.find("[5."):]
                    new5 = new_prompt[new_prompt.find("[5."):]
                    print(f"    BEFORE [5]: {old5[:260]}")
                    print(f"    AFTER  [5]: {new5[:320]}")
        if project_changed:
            project_updates.append((pid, title, int(revision or 0) + 1, json.dumps(assets, ensure_ascii=False)))

    if args.apply and (template_updates or project_updates):
        with conn:
            for tid, _tname, new_content in template_updates:
                conn.execute(
                    "UPDATE asset_extraction_templates SET content = ?, updated_at = ? WHERE id = ?",
                    (new_content, now_iso, tid),
                )
            for pid, _title, new_rev, new_assets_json in project_updates:
                conn.execute(
                    "UPDATE projects SET assets = ?, revision = ? WHERE id = ?",
                    (new_assets_json, new_rev, pid),
                )
        print(
            f"[DONE] Applied updates: templates={len(template_updates)}, "
            f"projects={len(project_updates)}, scenes={changed_scenes}/{total_scenes}"
        )
    else:
        print(
            f"[SUMMARY] Mode={'APPLY' if args.apply else 'DRY-RUN'}: "
            f"templates={len(template_updates)}, projects={len(project_updates)}, "
            f"scenes={changed_scenes}/{total_scenes}"
        )

    conn.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
