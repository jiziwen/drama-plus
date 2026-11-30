# 第001–024集资产修订说明

修订候选 `/tmp/drama-ep001-024-assets-revised.json` 基于 `/tmp/drama-ep001-024-assets.json`，未覆盖输入；机器摘要在 `/tmp/drama-ep001-024-revised-digests.json`。角色原有ID保持，所有剧本及其摘要保持不变；第6、7、8集追加对应原句取证，第6、8集分别增加一项可用道具。

依据第7集曹敬“他是曹敬”、唐长老“木屑落在唐长老脚边。他低下头”、王知县“洛女侠，曹公子。……他抬手请两人落座”、无骨老人“他退回椅前坐下”等上下文，统一将 `cao-jing-default`、`tang-elder-default`、`wang-magistrate-default`、`wugu-elder-default` 和 `wugu-elder-black-robe` 图词与声线改成男性；其他音色、语速和口音为试音建议。第8集交易行老者“老者的手……他闭上眼”支持更新 `trading-hall-elder-default` 图词及男声。

第6集洛晓晓“长剑出鞘”“把剑收回鞘中”提供 `luo-sword-sheath-default` 独立剑鞘真实证据；原 `luo-sword-default` 未变，第6集分镜应把鞘与剑按镜头绑定并落实拔剑、收剑动作。第8集夏叶“把点心放回盘中”支持新增 `tavern-pastry-plate-008-default`；不要把点心直接放桌上。

六项改动后的既有资产摘要及两项新增资产摘要：

- `cao-jing-default`: `9d2b948ef5f62eb40d89152909b64b356df6947b666979401bf1abb39c8b87d2`
- `wugu-elder-default`: `0620b69ec12912121f08d1fe2e6f0b257e81f807b54f49b171379e2b462b0d3f`
- `tang-elder-default`: `3431f21bd77125644a3f87a8f7b4e6df3b05e7ccf01e6ebecb1500938ee7d6f0`
- `wang-magistrate-default`: `e58ab4484ef334c6a21d45f1082d4e45ed1670b141a0f4c2a88f1d8d3141fd6e`
- `wugu-elder-black-robe`: `68f67d31e251c5561c3568e82c093df01332cd42c08adf66f6a8dd96b18e3b0c`
- `trading-hall-elder-default`: `69b8898b152b5ed9439539d382986adb0b0bbe6c7e2ee232e08728aff95c96d6`
- `luo-sword-sheath-default`: `e601de0e6e9d59f227d0028a91c734953dddc7c189cdb429b566c3cfa6f82b90`
- `tavern-pastry-plate-008-default`: `d4a3a936e9bd3d89dbe049e25918146dfb457f0385c9b7328ddc1628abe89072`

技能目录离线联校：第2集v4 `valid:true`、零警告；第3集v6 `valid:true`、保留此前已定位的3条店小二匹配警告；第4集v4和第5集旧分镜均因曹敬、无骨老人两个依赖摘要失配而 `valid:false`。须修订这些分镜及以后受影响分镜的依赖，并同步更新对白的声音描述和提示词再重渲染联校；只改摘要不能同步旧文案。以上不代表目标项目导入或实际声音/图片生成验证。

第9集复核后补充两项独立道具，避免改写已被其他集依赖的客房资产：`linan-rocking-chair-009-default`（`12359a26b6389e742d9d54b42db47b01d5b77055b41ac430a9de452c0a8a30ae`）有9-1床侧位置及9-2摇动的原文证据；`linan-candied-fruit-plates-009-default`（`326899aaffd6ca85c76aea63b1ba1e5668436d83080b727abe66acf394a5af81`）有9-3几碟蜜饯证据。后续分镜要实现在床侧摇动、两碗糖芋苗、几碟蜜饯、两块枣糕，以及被吃空和碗勺交接；没有明确形制的夹取工具不作硬性指定。更新后与第2集v4联校仍 `valid:true`，0警告。
