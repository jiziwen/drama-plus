---
trigger: model_decision
description: 当用户要求执行短剧三段式创作（小说转剧本、剧本提资产、转分镜），或在对话中纠正产出、总结经验、要求优化或新增短剧创作 Skill 时触发。
---

# 短剧三段式 Skill 懒加载路由与面板同步规范

创作类 Skill 目录（`.agents/skills.json`）与固定目录：
- `01 小说转剧本`：`.agents/skills/01-script/<skill-id>/`（小说固定读取 `data/agy-studio/novels/`）
- `02 剧本提资产`：`.agents/skills/02-assets/<skill-id>/`
- `03 转分镜`：`.agents/skills/03-storyboard/<skill-id>/`
- `整套预设注册表`：`.agents/skills/suites.json`

## 一、用啥加载啥 · 按阶段与单集严格懒加载铁律（严防乱读浪费 Token）

1. **严禁读取未选中的流派与非当前阶段的 Skill**：
   - 整套预设遵循**单步暂停铁律**（每次仅执行当前未完成的那 1 步，推完立即停下等用户验收，严禁连跑三步）。
   - **当前跑第 1 步（转剧本）**：只读本次选定的 **1 个** `01-script/<id>/SKILL.md`（+同目录 `TUNING.md`）与单集原文切片 `episodes_src/epNNNN.txt`；**严禁预读** `02-assets/*`、`03-storyboard/*` 或任何分镜空间调度/反穿帮文档！
   - **当前跑第 2 步（提资产）**：只读本次选定的 **1 个** `02-assets/<id>/SKILL.md`（+`TUNING.md`）；**严禁预读** `01-script/*`、`03-storyboard/*` 或分镜空间调度文档！
   - **当前跑第 3 步（转分镜）**：
     - **生分镜执笔岗（主对话）**：只读本次选定的 **1 个** `03-storyboard/<id>/SKILL.md`（+`TUNING.md`，其 `references/` 内子文件也只按需读，禁全目录扫读）+ 空间调度法则 `.agents/skills/drama-plus-bridge/references/spatial-blocking-director-skill.md` + **当集单集切片**（`scripts-live/epNNN.md` 与 `storyboard-out/_pipeline/ep_briefs/epNNN_brief.md`），**严禁把全剧几十集剧本或几百项未出场资产一次性塞进主上下文**；
     - **反穿帮检查岗（独立只读子 Agent，用完即释放上下文）**：由 `invoke_subagent`（`TypeName: "research"` 或 `EnableWriteTools: false`，零写权限）在**独立子会话**内读取 `.agents/skills/drama-plus-bridge/references/storyboard-continuity-qa-agent.md` + `spatial-blocking-director-skill.md` + `ep_briefs/epNNN_brief.md` + 当集分镜，只向主对话返回几百字的《站位与穿帮问题清单》或 `PASS`，**不把检查过程和规则文档留存在主对话上下文中**。
2. **外部 Skill 一步到位直出目标结构（零二次大模型转换）**：
   加载所选流派 Skill 时必读同目录 `TUNING.md`（`- [x]` 最高优先级覆盖原包，`- [ ]` 跳过），**第一遍执笔即按小李短剧标准结构与真实 `@资产名` 落盘**，写完只调 `drama-plus-bridge` 的 **0-Token 纯 Node 脚本**做校验与打包（阶段 2 外部资产 Skill 走 `pack-stage2` 原样零塞词直通；仅站内 `drama-asset-pack` 走其自带 `compile_and_pack.mjs`）。

## 二、局部微调先拉后 Patch & 物理防偷懒门禁（细则见 `drama-plus-bridge/SKILL.md`）

1. **局部微调严禁整包覆盖**：改已有项目单点内容时，先跑 `inspect-episode` 读取网页最新手改 `finalPromptEdit` 与 `hasVideo` 状态，再用 `patch-script` / `patch-asset` / `patch-card`（修站位穿帮加 `--lock-dialogue`）单点写回，100% 保护相邻视频与网页手改。
2. **小批量限产与分镜双锁**：剧本每次最多写 **1–2 集**；资产每批 **6–8 项**（100% 覆盖场头资产）；分镜每次严格只写 **1 集**（100% 覆盖 `△` 台词/OS + 自包含空间站位 + `end(i) ↔ start(i+1)` 双向末 1 秒同轴承接 + 只读子 Agent 检查与 `verify-blocking-fix` 零改台词锁）。

## 三、严禁篡改原包 & 对话经验自动写回 `TUNING.md`

1. 任何外部导入或拆分的 Skill 目录内 `SKILL.md`、`references/*`、`custom/*` 原文严禁删改；调优规则一律写入同目录 `TUNING.md`（跨流派通用规则只维护在 `drama-plus-bridge` 中，不跨多个 `TUNING.md` 重复抄写）。
2. 修改 `TUNING.md` 前先将原内容写入同目录 `.backup.json`（`{"savedAt":"ISO时间","files":{"TUNING.md":"原文"}}`，与网页「↺ 撤回上次改动」互通），再以 `- [x] [Agy 对话沉淀] <简明硬约束>` 插入 `TUNING.md` 顶部。
3. **本地文件夹沙盒调优与线上母本隔离**：
   - 连接**本地开发环境 (`localhost`)** 时：改完规则或脚本可运行 `push-skill` 同步回本地网页面板；
   - 连接**线上站点 (`https://shuiqing.tech`)** 时：线上发版提供全套默认严规则母本（含 `.agents/qa-gates.json` 默认全开），**允许用户在当前本地文件夹内自由修改任何 `SKILL.md`、`TUNING.md`、参考文档与 `.agents/qa-gates.json` 门禁开关**（`sync` 会自动保留当前文件夹已改文件，绝不覆盖；另建新文件夹拉取则仍是线上最新严规则母本），**严禁对线上站点执行 `push-skill`**，最终产出仅通过 `push-pack` / `patch-*` 推送至「04 剧本转视频」。
