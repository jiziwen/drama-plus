---
name: drama-plus-bridge
category: bridge
description: 小李短剧（drama-plus）原生 Antigravity 零 Token 桥接与三段独立包工程底座。提供全局画风预设实时查询、百万字小说 0-Token 物理拆章切片、三段独立制作包（01_剧本包 / 02_资产包 / 03_分镜包）打包与门禁校验、项目真实资产白名单拉取、一键直推新建/无损增量导入及全阶段磁盘断点续跑扫描。凡在 Antigravity 内处理小说转剧本、剧本转资产包、分镜转导入包或与小李短剧同步数据时，优先调用本 Skill 的 0-Token CLI。
---

# 小李短剧（drama-plus）原生零 Token 桥接底座

本 Skill 完全运行在官方原生 Antigravity 工作区内，**零外部进程包装、零 Token 消耗完成所有拆章、切行、排版拼装、白名单同步与 `drama-pack-v1` 打包推送**。

## 一、统一纯 Node 零依赖调用命令

```bash
# 团队零源码工作区（已自举拉取 drama-bridge.mjs 至当前目录）：
node drama-bridge.mjs <command> [flags]

# 本仓库内直接调用（零 npm install / 零 Python 依赖）：
node .agents/skills/drama-plus-bridge/runtime/drama-bridge.mjs <command> [flags]
```

- **团队零源码自举与双向同步**：
  - 首次绑定与拉取最新规则：`node drama-bridge.mjs sync --server <站点URL> --code <一次性绑定码>`（自动将长效凭证保存至 `.drama-bridge.json`，后续运行 `node drama-bridge.mjs sync` 自动增量拉取线上最新 Skill、`TUNING.md` 与画风预设）。
  - 拉取网页上传的小说：`node drama-bridge.mjs pull-novel --novel "<书名或文件名>"`（自动落盘到 `data/agy-studio/novels/`；`chunk-novel` 发现本地无该小说时也会自动从已绑定的线上库拉取）。
  - 将本地改好的 Skill / `TUNING.md` 写回网页：`node drama-bridge.mjs push-skill --stage <novel|assets|storyboard> --id <skillId> [--as-copy --name "<个人副本名>"]`（覆盖团队公用 Skill 前应先向用户确认“直接更新团队共用规则，还是另存为个人专属副本”）。
- **直连线上或本机**：已通过 `.drama-bridge.json` 绑定站点时，所有命令默认直连该站点与对应团队分组；在本仓库开发未配置 `.drama-bridge.json` 时，自动探测本机运行中的服务端口（如 `3013` / `5679`）或加 `--online` 连接线上。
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
4. **整套预设分步暂停铁律（必守）**：当用户发送整套三步（1. 转剧本 / 2. 提资产 / 3. 转分镜）推进指令时，**每次对话回合只执行当前未完成的那一个阶段**（例如当前还没有剧本，就只执行阶段 1 转剧本并打包/推送，完成后立即停下请用户先审看剧本；阶段 2 提资产推送后也必须停下等用户抽图与配音），**严禁未经用户明确回复“继续下一步”就一口气连跑完三步**。

## 三、三段独立包标准流水线

### 阶段 1：小说 → `01_剧本包.drama-pack.json`（配合 `novel-to-standard-script` 或 `female-novel-to-script`）
1. **查看实时画风**：`... cli.ts styles`
2. **0-Token 拆章建窗**：`... cli.ts chunk-novel --novel "<小说.txt>" --drama "<剧名>"`
3. **按窗滚动规划**：逐窗读取 `windows/win_NNN.txt`，写出 `win_N_reg_delta.json` 与 `win_N_plan.json`，然后运行：
   `... cli.ts slice-windows --drama "<剧名>"`（自动锁定首见角色音色合并 `registries.json`，并物理切出单集几千字原文 `episodes_src/epNNNN.txt`）。
4. **分集写盘与 9 重校验**：按 `episodes_src/epNNNN.txt` 写出 `ep001.md ...`，调用所选剧本 Skill 自带的纯 Node 独立脚本 `node .agents/skills/01-script/<skill-id>/scripts/validate_script.mjs ep001.md ...` 至 0 Error。
5. **打包与交付（双模式）**：
   - 打包：`... cli.ts pack-stage1 --drama "<剧名>" --style "<画风名或value>"` → 产出 `<剧名>_01_剧本包.drama-pack.json`（可直接在网页拖入）；
   - 如用户要求直接推入本机/线上项目：`... cli.ts push-pack --pack "<01_剧本包路径>" --create --title "<剧名>"`。

### 阶段 2：标准剧本 → `02_资产包.drama-pack.json`（公共层零塞词直通 · 各 Skill 自治）
1. **任意外部/自定义资产 Skill**（如韩系灰底八格、小苏记五色色卡或用户新增资产 Skill）：
   - 按该 Skill 自身排版与美学体系直接将完整 `imagePrompt` 写入 `data/agy-studio/<剧名>/assets-raw/`；
   - 运行纯净直通打包（**0 代码提示词注入、0 三视图外框篡改、0 流派词误拦**，仅做数据结构与平台通用防 400 校验及 `assetTransfer.ready` 计算）：
     `... cli.ts pack-stage2 --drama "<剧名>" --assets "data/agy-studio/<剧名>/assets-raw" [--style "<画风>"]`
2. **若选用站内原装 `drama-asset-pack`（标准 0.618 三视图提资产）**：
   - 直接调用该 Skill 自带的独立纯 Node 编译与门禁脚本（完成按资产裁剪画风、0.618 三视图/入口相对坐标三宫格组装与专属门禁后产出 `02_资产包.drama-pack.json`）：
     `node .agents/skills/02-assets/drama-asset-pack/scripts/compile_and_pack.mjs --drama "<剧名>" --style "<画风>" --assets "data/agy-studio/<剧名>/assets-raw"`
3. 用户可在网页拖入产出的 `<剧名>_02_资产包.drama-pack.json`，或运行 `push-pack --pack "<02_资产包路径>" --project "<projectId>"` 无损增量导入（保留阶段 1 全部剧本），随后在网页可视化抽图与配角色音色。

### 阶段 3：定稿剧本 + 真实资产白名单 → `03_分镜包.drama-pack.json`（配合 `fengzi-storyboard-pack` / 小苏记 / 韩系 Skill）
1. **0-Token 拉取项目定稿剧本与真实资产白名单**：
   `... cli.ts pull-project --project "<projectId或剧名>" --work-dir "data/agy-studio/<剧名>"`
   - 自动导出 `episodes-input.md` 与 `storyboard-out/_pipeline/project_assets_whitelist.json` + `project_assets_brief.md`（含画风画质头锁定规则与群演白名单）。
2. 按所选分镜 Skill 生成分镜并运行该 Skill 自带的纯 Node 质检脚本 `node .agents/skills/03-storyboard/<skill-id>/scripts/qc_and_pack.mjs --project-assets ...` 硬质检合出 `merged-pack.json`。
3. **打包与交付**：
   `... cli.ts pack-stage3 --drama "<剧名>" --merged "data/agy-studio/<剧名>/storyboard-out/merged-pack.json" --style "<画风>"`
   - 产出 `<剧名>_03_分镜包.drama-pack.json`；网页拖入或 `push-pack --project "<projectId>"` 无损增量导入（100% 保留阶段 1 剧本与阶段 2 已生好的资产图片和角色配音）。
