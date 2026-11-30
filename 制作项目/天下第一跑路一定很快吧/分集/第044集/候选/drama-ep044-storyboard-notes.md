# 第044集分镜候选说明

12段、65镜、256秒；45条对白与原稿逐字、按序比较一致。两场打斗分别只呈现原稿的一次枪光缴剑和一次飞剑被两指夹住，不添加回合；玉佩正面“平安喜乐”、背面“顺遂无忧”，转面过程与后续佩戴连续。场外方闲看投影后说赢，夏叶出场才获糕；团子从绿色瓶中出来并交给柳，接着双方携行离开。夏叶和方闲在44-04原文动作中说笑走近，画声均有证据，不编可辨话语。

`/tmp/drama-ep001-056-assets-ep037-044-proposal.json` 基于前版，增44-04柳湘灵白玉的未摘下连续性证据，以及方闲与夏叶“说笑走近”发声证据；共享台账未被覆盖。

`/tmp/drama-ep044-validation.json` valid=true，22条 DIALOGUE_CHANGED 和1条 DIALOGUE_MISSING：经只读调用当前 bundle 的 sourceDialogue 与 shotSpeech，原文第23句完整为“我还以为是‘明月入怀’那样的字眼。”（原稿用双弯引号），shotSpeech 却在内层右弯引号截断尾文，造成后续错位，证据 `/tmp/drama-ep044-parser-shot-dialogue.json`。另2条 SOURCE_ROLE_MISSING_VISUAL 对曹敬和明正卿的告警，分别来自僻静处提到曹敬、场末叙述下一场对手，原文并未使两人在各自场景实际入画。须修复解析并真实预检；不能用机检替代独立审校。

更新：当前新版离线 bundle 已修复内嵌引号截断；重校报告 `/tmp/drama-ep044-after-parser-validation.json` 不再有对白错位，仅保留两条对被提及角色的画面警告。
