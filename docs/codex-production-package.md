# Codex 制作包格式 v1

使用 UTF-8 JSON。一个项目维护一份 `codex-assets` 数据及每集一份 `codex-storyboard` 数据。文件名可自定。同批文件必须使用相同的 `projectKey`。先用以下样例验证格式和导入流程。

正式交付将本批 JSON 放进一个普通 ZIP。打开目标项目，在「导入 Codex 制作包」里选中 ZIP，完成预检后确认导入。导入器也接受直接多选 JSON。支持标准存储或 Deflate 压缩，包内 JSON 解压后合计最多 128 MiB。资产图片、声音和视频在小李短剧内处理。

- [项目资产包](../backend/tests/fixtures/codex-production/assets.json)
- [第三集分镜包](../backend/tests/fixtures/codex-production/e03.json)
- [第四集分镜包](../backend/tests/fixtures/codex-production/e04.json)

## 在已有项目中导入分集

先打开要接收分集的项目，再同时选择项目资产包与本次分镜包，点击「去重并预检」。工作台不提供另建项目的导入选项；按包内集号新增或更新分集。

预检先核对项目现有资产。同一主体的同一版本复用已有记录、图片与声音，包内编号变化也不会直接再建一份；「初版v1」「剧中版」等通用标签不代表新的外观。没有媒体冲突的历史重复记录列为「合并重复」，其分镜、声音和来源引用一并转到保留记录。明确的换装、易容、昼夜版本分别保留；多个已有版本或媒体不能确定时阻止自动合并。预检显示复用、新增及合并数量，确认导入后才统一落库。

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

片段最长 30 秒，逐镜时长的和必须等于片段时长。无台词的镜头按现有业务模板表达。每个逐镜画面或发声引用要附同一场次的原文证据，且资产包须登记该场的相应用途。带画外音的人只填发声引用；在台词中被谈及的人保留在原台词与提及记录中。有多场的片段可在 `scene` 明确写明镜头区间及场次。独立音效的文字同时写入可编辑 `prompt` 的音效位置，便于在视频制作中继续用；真实音频由小李处理。

## 计算摘要与校验

在仓库根目录运行，依赖已安装的后端 `tsx`。

```powershell
node --import ./backend/node_modules/tsx/dist/loader.mjs backend/scripts/validate-codex-production.ts --digests 资产包.json
node --import ./backend/node_modules/tsx/dist/loader.mjs backend/scripts/validate-codex-production.ts 资产包.json 第三集分镜.json 第四集分镜.json
```

摘要模式可以接收暂未填写 `scriptDigest` 的资产包草稿。它输出各集剧本摘要和各子资产内容摘要，待填写进对应包。项目资产包发布后，分镜采用生成时实际使用的子资产摘要。全文档校验根据正文、资产允许范围、每镜引用和声明版本核对两种包，并使用小李的规则检查正式结构、逐镜时长、对白与原文覆盖。结构、跨集、错场和依赖错误返回非零退出码。对白、引用歧义与连续性等内容提示在输出 `warnings` 中保留给作者复核。

本地联校需要提供含对应集和依赖版本的资产清单。小李能从目标项目上次的来源记录补齐局部包依赖，所以分镜可以稍后单独导入。导入预检会另外检查活动任务、现有分镜、已有媒体和手工改动。
