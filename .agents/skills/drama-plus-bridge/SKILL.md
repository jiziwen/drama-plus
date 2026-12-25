---
name: drama-plus-bridge
category: bridge
description: 小李短剧（drama-plus）原生 Antigravity 零 Token 桥接与三段独立包工程底座。提供全局画风预设实时查询、百万字小说 0-Token 物理拆章切片、三段独立制作包（01_剧本包 / 02_资产包 / 03_分镜包）打包与门禁校验、项目真实资产白名单拉取、一键直推新建/无损增量导入及全阶段磁盘断点续跑扫描。凡在 Antigravity 内处理小说转剧本、剧本转资产包、分镜转导入包或与小李短剧同步数据时，优先调用本 Skill 的 0-Token CLI。
---

# 小李短剧（drama-plus）原生零 Token 桥接底座

## 一、统一纯 Node 零依赖 CLI

```bash
# 团队零源码工作区：
node drama-bridge.mjs <command> [flags]
# 本仓库源码目录：
node .agents/skills/drama-plus-bridge/runtime/drama-bridge.mjs <command> [flags]
```

- **同步与小说拉取**：`sync [--server URL --code 绑定码]` ｜ `pull-novel --novel "<书名>"`（固定落盘 `data/agy-studio/novels/`）｜ `push-skill --stage <novel|assets|storyboard> --id <skillId> [--as-copy --name "<名>"]`
- **进度、画风与项目**：`styles` ｜ `projects` ｜ `status --drama "<剧名>"`（默认工作区 `data/agy-studio/<剧名>/`）
- **局部微调（零重置、保视频）**：`inspect-episode --project "<剧名或ID>" --episode <集号>` → `patch-script` / `patch-asset` / `patch-card [--lock-dialogue]`

## 二、省 Token 懒加载与执行铁律（必守）

1. **用啥加载啥（严禁跨阶段/跨流派/全剧全量预读）**：
   - 只读**当前正在执行的这 1 个阶段**所选定的 **1 个** 流派 `SKILL.md` + 同目录 `TUNING.md`；**严禁读取**未选中的其他流派或尚未执行的下阶段 Skill！
   - `references/spatial-blocking-director-skill.md` 与 `references/storyboard-continuity-qa-agent.md` **仅在阶段 3（转分镜）按岗加载**（阶段 1 转剧本、阶段 2 提资产**严禁读取**）。
   - 读写一律**按单集切片**：阶段 1 只读当集 `episodes_src/epNNNN.txt`；阶段 3 只读当集 `scripts-live/epNNN.md` 与单集精简资产简报 `storyboard-out/_pipeline/ep_briefs/epNNN_brief.md`（仅含本集出场资产与空间坐标），**严禁把全剧几十集剧本或几百项未出场资产一次性读入上下文**。
2. **画风必先确认 & 断点跳过 & 分步暂停**：
   - 新剧未指定画风时先跑 `styles` 询问用户，禁盲选；已落盘的窗口/集/批次 **0-Token 跳过**；收到整套三步指令时**每次只跑当前未完成的 1 个阶段即停下等用户验收**。
3. **小批量防偷懒限产**：剧本单次最多写 **1–2 集**；资产每批 **6–8 项**（100% 覆盖场头声明资产）；分镜严格每次只写 **1 集**（100% 覆盖 `△` 台词与 OS，`invoke_subagent` 最多 1–2 路温和并行）。
4. **局部微调必走 `inspect-episode` + `patch-*`**：改已有项目单处内容严禁重推整集 `.drama-pack.json` 覆盖网页手改与已生视频；重推单集包必须加 `--episodes <集号>`。

## 三、三段按需流水线

### 阶段 1：小说 → `01_剧本包.drama-pack.json`（仅加载所选 `01-script/<id>`）
1. `styles` 核对画风 → `chunk-novel --novel "<小说.txt>" --drama "<剧名>"` 0-Token 拆章建窗。
2. 按窗生成 `win_N_reg_delta.json` 与 `win_N_plan.json` → `slice-windows --drama "<剧名>"` 切出单集原文 `episodes_src/epNNNN.txt`。
3. 每次读 1–2 集 `episodes_src/epNNNN.txt` 写出 `epNNN.md`（若所选 Skill 带 `scripts/validate_script.mjs` 则跑至 0 Error）。
4. `pack-stage1 --drama "<剧名>" --style "<画风>"` 产出 `01_剧本包.drama-pack.json`（直推加 `push-pack --pack "<路径>" --create --title "<剧名>"`），随后暂停待审。

### 阶段 2：剧本 → `02_资产包.drama-pack.json`（仅加载所选 `02-assets/<id>`）
1. **外部/自定义资产 Skill**：按该 Skill 自身构图与时段光影按每批 6–8 项写入 `assets-raw/batch_NN.json`，跑 `pack-stage2 --drama "<剧名>" --assets "data/agy-studio/<剧名>/assets-raw" [--style "<画风>"]` 零塞词直通打包。
2. **站内 `drama-asset-pack`（标准 0.618 三视图）**：运行 `node .agents/skills/02-assets/drama-asset-pack/scripts/compile_and_pack.mjs --drama "<剧名>" --style "<画风>" --assets "data/agy-studio/<剧名>/assets-raw"`。
3. `push-pack --pack "<02_资产包>" --project "<剧名或ID>"` 无损增量导入，暂停提醒用户抽图与配音。

### 阶段 3：剧本 + 单集资产空间简报 → `03_分镜包.drama-pack.json`（仅在阶段 3 按岗加载空间调度）
1. **0-Token 拉取与按集切片**：
   `pull-project --project "<剧名或ID>" --work-dir "data/agy-studio/<剧名>"`
   - 自动按集切出单集实时剧本 `storyboard-out/_pipeline/scripts-live/epNNN.md` 与**单集专属资产空间简报** `storyboard-out/_pipeline/ep_briefs/epNNN_brief.md`（只含该集实际出场资产与场景/道具空间布局）。
2. **【执笔岗】按集生分镜（每次只处理 1 集 · 先落盘空间状态表再写分镜）**：
   - 加载所选 `03-storyboard/<id>/SKILL.md`（+`TUNING.md`）+ [references/spatial-blocking-director-skill.md](./references/spatial-blocking-director-skill.md) + 当集 `ep_briefs/epNNN_brief.md` + `scripts-live/epNNN.md`。
   - **① 先建表落盘**：动笔写分镜前，**必须先把本集 10 字段《场景空间状态表》（及俯视站位草图）真实写盘至 `storyboard-out/_work/epNNN_spatial_state.md`**，在表内锁死每段/每关键位移节点的坐标、四维朝向、左右手道具状态与下一动作（防止只在脑中默想导致后半集忘站位）。
   - **② 再转写自包含自然语言分镜（表不入视频词 · 严守单镜物理视锥）**：对照 `_work/epNNN_spatial_state.md`，在每段写出自包含的 `空间站位基准：...` 与逐镜自然语言调度（区分场景/画面/自身左右手、锁死 180° 轴线、人物间距、四维朝向、五要素移动路径与左右手道具落点，禁模糊词；**严守单镜物理视锥与对立墙面防拼贴：空间正对两面墙如殿门↔龙椅、房门↔深处主墙严禁写成画左/画右平面并排同框，单镜正文严禁点名镜头背后画外的 `@人物/@道具`，画外原位声明仅归入段尾防穿帮限制；跨空间离场优先“主向转身出画+邻室拍门”防反打把主墙Π字架当门，单空间反打必按三宫格右下格镜像左右与门体材质+邻近陈设锚定**；**Markdown 表格与 `CAM/DOOR` 符号只留 `_work/` 底账，禁粘进最终视频提示词污染画面**）。
   - **③ 末 1 秒双向连戏锁与全景防拉近铁律**：
     - 画幅须与当前项目实际出片比例一致（如 9:16 竖屏项目严禁在固定画风头硬写 `16:9横屏`）；
     - 仅当 `本段结尾场景 end(i) === 下段开场场景 start(i+1)` 且连续有戏时，末尾单拆 `1.0–1.5s`（优先 `1.2–1.5s`，含在 `≤30s` 总时长内）无声同轴全景并写明 **`【承接上镜末态】`**（同侧不越轴，全员与道具 100% 保持上镜末瞬原位置、原画左/画右与原蹲/跪/坐/立姿态零走动定格，下段 `[镜头1]` 无缝接棒）；**全景尾镜必须用超广角（9:16 竖屏优先 `18–24mm` 高位斜俯 35°–45°）并显式写死空间占比（机位退距 4–5 米、人物退居远景仅占画高约 1/3、前景大面积空地与左右侧墙及深处主墙陈设完整入画；背靠入口墙拍时严禁硬塞机位身后的入口门入画），严禁塞入睁眼/眼神/微表情等诱导推近的面部动作**（微表情一律挪至下一段镜 1 近景承接）；
     - 若 `end(i) !== start(i+1)`（如 `A → B` 接 `A` 或 `C`）严禁机械硬塞 1 秒定格尾镜；**且所有段落末镜的切点行严禁写入“下一段近景/正面/特写/微表情”等跨段景别词或下一段 `@场景` 资产名**（防止视频模型吃进本镜拉近景别或误绑下一段素材）。
   - 初稿写盘后先保存快照（如 `epNNN.before-qa.json`）。
3. **【检写分离反穿帮闭环】只读检查子 Agent（拿状态表对账，用完即销毁）+ 定点写入 + 0-Token 台词锁**：
   - **检查岗**：委派纯只读 `research` 子 Agent，在**子会话内部**读取 [references/storyboard-continuity-qa-agent.md](./references/storyboard-continuity-qa-agent.md) + `spatial-blocking-director-skill.md` + 当集 `ep_briefs/epNNN_brief.md` + `_work/epNNN_spatial_state.md` + 当集分镜，对账状态表与分镜正文并按 **A~H 八项表**只向主对话返回简短《问题清单》或 `PASS`（严禁写文件，不占主对话上下文）；
   - **写入岗 & 逐字锁**：若有清单，执笔方仅定点改清单指出的方位/朝向/路径/道具词（**严禁改任何剧情与台词一字一句**），跑 `verify-blocking-fix --before "<初稿>" --after "<修后稿>"` 0-Token 校验通过并让只读子 Agent 复核 `PASS`。
4. **打包与推送**：跑完所选分镜 Skill 自带质检合包脚本（若有）后执行 `pack-stage3 --drama "<剧名>" --merged "<merged.json>" --style "<画风>"`，再 `push-pack --project "<剧名或ID>" [--episodes <集号>]` 无损导入。
