---
trigger: model_decision
description: 当用户要求执行短剧三段式创作（小说转剧本、剧本提资产、转分镜），或在对话中纠正产出、总结经验、要求优化或新增短剧创作 Skill 时触发。
---

# 短剧三段式 Skill 调优与面板双向同步规范

本项目的创作类 Skill 按阶段存放在以下三个分类目录（已在 `.agents/skills.json` 注册，文件夹即分类）：
- `01 小说转剧本`：`.agents/skills/01-script/<skill-id>/`
- `02 剧本提资产`：`.agents/skills/02-assets/<skill-id>/`
- `03 转分镜`：`.agents/skills/03-storyboard/<skill-id>/`
- **整套组合预设注册表**：`.agents/skills/suites.json`（定义如「疯子高燃 · 全套」「小苏记唯美 · 全套」「韩系电影感 · 全套」及用户自定义混搭套装。当用户指定“用某某全套预设”时，直接读取 `suites.json` 获取三步对应的 Skill ID）。
- **固定小说原著存放目录**：`data/agy-studio/novels/`（用户在网页端「导入小说」上传的所有 `.txt / .md` 小说均固定存放在此目录。**当用户要求转剧本而未附带具体路径时，自动到 `data/agy-studio/novels/` 中按书名或最新上传时间匹配读取小说文件，无需再追问路径**）。

## 一、严禁改动原包文件 & 最高优先级读取铁律

1. **严禁篡改第三方原包内容**：任何外部导入或拆分的 Skill 目录内的 `SKILL.md`、`references/*`、`custom/*` 原文严禁擅自删改重写；自定义卡片名称（`title`）、简介（`summary`）与调优条目一律存放在同目录旁挂的 `TUNING.md` 中。
2. 在读取任何创作 Skill 的 `SKILL.md` 时，**必须同时读取同目录下的 `TUNING.md`**（若存在）。
2. `TUNING.md` 中所有勾选启用的条目（`- [x] ...`）代表用户与过往实战沉淀的**最高优先级覆盖规则**，若与原包 `SKILL.md` 或 `references/` 默认规则冲突，一律以 `TUNING.md` 中 `- [x]` 条目为准；未勾选条目（`- [ ] ...`）代表用户在网页端临时停用，跳过不执行。
3. **无自带脚本的外部新 Skill → 生成时一步到位直出标准结构（零侵入原包 · 严禁二次消耗 Token 转换）**：
   动笔生成前同时加载外部 Skill（管创作内核：戏剧结构、审美构图、镜头光影与提示词文风）与 `drama-plus-bridge`（管落盘结构）。**必须在第一遍生成时就直接按目标结构与真实 `@资产白名单` 写出，严禁先按原包自由 Markdown 生成一遍再调大模型二次返工转换**；全部写盘后仅由 `drama-plus-bridge` 的 **0-Token 本地脚本**做毫秒级门禁校验与 `.drama-pack.json` 组装：
   - **01 转剧本新 Skill**：按该 Skill 的戏剧/台词法则改编剧情，但在落盘 `data/agy-studio/<剧名>/epNNN.md` 时外层统一采用小李短剧可分集解析的 `第N集：标题` + `**场次**：N-01` 结构，调用 `pack-stage1` 打包；
   - **02 提资产新 Skill**：若该 Skill 自带拼版构图（如八格定妆、五色色卡板），写入 `assets-raw/batch_NN.json` 的 `fullImagePrompt` 字段（原样保留其构图，不重复套三视图壳）；若只输出纯外观描述，则写入 `visualDescription`（由 `pack-stage2` 自动套 0.618 三视图），统一过防 400 门禁与试音词打包；
   - **03 转分镜新 Skill**：100% 保留该 Skill 自己的分镜提示词写法（七段式、三类分块或任意格式，`pack-stage3` 自动标记 `preservePromptFormat: true` 防止站内篡改排版），**唯一外层对齐动作**是将包内占位符（如 `@CHR-角色` / `<node>` / `参考资产：`）替换为 `pull-project` 拉取的真实项目白名单 `@资产原名` 并填入 `assetNames`，写入 `storyboard-out/episodes/epNNN.json` 后调用 `pack-stage3` 自动做白名单校验与合并打包。

## 二、对话聊完后自动沉淀写回对应 Skill（与网页面板实时互通）

当用户在聊天中确认了新的创作要求、纠正了比例/油光/穿帮/光影/台词问题、或表示“以后按这个来 / 记进某某 Skill”时，**无需改乱原包底层几十份参考文件**，按以下步骤自动写回：

1. **写入单步撤销备份 `.backup.json`（与网页面板「↺ 撤回上次改动」完全互通）**：
   在修改目标 Skill 的 `TUNING.md`（或其他文档）前，先将该文件修改前的原文写入同目录 `.backup.json`：
   ```json
   {
     "savedAt": "ISO时间戳",
     "files": {
       "TUNING.md": "<修改前的完整文本>"
     }
   }
   ```
2. **更新 `TUNING.md`**：
   将与用户沟通确认的经验提炼为简明、可执行的一句话硬约束，以 `- [x] [Agy 对话沉淀] <规则内容>` 插入该 Skill 目录下的 `TUNING.md` 列表顶部（保留原有条目）。
3. **若用户要求新建或派生一个新 Skill**：
   直接按归属阶段创建在 `.agents/skills/01-script/<new-id>/`、`02-assets/<new-id>/` 或 `03-storyboard/<new-id>/` 下，包含带 `name`、`title`、`summary`、`description` 的 `SKILL.md` 以及初始 `TUNING.md`。落盘后小李短剧网页面板会自动在对应列刷出该新 Skill。
