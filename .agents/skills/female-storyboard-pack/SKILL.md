---
name: female-storyboard-pack
category: storyboard
description: >-
  女频专属分镜导演与小李短剧（drama-plus）阶段 3 分镜包 Skill（基于通用 fengzi-storyboard-pack 独立分叉，专供女频短剧/漫剧情感拉扯、细腻微表情、氛围运镜与实拍/唯美画风定向调优）。完整保留 009 防幻觉物理工程、12 重自动化硬质检门禁、`drama-pack-v1` 无损导入打包与三段式原生桥接流水线。当用户要求女频剧本转分镜或导出女频小李短剧分镜包时启用。
---

# 女频专属分镜导演与全自动长剧流水线（基于疯子底座独立分叉）

本 Skill 已完整吸收《疯子领路人》全套导演手艺、009 防幻觉物理工程与小李短剧（`drama-plus`）`drama-pack-v1` 一键导入规范，经 320 集长剧生产实测零降级、零返工通过。用户只需提供分集/分卷剧本即可直接开跑，无需再投喂任何外部案例 zip 包。

## 核心参考与通用脚本

- **导演格式与 12 重硬门禁规范（必读）**：[references/storyboard-director-spec.md](./references/storyboard-director-spec.md)
- **009 导演肌理、电影级运镜库与物理防幻觉正反例（必读 · 原包无损精华）**：[references/009-director-craft-and-camera.md](./references/009-director-craft-and-camera.md)
- **三大核心类型实战标杆集（必读 · 文戏轻喜剧 / 高压对峙反转 / 高燃打斗四步大招）**：[references/gold-segment-exemplar.md](./references/gold-segment-exemplar.md)
- **女频心动特写与情绪化镜头手艺（必读 · 女频专属）**：[references/female-romance-closeup-craft.md](./references/female-romance-closeup-craft.md)——不经意接触/情感拉扯必给脸红、耳尖红、眼神特写，含心动三拍结构、男女反应分轨、安全词典与标杆镜头，由 `qc_and_pack.py` Gate 13 自动校验。
- **原包完整源文件归档库（按需局部检索，日常 2 集/批勿全文通读）**：`references/source-pack/`（含原版 510 行 009 底座、导演总规范、片头与第 1–2 集 16 万字实战成品及 5 张视觉参考图，遇高能片头或顶级 BOSS 大场面时可按需查阅局部段落）
- **多卷拆集、语法预检与全卷轴线/跨集锚点生成器**：[scripts/split_and_index_series.py](./scripts/split_and_index_series.py)
- **12 重自动化硬质检 + `drama-pack-v1` 单集/合并打包与终审器**：[scripts/qc_and_pack.py](./scripts/qc_and_pack.py)（支持 `--project-assets` 对齐小李短剧真实项目资产库含群众 `@` 白名单，内置段尾留白、声画闭嘴、单人镜禁“谁看谁”、特效栏禁人物面部血丝词、音效清洗与 0 出场幽灵资产拦截）
- **独立侧边栏聊天框滚动并发调度器**：[scripts/multi_chat_orchestrator.py](./scripts/multi_chat_orchestrator.py)

---

## 执行前确认（仅在用户未明示时简短确认）

1. **剧名、剧本源文件路径与输出目录**（例如 `D:\AI漫剧\<剧名>\分镜`）；
2. **输出模式**：默认启用 **小李短剧兼容模式**（同时产出零 Markdown `_分镜.txt` + `"assets": []` / `"preservePromptFormat": true` 的 `_分镜导入包.json`）；
3. **长剧多框目标模型**：默认显式锁定 **Gemini 4 Neon (High)**（API 模型 ID：`gemini-4-neon-high`；可按用户要求通过 `--model` 覆盖）。

---

## 路由选择

| 输入体量 | 启用模式 | 核心机制 |
| :--- | :--- | :--- |
| **1–3 集（单集/短篇）** | **模式 A：当前对话逐集精作** | 读母本规范与示范 → 逐集写轴线表与纯文本分镜 → 每集跑 `qc_and_pack.py` 至 `ALL 8 QC GATES PASSED` → 交付双产物 |
| **≥ 4 集 / 整卷 / 全本** | **模式 B：全自动多聊天框流水线** | 拆集预检与锚点生成 → 5 集/框独立侧边栏聊天框滚动 5 并发 → 框内逐集 8 重硬门禁 → 4 分钟定时巡检自动补位 → 合并打包与全量模型/完整性终审 |

---

## 模式 A：单集 / 短篇（1–3 集）四步执行

1. 用 `read_file` 阅读 [storyboard-director-spec.md](./references/storyboard-director-spec.md)、[009-director-craft-and-camera.md](./references/009-director-craft-and-camera.md)、[gold-segment-exemplar.md](./references/gold-segment-exemplar.md) 与 [female-romance-closeup-craft.md](./references/female-romance-closeup-craft.md)（复杂大场面可按需局部查阅 `references/source-pack/`）。
2. 若源剧本包含多集，先运行 `split_and_index_series.py` 拆入 `<out_dir>/_episodes_src/epNNN.txt`；若为单集文件，可直接传 `--script`。
3. 按集号顺序**逐集执行**：
   - 写零 Markdown 的 180° 轴线与资产白名单锁死表至 `<out_dir>/_work/epNNN_axis.txt`；
   - 按规范写完整集纯文本分镜至 `<out_dir>/_work/epNNN_draft.txt`；
   - 运行 8 重硬质检与打包：
     ```powershell
     python "d:\code\my\drama-plus\.agents\skills\female-storyboard-pack\scripts\qc_and_pack.py" `
       --drama-name "<剧名>" `
       --out-dir "<输出目录>" `
       --ep <集号> `
       --script "<本集剧本路径>" `
       --draft "<输出目录>\_work\epNNN_draft.txt" `
       --axis "<输出目录>\_work\epNNN_axis.txt"
     ```
   - 必须看到 `QC GATES PASSED (100% ZERO-DEFECT)` 且退出码为 `0` 方可进入下一集；任何报错立即 `edit_file` 修复重跑。
4. 交付双产物路径（`_分镜.txt`、`_分镜导入包.json`）、轴线摘要与小李短剧导入提示。

---

## 模式 B：长剧 / 整卷 / 全本（≥ 4 集）全自动五步流水线

> **为何采用「独立侧边栏聊天框 × 5 集/框」而非 Swarm 或单对话硬写？**
> 每个 5 集聊天框拥有干净独立的短上下文窗口、统一读取同一份母本规范与全卷轴线锚点、强制显式锁定高能力模型并执行框内逐集 8 重硬门禁，彻底根治长上下文衰减、Swarm 质量忽好忽差与后半程偷懒跳轴。

### 第 1 步：多卷拆集、V6.4 语法预检与全卷锚点表生成

运行 `split_and_index_series.py`（支持一次传入 1 个或多个分卷标准剧本，自动按集号衔接跨卷钩子）：

```powershell
python "d:\code\my\drama-plus\.agents\skills\female-storyboard-pack\scripts\split_and_index_series.py" `
  --drama-name "<剧名>" `
  --out-dir "<输出目录>" `
  --batch-size 5 `
  --volumes "第一卷:<第一卷剧本.txt>" "第二卷:<第二卷剧本.txt>"
```

- 自动在 `<输出目录>/_episodes_src/` 生成 `epNNN.txt`，在 `<输出目录>/_pipeline/` 生成 `series_index.json` 与 `02_全剧资产与跨集衔接锚点表.md`；
- **强制门禁**：必须确认输出 `Parser Edge-Case Errors: 0`（无非法 `@` 资产名字符、无畸形 `△` 行、无漏包裹 `【信息音频】`）。若预检有异常，先修正脚本或源文本再开跑。

### 第 2 步：启动首波 5 并发独立聊天框并挂载定时巡检

```powershell
python "d:\code\my\drama-plus\.agents\skills\female-storyboard-pack\scripts\multi_chat_orchestrator.py" `
  --drama-name "<剧名>" `
  --out-dir "<输出目录>" `
  --model "gemini-4-neon-high" `
  --tick --max-concurrent 5
```

- **显式模型锁死**：`ConversationService/CreateConversation` 省缺 `model` 时会静默回退到 `flash`，本调度器强制显式传入 `--model`（默认 `gemini-4-neon-high`）并透传 `ANTIGRAVITY_PROJECT_ID`。
- 立即调用 `schedule` 工具挂载 **4 分钟周期巡检**（`CronExpression: "*/4 * * * *"`，**严禁使用 shell sleep 轮询**），每轮自动执行 `--tick --max-concurrent 5` 滚动补位。
- 首波拉起后，立即运行一次 `--verify-all-models` 核查底层 `transcript.jsonl`，确认实际运行模型 100% 为目标模型（零降级）。

### 第 3 步：巡检监控与异常自愈（零人工干预）

每轮 4 分钟巡检自动执行：
1. 跑 `multi_chat_orchestrator.py --out-dir "<输出目录>" --drama-name "<剧名>" --tick --max-concurrent 5` 自动补位；
2. 若看板出现 `[WARN] Incomplete IDLE batches`：
   - 先读取该 `cid` 的 `transcript.jsonl` 尾部排查原因（区分偶发中断 vs. 质检脚本边界情况）；
   - 如属偶发中断，直接运行 `--launch <batch_key> --force`（**自动跳过已落盘集数，仅对缺失集数续跑**）；
3. 建议在首卷/各卷第 1 集落盘时用 `read_file` 抽检 1 份 `_分镜.txt`，确认轴线、过肩与节奏质感达标。

### 第 4 步：合并导出分卷 / 全本 `drama-pack-v1` 导入包与全量终审

当全部集数 100% 落盘后：
1. 立即调用 `manage_task(Action="kill")` 取消定时巡检 cron；
2. 按卷及全本执行合并打包与三项终审：

```powershell
# 1. 按卷/全本合并 drama-pack-v1 导入包（assets=[] + preservePromptFormat=true）
python "d:\code\my\drama-plus\.agents\skills\female-storyboard-pack\scripts\qc_and_pack.py" `
  --out-dir "<输出目录>" --merge-all --start-ep 1 --end-ep <总集数> `
  --out-merged "<输出目录>\<剧名>_全本合并分镜导入包.json"

# 2. 全量完整性、Schema、段数/镜数/时长/资产终审
python "d:\code\my\drama-plus\.agents\skills\female-storyboard-pack\scripts\qc_and_pack.py" `
  --out-dir "<输出目录>" --final-audit --start-ep 1 --end-ep <总集数> `
  --out-merged "<输出目录>\<剧名>_全本合并分镜导入包.json"

# 3. 100% 独立聊天框底层 transcript 模型核验
python "d:\code\my\drama-plus\.agents\skills\female-storyboard-pack\scripts\multi_chat_orchestrator.py" `
  --out-dir "<输出目录>" --drama-name "<剧名>" --verify-all-models
```

### 第 5 步：交付验收汇报

全部终审 0 报错通过后，向用户简明交付：
1. 各卷及全本合并导入包、单集纯文本目录、全卷锚点表与调度日志的可点击链接；
2. 统计总表（集数、批次数、段数、镜数、总时长、战斗冲击段数、去重 `@资产` 数）；
3. 完整性与底层模型核验结果（确认 0 缺失、0 重复、0 Schema 报错、100% 目标模型零降级）；
4. 小李短剧一键导入说明：**项目设置 → 导入制作包** 拖入合并 `.json`（不勾选覆盖已有素材即可自动按 `@资产名` 绑定已有参考图与音色）。

## 原生三段独立包桥接（阶段 3：`03_分镜包.drama-pack.json`）

当小李短剧中已完成阶段 1（剧本）与阶段 2（资产生图与配音）后，在官方 Antigravity 内配合 `.agents/skills/drama-plus-bridge/SKILL.md` 执行：
1. 先运行 `npm --prefix backend exec -- tsx .agents/skills/drama-plus-bridge/scripts/cli.ts pull-project --project "<projectId或剧名>" --work-dir "data/agy-studio/<剧名>"`，0-Token 导出项目定稿剧本 `episodes-input.md` 与真实资产白名单 `storyboard-out/_pipeline/project_assets_whitelist.json` + `project_assets_brief.md`（自动携带项目锁定画风画质头与群演白名单）。
2. 在官方 Antigravity 内按 **≤ 2 路温和并发、单子代理 2–3 集（≤60% 上下文）** 生成分镜（已存在的 `epNNN_*_分镜导入包.json` 断点续跑自动跳过），逐集运行 `qc_and_pack.py --project-assets` 过 12 重硬门禁并合并 `merged-pack.json`。
3. 运行 `pack-stage3 --drama "<剧名>" --merged "data/agy-studio/<剧名>/storyboard-out/merged-pack.json"` 生成标准 `<剧名>_03_分镜包.drama-pack.json`（网页可直拖无损导入，或运行 `push-pack --project "<projectId>"` 一键直推，100% 保留原剧本、已生资产图与角色配音）。
