"""Prompt builders and JSON output schemas for V3.0 Neon High workflow agents."""
from __future__ import annotations

SKILL_PATH = "/Users/jiwen/Documents/my/drama-plus/.agents/skills/video-gen-custody/SKILL.md"

DIRECTOR_SCHEMA = {
    "type": "object",
    "required": ["ok", "patchPath", "wavePlan", "dialogueRewrites", "summary"],
    "properties": {
        "ok": {"type": "boolean"},
        "patchPath": {"type": "string"},
        "dialogueRewrites": {"type": "integer"},
        "summary": {"type": "string"},
        "wavePlan": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["cardId", "cardIndex", "wave", "dependsOnCardIds"],
                "properties": {
                    "cardId": {"type": "string"},
                    "cardIndex": {"type": "integer"},
                    "wave": {"type": "integer"},
                    "dependsOnCardIds": {"type": "array", "items": {"type": "string"}},
                    "needsTailAuditFrom": {"type": ["string", "null"]},
                    "needsStyleAuditFrom": {"type": ["string", "null"]},
                    "styleShot": {"type": ["integer", "null"]},
                    "reason": {"type": "string"},
                },
            },
        },
    },
}

CRITIC_SCHEMA = {
    "type": "object",
    "required": ["passed", "criticPath", "blockerCount", "blockers", "summary"],
    "properties": {
        "passed": {"type": "boolean"},
        "criticPath": {"type": "string"},
        "blockerCount": {"type": "integer"},
        "blockers": {"type": "array", "items": {"type": "string"}},
        "summary": {"type": "string"},
    },
}

FRAME_AUDIT_SCHEMA = {
    "type": "object",
    "required": ["cardId", "tailOff", "styleOff", "reason"],
    "properties": {
        "cardId": {"type": "string"},
        "tailOff": {"type": "boolean"},
        # Candidate number (#1..#6) on the tail sheet; seconds/source are derived from it.
        "tailIndex": {"type": ["integer", "null"]},
        "tailSourceCardId": {"type": ["string", "null"]},
        "tailSec": {"type": ["number", "null"]},
        "styleOff": {"type": "boolean"},
        "styleShot": {"type": ["integer", "null"]},
        # Candidate number (#1..#6) on the style sheet; seconds/source are derived from it.
        "styleIndex": {"type": ["integer", "null"]},
        "styleSourceCardId": {"type": ["string", "null"]},
        "styleSec": {"type": ["number", "null"]},
        "reason": {"type": "string"},
    },
}


def build_director_prompt(
    ep_num: int,
    work_dir: str,
    pending_card_ids: list[str],
    ready_card_ids: list[str],
) -> str:
    return f"""你是《族谱》第 {ep_num} 集的满血 Neon High 导演精修专家（Pass 1）。严禁跳过任何规范，请严格按步骤完成：

1. **完整阅读必读文件**（使用 `read_file`）：
   - 完整导演手艺规范：`{SKILL_PATH}`（必须通读，不得跳节）
   - 本集精修包：`{work_dir}/episode-pack.md`
   - 0-Token 体检报告：`{work_dir}/preflight.json`
   - 台词逐句清点表：`{work_dir}/dialogue-checklist.json`
   - 仅当需要查询资产精确名称时读取 `{work_dir}/raw-episode.json` 中 `assets` 字段。

2. **严格只修未完成分段**（防重抽铁律）：
   - 本集**待精修分段 cardIds**：`{pending_card_ids}`
   - 本集**已完成/受保护分段 cardIds（只读参照，严禁放入 patch.cards 修改）**：`{ready_card_ids}`
   - 若某待修分段是衔接已完成分段，请阅读已完成分段正文保持连戏一致，但绝不改动已完成分段。

3. **必须落地的全部核心质量标准**：
   - **资产与硬门禁**：0 个未解析 `@资产`、0 个 `@资产｜` 漏空格、去净非打斗段头 `汗渍/血渍`、清理段头挂了但正文 0 出场的幽灵资产、去掉 `（待填）` 与音效弯引号；**注意 Seedance 2.5 参考图上限是 30 张，严禁为凑 9 张误删正常出场资产！**
   - **台词 100% 盲听顺耳**：逐句检查 `dialogue-checklist.json` 里属于待修分段的每一句台词，把晦涩、文言残句、缺主语、拗口行业黑话、口水断句全部改成自然顺耳的口语短句（不改核心剧情与人物立意），且在 `signoffs` 里 **100% 全量签核每一条 `id`**（`PASS` 或 `REWRITE` 含 `before`/`after`/`reason`；已完成分段的台词若不修改也请标 `PASS` 并备注"已完成段只读"以保证全覆盖）。
   - **防段尾突兀 & 防镜内抢口**：每段末句台词结束时间与末镜结束时间必须 **≥ 0.5s**；同时若末句台词落在倒数第二镜、后面还有无台词收尾镜，该句所在镜头内也须留足 **≥ 0.5s** 气口（或明确气口衔接），杜绝"话音撞切镜"。
   - **方位/门/光影防漂移**：核对人物室内外站位、朝向、日夜光线与天气锚点，杜绝白天洞外被误染成夜景或门内外穿帮。

4. **落盘与自检**：
   - 将完整补丁写入 `{work_dir}/director-patch.json`（严格匹配 `DirectorPatchFile` 结构：`projectId`, `episodeId`, `expectedEpisodeRevision`, `cards: [{{cardId, prompt}}]`, `signoffs: [{{id, verdict, before?, after?, reason?}}]`）。
   - 运行命令自检：`pnpm --dir backend exec tsx ../.agents/skills/video-gen-custody/scripts/cli.ts gate --work-dir {work_dir}`
   - 必须修复到 **`passed: true` 且 `errorCount: 0`**（若有任何 error 立即改完重跑 gate）。

5. **编排波次依赖 `wavePlan`**（供本地 0-Token 调度器按段精准解锁发片）：
   - 仅列出 `pending_card_ids` 中的每一段：
     - `wave: 1`（`dependsOnCardIds: []`）：首段、切换全新大场景、或不需要等上一段成片就能直接并发开抽的段；
     - 若某待修段依赖**同集已完成段**（在 `ready_card_ids` 中）的尾帧/风格参考：也标记 `wave: 2` 且 `dependsOnCardIds` 填该已完成 `cardId`（调度器发现它已 `ready` 会立刻切图审帧锁帧发片！）；
     - `wave: 2`（或 `3`）：同场连续镜头、需要等前面某段出片后做 2×3 实景审帧锁定尾帧（`needsTailAuditFrom`）或跨段风格光影参考（`needsStyleAuditFrom` + `styleShot: 1`）的段。
   - **严禁你自己调用 `apply` 或 `submit`**（写回与发片由外层工作流在盲听复核通过后统一执行）。

完成后调用 `finish` 返回结构化结果。
"""


def build_critic_prompt(ep_num: int, work_dir: str, pending_card_ids: list[str]) -> str:
    return f"""你是《族谱》第 {ep_num} 集的独立「盲听挑刺官」（Pass 2 Blind Listener Critic）。
你**刻意不看**导演精修过程，只以第一次听广播剧的普通观众视角严苛挑刺！

1. 请使用 `read_file` 阅读以下 3 个文件：
   - 改后纯台词广播剧稿：`{work_dir}/radio-play-after.md`
   - 逐句改写对比表：`{work_dir}/dialogue-diff.md`
   - 6 重硬门禁报告：`{work_dir}/gate-report.json`

2. 重点只审待修分段 `{pending_card_ids}` 的每一句台词（已完成段跳过）：
   - **盲听即懂**：有没有不看画面听不懂的词、拗口生造词、古文半吊子、缺主语/缺宾语的残句？
   - **顺口好念**：念出来卡不卡壳、节奏是否像真实短剧对话？
   - **收尾与气口**：每段最后一句台词结束后留白是否充足（≥ 0.5s），是否存在镜内话音贴边（< 0.4s）显得收束突兀？
   - **剧情连贯**：前后段情绪、称呼、因果衔接是否自然无断层？

3. 将审阅结果写入 `{work_dir}/critic-review.json`：
   ```json
   {{
     "verdict": "PASS",
     "passed": true,
     "issues": [],
     "blockers": [],
     "suggestions": []
   }}
   ```
   - 只要发现**明确影响听感/理解/收尾突兀的硬伤**，必须把 `verdict` 设为 `"FAIL"`、`passed` 设为 `false`，并在 `blockers` 写出具体 `[第X段 镜Y] 原句 -> 建议改法 + 原因`（切忌鸡蛋里挑骨头，只拦真正影响成品观感的问题）。
   - 最后调用 `finish` 返回结果。
"""


def build_director_fix_prompt(ep_num: int, work_dir: str, blockers: list[str]) -> str:
    joined = "\n".join(f"- {b}" for b in blockers)
    return f"""第 {ep_num} 集独立盲听官（Pass 2）提出以下必须修复的硬伤：
{joined}

请立即定向修改 `{work_dir}/director-patch.json`（同步更新对应 `signoffs`），然后重跑：
`pnpm --dir backend exec tsx ../.agents/skills/video-gen-custody/scripts/cli.ts gate --work-dir {work_dir}`
确保 `passed: true, errorCount: 0`（同时更新 `radio-play-after.md` 与 `dialogue-diff.md`）。严禁调用 `apply` 或 `submit`。完成后调用 `finish` 返回最新的 `wavePlan` 与摘要。
"""


def build_frame_audit_prompt(
    ep_num: int,
    target_card_id: str,
    target_card_index: int,
    target_prompt: str,
    tail_sheet_path: str | None,
    tail_manifest_json: str | None,
    style_sheet_path: str | None,
    style_manifest_json: str | None,
) -> str:
    parts = [
        f"你是《族谱》第 {ep_num} 集第 {target_card_index} 段（`{target_card_id}`）的实景审帧专家（满血 Neon High）。",
        "请用 `read_file` 真实查看以下 2×3 接触表图片，结合目标段首镜与全段提示词，决定最稳妥的「尾帧锁定」与「风格光影参考」配置：",
        "",
        "## 核心审帧铁律",
        "1. **只能从候选里选**：接触表每格左上角印有 `#编号`。开启锁定时必须填 `tailIndex` / `styleIndex`（即候选清单里的 `index`），秒数与来源段由调度器按编号自动反查。禁止自己编造秒数，禁止填 `0` 或 `0.00` 秒；不在候选清单里的选择会被直接丢弃并按不垫处理。",
        "2. **尾帧锁定（tail）**：仅当目标段首镜与上段末镜为【同场同景直接续接】且接触表中有构图清晰、无运动糊脸、无转场黑屏、人物未闭眼/大张嘴的帧时才锁定；切场、切大景别、或人物/光线/站位与首镜冲突，坚决 `tailOff: true`。",
        "3. **风格参考（style）只借光线影调，选帧顺序**：",
        "   - 最优先：人物最少、环境最完整的全景/大中景（建筑空间、日光方向与色温一目了然）；候选来自同场多段时，在所有段里挑这样的一张；",
        "   - 其次：出场人物、站位、朝向、服饰都与目标段一致的清晰中景；",
        "   - 不选：过肩前景、强方向双人/多人对峙中近景、含目标段不出场的显眼人物、闭眼/大张嘴/运动模糊/穿帮帧；",
        "   - 绝不从暗洞/室内/夜戏画面取参考给明亮白天室外段；全部候选都不合格时 `styleOff: true`（宁可不垫）。",
        "4. 在 `reason` 里写明所选编号的画面：景别、画面里有哪些人、为什么合格（或为什么全部不垫）。",
        "",
    ]
    if tail_sheet_path:
        parts.append(f"## 尾帧候选接触表（请 `read_file` 看图）\n- 图片：`{tail_sheet_path}`\n- 候选时间戳清单：\n```json\n{tail_manifest_json}\n```\n")
    else:
        parts.append("## 尾帧候选\n- 本段无需尾帧锁定，请设 `tailOff: true`。\n")

    if style_sheet_path:
        parts.append(f"## 风格光影候选接触表（请 `read_file` 看图）\n- 图片：`{style_sheet_path}`\n- 候选时间戳清单：\n```json\n{style_manifest_json}\n```\n")
    else:
        parts.append("## 风格光影候选\n- 本段无需额外风格锁定，请设 `styleOff: true`。\n")

    parts.append(f"## 目标段完整提示词（第 {target_card_index} 段 · {target_card_id}）\n```text\n{target_prompt[:3800]}\n```\n")
    parts.append("看图后直接调用 `finish` 返回 JSON 决策（不要自己调用 `lock-frame` 或 `submit`，由调度器立即执行）。")
    return "\n".join(parts)
