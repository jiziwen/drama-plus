# Codex 制作包格式 v1

每批交付一个 ZIP。包内使用 UTF-8 JSON，一个项目维护一份 `codex-assets` 数据及每集一份 `codex-storyboard` 数据。文件名可自定。同批文件必须使用相同的 `projectKey`。先用以下样例验证格式和导入流程。

- [项目资产包](../examples/assets.json)
- [第三集分镜包](../examples/e03.json)
- [第四集分镜包](../examples/e04.json)

样例项目含两集短剧。第三集在夜间书房，方闲只有画外音，客栈掌柜只在台词中被提及。第四集切至日间书房，客栈掌柜出镜、翻阅账本并说话。可对照两个分镜包中的 `visualAssetIds` 和 `speakerAssetIds` 检查这些差异。

## 项目资产包

| 字段 | 内容 |
| --- | --- |
| `schemaVersion`、`kind` | 固定为 `1`、`codex-assets` |
| `projectKey`、`title`、`genre` | 来源项目稳定编号、项目名称、用户确认的题材。追加集数沿用来源项目编号 |
| `storyboardMode`、`rulesVersion` | 修仙用 `cultivation`，其他题材首版用 `original`。规则版本记录实际读取的完整业务规则和项目适配快照 |
| `subjects` | 主体列表，每项含 `id`、`name`、`kind`。类型为角色 `character`、场景 `scene`、道具 `prop`、生物 `creature` |
| `assets` | 子资产列表，每项含 `id`、`subjectId`、`name`、`versionLabel`、`imagePrompt`，可选 `aliases` 和角色专用 `voiceDescription`。试音说明结构为 `{text, sourceLabel?}` |
| `episodes` | 分集列表，每项含 `id`、`number`、`title`、`script`、`scriptDigest`、`allowedAssetIds`、`evidence` |

分集 `evidence` 每项含 `assetId`、`usage`、`label`、`quote`、`offset`，原文有场次时含 `sceneId`。`usage` 为入画 `visual`、发声 `speaker` 或仅提及 `mention`。`label` 是剧本里的称呼，`quote` 是原文逐字引句，`offset` 是引句起点。每个可用子资产都需要本集入画或发声依据。仅提及的版本可以引用已登记子资产，继续留在提及记录中。

正文先去除首尾空白，保留正文内原有换行。`scriptDigest` 使用小李从该正文计算的 SHA-256。`offset` 按 JavaScript 字符串的 UTF-16 代码单元从 0 开始计数，取出的片段应满足 `script.slice(offset, offset + quote.length) === quote`。场次使用小李识别的原文编号，例如 `3-01`，重复出现的场号按 `3-01/2`、`3-01/3` 标记。只有 `场景：` 或 `地点：` 标题时按 `场景1`、`场景2` 编号。没有可识别场次时可省略 `sceneId`，大纲及片段的 `sourceSceneIds` 填 `[]`。

主体、子资产、集编号用英文字母、数字、点、下划线或连字符，最多 120 个字符，首字符用英文字母或数字。改展示名、别名和生图词时沿用已有编号。主体对应人、地点或物件。常服、易容、日景、夜景各自作为子资产。追加包可以交付发生变动的条目，引用的其他主体与版本应已在小李登记。小李保管图片、附件和声音设置。

## 分集分镜包

| 字段 | 内容 |
| --- | --- |
| `schemaVersion`、`kind` | 固定为 `1`、`codex-storyboard` |
| `projectKey`、`episodeId`、`scriptDigest`、`rulesVersion` | 对应的来源项目、分集和正文版本，以及实际使用的分镜规则版本 |
| `dependencies` | 大纲、片段、开场和逐镜实际引用的子资产版本集合。每项为 `{assetId, digest}`，摘要由本页命令生成 |
| `production` | 小李正式制作规格。包含核心节奏、视觉规格、镜头节奏、对白规则、接口规则、服装规则、场景与镜头、声音与剪辑、连续性、人物造型与声音锁定。可附小李统一风格快照 |
| `outline` | 大纲有 `id`、`title`、`duration`、`summary`、`assetIds`、`sourceSceneIds`、`combat`。顺序和编号须与 `cards` 一致 |
| `cards` | 每段包含大纲字段、`opening`、`scene`、`characters`、`independentGeneration`、`ending`、`prompt`、`shots`。可附 `openingRecap`、`openingAssetIds`、`dialogueThrough` |
| `shots` | 每镜含 `id`、`duration`、`camera`、`action`、`dialogue`、`visualAssetIds`、`speakerAssetIds`、`evidence`。有场次时提供 `sceneId`，需要独立音效时可附 `soundNotes` 文本数组 |

每个片段按[分段大纲](rules/分段大纲.md)的剧情切点填写实际时长，最长 30 秒。中间段可以在 24 秒结束，下一段从新场开始。大纲、正式卡和提示词使用同一段长，逐镜时长之和须精确等于该值。

无台词的镜头按现有业务模板表达。每个逐镜画面或发声引用要附同一场次的原文证据，且资产包须登记该场的相应用途。带画外音的人只填发声引用；在台词中被谈及的人保留在原台词与提及记录中。有多场的片段可在 `scene` 明确写明镜头区间及场次。独立音效的文字同时写入可编辑 `prompt` 的音效位置，便于在视频制作中继续用；真实音频由小李处理。

审校时将渲染后的首镜与 `opening`、`openingAssetIds` 对照，再将末镜与 `ending` 对照。前镜动作及画外站位写入独立回顾，尚未发生的动作放在实际发生的镜头。逐镜找出参与动作的可见道具，用既有稳定版本或补登记后写入画面引用。优先引用具体动作或入画空间的原句。跨镜沿用同一引句前，核对人物、道具或背景在本镜确实延续。

## 摘要、场次与校验

在含 `SKILL.md` 的技能目录中用 Node.js 运行以下命令。第一条打印示例的剧本与资产摘要，第二条校验三份示例的格式、引用和摘要。

```powershell
node scripts/validate-codex-production.mjs --digests examples/assets.json
node scripts/validate-codex-production.mjs examples/assets.json examples/e03.json examples/e04.json
```

准备分镜时可读取剧本场次，或依据正式卡中已填写的镜头字段得到小李编辑器的可编辑提示词。输出写到终端，原文件保留。提示词草稿经核对后填回相应正式卡。交付修仙纸面分镜时，按[修仙原稿](rules/cultivation/SD2.5_30秒连续3D动漫分镜第三版.txt)整理版式和配音统计。

```powershell
node scripts/validate-codex-production.mjs --scenes 第三集.txt
node scripts/validate-codex-production.mjs --render examples/assets.json examples/e03.json
```

制作自己的项目时，将命令中的样例路径替换为待校验的文件路径。摘要模式可以接收暂未填写 `scriptDigest` 的资产包草稿。它输出各集剧本摘要和各子资产内容摘要，待填写进对应包。项目资产包发布后，分镜采用生成时实际使用的子资产摘要。全文档校验根据正文、资产允许范围、每镜引用和声明版本核对两种包，并使用小李的规则检查正式结构、逐镜时长、对白与原文覆盖。结构、跨集、错场和依赖错误返回非零退出码。对白、引用歧义与连续性等内容提示在输出 `warnings` 中保留给作者复核。

本地联校需要提供含对应集和依赖版本的资产清单。小李能从目标项目上次的来源记录补齐局部包依赖，所以分镜可以稍后单独导入。

## 打包与导入

审校和离线联校通过后，用 Python 3.9 或更高版本运行[打包工具](../scripts/pack-production.py)。指定小李本机服务地址、目标项目和本批实际交付的 JSON。工具用准备写入 ZIP 的同一批内容调用实际导入预检，收到 `canCommit: true` 后才发布正式 ZIP。

```powershell
python scripts/pack-production.py --server http://127.0.0.1:5679 --project project-example "交付/第三集制作包.zip" 项目资产.json 第003集分镜.json
```

已有项目必须传入实际的 `--project` ID。为新项目制作时用 `--new-project`，小李会按来源编号新建或复用同来源项目。命令输出实际预检的项目 ID 和结果，记入 `共享/交接.md`。若正式文件或目标项目变化，重新校验并打包。

ZIP 根目录平铺本批资产和分镜 JSON。仅交付资产时传一份资产 JSON。已有来源记录且依赖已齐全时，可只打包本批分镜 JSON。每批 JSON 合计最多 128 MiB，最多 2001 份。离线联校借用的完整资产清单、历史批次、中间文件和媒体留在本地。

在目标项目里打开「导入 Codex 制作包」，选择一个 ZIP，完成「去重并预检」后点「确认导入」。已有的散装 JSON 也可以在这个入口多选导入。

## 小李短剧导入预检

导入预检会在目标项目的现有状态下重算逐镜匹配，并检查已有分镜、活动任务和手工改动。预检只返回报告，无项目写入。离线 `valid: true` 只表示通过本地校验。隔离项目的预检可用于定位问题，已有目标项目仍须通过自身的导入预检。

打包工具会输出阻塞项。先按集、段、镜和原文修正错配。例如当镜留在大堂时，在画面说明中描述掌柜的动作，把仅在原对白中转述的客房留在原台词里。已有内容冲突须按已确认的选择传入 `--decision=冲突编号=import` 或 `--decision=冲突编号=keep`，再重跑打包命令。若报错需要登录，打包工具可从 `DRAMA_CODEX_PREVIEW_COOKIE` 环境变量读取已授权的本机站点会话，仅发送到指定本机地址。会话凭证只通过受信任的本地方式提供，避免写入命令参数、日志或交接文件。

```powershell
python scripts/pack-production.py --server http://127.0.0.1:5679 --project project-example --decision=episode:e003=import "交付/第三集制作包.zip" 项目资产.json 第003集分镜.json
```

预检未通过或无法运行时，待验 JSON 留在分集目录，交接中记录阻塞项及下一步。缺图和缺参考音频属于预检通过后的素材制作，由小李短剧处理。
