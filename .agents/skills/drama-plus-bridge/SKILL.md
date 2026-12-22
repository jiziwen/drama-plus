---
name: drama-plus-bridge
category: bridge
description: 小李短剧（drama-plus）原生 Antigravity 零 Token 桥接与三段独立包工程底座。提供全局画风预设实时查询、百万字小说 0-Token 物理拆章切片、三段独立制作包（01_剧本包 / 02_资产包 / 03_分镜包）打包与门禁校验、项目真实资产白名单拉取、一键直推新建/无损增量导入及全阶段磁盘断点续跑扫描。凡在 Antigravity 内处理小说转剧本、剧本转资产包、分镜转导入包或与小李短剧同步数据时，优先调用本 Skill 的 0-Token CLI。
---

# 小李短剧（drama-plus）原生零 Token 桥接底座

本 Skill 完全运行在官方原生 Antigravity 工作区内，**零外部进程包装、零 Token 消耗完成所有拆章、切行、排版拼装、白名单同步与 `drama-pack-v1` 打包推送**。

## 一、统一调用命令

```bash
npm --prefix backend exec -- tsx .agents/skills/drama-plus-bridge/scripts/cli.ts <command> [flags]
```

- **直连线上 `https://shuiqing.tech`**：在 `styles`、`projects`、`pull-project`、`push-pack` 命令后加 **`--online`**，脚本会自动复用本机 `~/.cache/drama-plus-custody/session.json` 登录态，并自动向前兼容线上现存接口（阶段 1 自动建项导剧本、阶段 2 自动走 `/import-asset-pack` 关联分集、阶段 3 自动补齐线上已有剧本无损导分镜）。
- **直连本机**：不加 `--online` 默认直读写本地 SQLite。
- 默认工作目录统一存放在 `data/agy-studio/<剧名>/`（已被 `.gitignore` 忽略，天然持久化支持随时断点续跑）。
- **固定小说原著仓**：`data/agy-studio/novels/`（网页「导入小说」上传的小说固定落盘于此；跑阶段 1 时直接从此目录自动匹配读取小说原文路径）。
- **整套流派预设配置**：`.agents/skills/suites.json`（记录整套三步 Skill 组合预设，支持整套跑或跨列混搭）。
- **三阶段分类目录（已在 `.agents/skills.json` 原生注册）**：
  - 阶段 1 剧本 Skill：`.agents/skills/01-script/*`
  - 阶段 2 资产 Skill：`.agents/skills/02-assets/*`
  - 阶段 3 分镜 Skill：`.agents/skills/03-storyboard/*`
  - 执行任意阶段 Skill 时必读其同目录下的 `TUNING.md`（`- [x]` 置顶优先生效）；即使该 Skill 为无自带脚本的纯规则外部包，也统一使用本底座的 `pack-stage1 / pack-stage2 / pack-stage3` 完成标准打包与推送。

## 二、合规与上下文纪律（必守）

1. **必须先确认画风预设**：开始任何新剧前，先运行 `styles` 列出「设置 → 风格预设」中的实时画风；若用户未指定画风，**必须先询问用户选择哪套画风**（如 `古装实拍·大官人` / `仿真人实拍` / `3D 漫剧`），严禁擅自盲选默认值。
2. **严控上下文 ≤ 60%（规划阶段 ≤ 50%）& 温和并发**：
   - 在官方 Antigravity 内委派 `invoke_subagent` 时，**最多串行或 2 路温和并行**（每子代理写 4–6 集剧本或 2–3 集分镜后自然结束返回），严禁一次性拉起 5–8 路高并发轰炸。
3. **随时断点续跑**：开始或恢复任务前先运行 `status --drama "<剧名>"`，磁盘上已存在的 `win_N_plan.json`、`epNNN.md`、资产批次 JSON、`epNNN_*_分镜导入包.json` 一律 **0-Token 直接跳过**，只补跑剩余未完成项。

## 三、三段独立包标准流水线

### 阶段 1：小说 → `01_剧本包.drama-pack.json`（配合 `novel-to-standard-script` 或 `female-novel-to-script`）
1. **查看实时画风**：`... cli.ts styles`
2. **0-Token 拆章建窗**：`... cli.ts chunk-novel --novel "<小说.txt>" --drama "<剧名>"`
3. **按窗滚动规划**：逐窗读取 `windows/win_NNN.txt`，写出 `win_N_reg_delta.json` 与 `win_N_plan.json`，然后运行：
   `... cli.ts slice-windows --drama "<剧名>"`（自动锁定首见角色音色合并 `registries.json`，并物理切出单集几千字原文 `episodes_src/epNNNN.txt`）。
4. **分集写盘与 9 重校验**：按 `episodes_src/epNNNN.txt` 写出 `ep001.md ...`，逐集跑 `validate_script.py` 至 0 Error。
5. **打包与交付（双模式）**：
   - 打包：`... cli.ts pack-stage1 --drama "<剧名>" --style "<画风名或value>"` → 产出 `<剧名>_01_剧本包.drama-pack.json`（可直接在网页拖入）；
   - 如用户要求直接推入本机/线上项目：`... cli.ts push-pack --pack "<01_剧本包路径>" --create --title "<剧名>"`。

### 阶段 2：标准剧本 → `02_资产包.drama-pack.json`（配合 `drama-asset-pack` Skill）
1. 按 `drama-asset-pack` 规范提取角色、群演（`isCrowd: true`）、场景、道具、生物的外观描述与锁定音色，落盘至 `data/agy-studio/<剧名>/assets-raw/`。
2. **打包与双门禁硬校验**：
   `... cli.ts pack-stage2 --drama "<剧名>" --style "<画风>" --assets "data/agy-studio/<剧名>/assets-raw"`
   - 自动套用站内同款 **0.618 黄金比例全身三视图 + 右衽 `y` 字领** / 场景左一右二三机位 / 道具白底单体模板；
   - 自动拦截易致 API 400 的血腥受刑词与实拍反向激活油光词；
   - 自动计算 `assetTransfer.ready` 摘要，产出 `<剧名>_02_资产包.drama-pack.json`。
3. 用户可在网页拖入该包，或运行 `push-pack --pack "<02_资产包路径>" --project "<projectId>"` 无损增量导入（保留阶段 1 全部剧本），随后在网页可视化抽图与配角色音色。

### 阶段 3：定稿剧本 + 真实资产白名单 → `03_分镜包.drama-pack.json`（配合 `fengzi-storyboard-pack` / 小苏记 / 韩系 Skill）
1. **0-Token 拉取项目定稿剧本与真实资产白名单**：
   `... cli.ts pull-project --project "<projectId或剧名>" --work-dir "data/agy-studio/<剧名>"`
   - 自动导出 `episodes-input.md` 与 `storyboard-out/_pipeline/project_assets_whitelist.json` + `project_assets_brief.md`（含画风画质头锁定规则与群演白名单）。
2. 按所选分镜 Skill 生成分镜并通过 `qc_and_pack.py --project-assets` 12 重硬质检合出 `merged-pack.json`。
3. **打包与交付**：
   `... cli.ts pack-stage3 --drama "<剧名>" --merged "data/agy-studio/<剧名>/storyboard-out/merged-pack.json" --style "<画风>"`
   - 产出 `<剧名>_03_分镜包.drama-pack.json`；网页拖入或 `push-pack --project "<projectId>"` 无损增量导入（100% 保留阶段 1 剧本与阶段 2 已生好的资产图片和角色配音）。
