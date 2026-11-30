# 黑风造型修正与联校

修正版：`/tmp/drama-ep001-005-assets-revised.json`。以 `/tmp/drama-ep001-005-assets.json` 为输入，仅修改 `hei-feng-default` 的 `imagePrompt`：将无原文依据的“束发”改为“光头”；主体ID、造型ID、其他字段、其余资产及全部分集证据均不变。第5集原文“黑风拉起兜帽，遮住光头”提供跨集外貌依据；第4集未说明发型。原第5集 `hei-feng-bald-hood` 子版本保持不变，仍用于明确的光头及兜帽状态。未覆盖输入候选或共享台账。

`hei-feng-default` 资产摘要从 `dba23b9d7b8f606454ecea5f35f81ccf2f8cd753590b86355f4fb4fecef5a7f1` 变为 `080c7d414db8ef0ac0e5ffe7be00f5049fff1a650085cbb8fe136f97cdd4ddc5`；`hei-feng-bald-hood` 摘要保持 `e5a91605ab16f10298a1a31e86aad8dee030cbc29d22a71148d1090041d80009`，其余资产及全部剧本摘要不变。第4集使用 `hei-feng-default` 的分镜，在确认使用此版资产时须更新该依赖摘要并重新联校；第5集兜帽版摘要无变化。项目分集目录中目前没有名称匹配 `*分镜*.json` 且引用两个黑风资产ID的文件，后续实际分镜仍须检查。

在技能目录执行 `node scripts/validate-codex-production.mjs /tmp/drama-ep001-005-assets-revised.json /tmp/drama-ep002-storyboard.json`，结果 `valid:true`、`warnings:[]`。这是已提供的第2集分镜与修正版资产的离线联校，不代表第4、5集分镜已校验，也不是目标项目导入预检。
