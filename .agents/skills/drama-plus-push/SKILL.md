---
name: drama-plus-push
title: 小李短剧万能推送器（只改格式、不动内容）
description: 将你在任意对话、任意文档或任意其他 Skill 中已经写好的剧本、资产（人物/场景/道具/生物）或分镜，无损转换为小李短剧（drama-plus）标准 drama-pack-v1 格式并一键直推到「04 剧本转视频」。严禁擅自改写、删减或润色用户创作内容，只做格式适配与推送；支持 Antigravity、Codex、Claude Code、Cursor 等所有具备命令行能力的 Agent。凡用户说“推到小李短剧 / 上传到小李短剧 / 导入剧本/资产/分镜到小李短剧”时立即启用。
---

# 小李短剧万能推送器（drama-plus-push）

本 Skill 让你**无需在网页选套装、无需更换自己习惯的创作方式**：平时随便怎么和 AI 聊剧本、聊人设、聊分镜（用你自己的提示词、第三方 Skill、或直接丢 Word/TXT 稿子都行），聊满意后只要说一句 **「推到小李短剧」**，本 Skill 负责把内容无损转换成小李短剧认识的格式并直接推送到「04 剧本转视频」。

> 必读参考：[references/format-adapter.md](./references/format-adapter.md)（剧本 / 资产 / 分镜三种输入到 `drama-pack-v1` 的最小无损转换规范）

---

## 四条不可违背的铁律

1. **零内容篡改（只改壳、不动肉）**：
   - 严禁擅自改写剧情、删减台词、压缩情绪、替换角色性格或篡改镜头创意！
   - 只能做**结构化格式适配**（补齐集标题、场头、对白标记、资产四分类、分镜段时长与 `@资产名` 绑定），确保小李短剧系统能够准确解析。
2. **严格按现有内容判定推送类型，严禁擅自跨阶段捏造**：
   - **聊的是剧本 → 只推剧本**（`episodes[*].script`，`segments` 必须为空数组 `[]`），绝不擅自把剧本私自改成资产或分镜！
   - **聊的是资产 → 只推资产**（`assets`，`episodes` 为 `[]`），绝不擅自捏造剧本或分镜！
   - **聊的是分镜 → 只推分镜**（`episodes[*].segments`；若目标项目尚不存在或缺少对应资产，仅可把分镜中实际出镜的资产建档一并写入 `assets` 并提前告知用户）。
   - **同时聊出了多项（如剧本+资产）** → 只把已定稿的对应部分合包推送。
   - **判别特征**：
     - 仅有场次、动作描写、人物对话/旁白，**无**景别/运镜/秒数切片（如 `0–5s`、`[镜头1]`、特写/拉镜） = **剧本**；
     - 角色/场景/道具/生物设定或生图提示词清单 = **资产**；
     - 含逐镜编号、秒数时间轴、景别运镜与视频画面提示词 = **分镜**。
3. **仅推送「04 剧本转视频」项目数据，绝不修改线上规则库**：
   - 严禁执行 `push-skill` 或改动线上短剧工坊的 Skill；只使用 `projects` / `list-styles` / `pull-project` / `push-pack` 与「04 剧本转视频」交互。
4. **遇不确定必先发问，推前一句话复核（严禁自行脑补）**：
   - 先运行 `node "<本Skill目录>/scripts/drama-bridge.mjs" projects` 查看账号下已有项目；
   - **只要存在以下任何一项不确定，必须先用简短大白话一次性问清楚，严禁猜着推**：
     - **推哪一类不确定**（例如文本既像剧本又带零散镜头描述，或对话里同时聊了剧本、人设和分镜）→ 问清到底推哪几项；
     - **推哪一版/哪几集不确定**（例如聊天中改过好几稿，或没标明第几集）→ 问清以哪一版为准、对应第几集；
     - **目标项目不确定**（新建叫什么剧名、选什么画风，还是增量推入已有哪个项目）→ 列出已有项目名让用户选或确认新建；
     - **资产对齐不确定**（推分镜时出现项目里没有的新角色/新场景名，或和已有资产名近似）→ 问清是映射到已有资产，还是顺带建档成新资产。
   - 推送前统一用 **1 句话**确认「内容类型 + 集数范围 + 目标项目」：
     - **没建项目时**：*“确认一下：本次只推送【第 1–3 集剧本】（不动内容、不生成分镜），并帮你自动新建项目《剧名》，确认我就直接推送？”*（支持 `--create-project` 自动建项目，无需用户先去网页手动建）
     - **已有项目时**：*“确认一下：本次只推送【第 1 集分镜（6 段）】，增量导入已有项目《剧名》（保留已有资产图和配音），确认我就推？”*
   - 用户回复确认（或在发起指令时已明确同时指明全部关键项）后再执行 `push-pack`。

---

## 桥接脚本定位与凭证检查

本 Skill 自带零依赖纯 Node 单文件桥接器：`scripts/drama-bridge.mjs`（仅需 Node.js ≥ 20，无需安装任何 npm 包或 Python）。

执行命令前先确认本 Skill 目录路径（例如 `$SKILL_DIR`，通常是 `~/.agents/skills/drama-plus-push`、`~/.codex/skills/drama-plus-push` 或 `.agents/skills/drama-plus-push`）：

```bash
# 1. 验证连接与列出账号下的已有短剧项目（会自动读取 <本Skill目录>/.drama-bridge.json 或当前目录凭证）
node "$SKILL_DIR/scripts/drama-bridge.mjs" projects

# 2. 若提示尚未绑定站点，让用户到小李短剧「03 短剧工坊」点「安装万能推送 Skill」复制绑定码执行一次：
node "$SKILL_DIR/scripts/drama-bridge.mjs" bind --server "https://shuiqing.tech" --code "<15分钟一次性绑定码>" --no-sync
```

> 若希望绑定凭证全局随本 Skill 生效，请在 `$SKILL_DIR` 目录下执行一次 `bind`（凭证自动存入 `$SKILL_DIR/.drama-bridge.json`，以后在电脑任意文件夹都能直接推）。

---

## 按用户要推的内容类型执行对应流程

### 场景 A：推送【剧本】（用户在聊天中或本地文件里已写好剧本）
1. 阅读 [references/format-adapter.md](./references/format-adapter.md) 的「剧本格式适配」部分。
2. 将用户已定稿的剧本**逐字保留剧情与台词**，仅整理成 `drama-pack-v1` JSON（`episodes[*].script` 使用标准集头、`场次/场景/人物` 场头与 `△角色：` 对白标记），写入临时文件（如 `./drama_push_tmp/stage1_script.drama-pack.json`）。
3. 推送到小李短剧：
   ```bash
   # 新建项目并推送（可选 --style "仿真人韩系" 锁定画风，先用 list-styles 查看站点可用画风）
   node "$SKILL_DIR/scripts/drama-bridge.mjs" push-pack --pack "./drama_push_tmp/stage1_script.drama-pack.json" --create-project "<剧名>"

   # 或增量推入已有项目（保留已有资产、图片、配音和视频）
   node "$SKILL_DIR/scripts/drama-bridge.mjs" push-pack --pack "./drama_push_tmp/stage1_script.drama-pack.json" --project "<项目ID或剧名>"
   ```

### 场景 B：推送【资产】（人物 / 场景 / 道具 / 生物清单与生图词）
1. 阅读 [references/format-adapter.md](./references/format-adapter.md) 的「资产格式适配」部分。
2. **保留用户原始人设、服化道与场景描述**，仅整理为 `drama-pack-v1` JSON 的 `assets` 数组（`kind`: `character` / `scene` / `prop` / `creature`，群众设 `isCrowd: true`，补齐 `imagePrompt`、`sourceEpisodes` 等字段）。
3. 使用 `push-pack --project "<项目ID或剧名>"`（或 `--create-project`）无损增量推入项目资产库（绝不覆盖已生成的参考图和角色音频）。

### 场景 C：推送【分镜】（镜头脚本 / 视频提示词）
1. **必做前置：拉取目标项目真实资产白名单**（防止推上去 `@资产` 匹配不上）：
   ```bash
   node "$SKILL_DIR/scripts/drama-bridge.mjs" pull-project --project "<项目ID或剧名>" --out "./drama_push_tmp/project_snapshot.json"
   ```
2. 阅读 `project_snapshot.json` 里的 `assets[*].name` 列表和 [references/format-adapter.md](./references/format-adapter.md) 的「分镜格式适配」部分：
   - **不动用户的镜头创意、情绪与台词**，仅把分镜里的角色/场景/道具引用对齐到项目真实 `@资产名`（若有项目里不存在的新资产，先如实告知用户并在同包 `assets` 中顺带建档）；
   - 确保每段时长 `duration` 为 `4–30` 秒整数（单段严禁超过 `30` 秒）；
   - 设置 `preservePromptFormat: true`，完整保留用户原本的分镜正文格式写入 `episodes[*].segments[*]`。
3. 执行 `push-pack --project "<项目ID或剧名>"` 推入「04 剧本转视频」，推送完成后汇报导入摘要（新增/更新了几集、几段分镜、几项资产）并提醒用户去网页「04 剧本转视频」查看验收。

### 场景 D：一次性同时推送【剧本 + 资产 + 分镜】
- `drama-pack-v1` 天然支持在同一个 JSON 文件里同时包含 `assets` 和 `episodes`（含 `script` 与 `segments`），直接合并成一个包调用一次 `push-pack` 即可完成全套无损导入！
