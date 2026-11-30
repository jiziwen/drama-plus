# 即梦 API 视频生成

在「设置 → AI 服务 → 视频」选择「即梦 API」，填写即梦 API 控制台签发的 Access Key 和 Secret Key，保存后在视频生成时选择该服务和模型。编辑配置时，Secret Key 留空会保留原密钥；更换 Access Key 时需同时填写新的 Secret Key。密钥由服务端签名使用，不会在配置读取结果中返回。

此接入使用文档中的 `direct_model` 视频生成能力，支持 Seedance 2.5、2.5 Flash、2.0、2.0 Fast 和 2.0 Mini。即梦 API 使用独立 Token 计费，与现有「即梦积分」CLI 配置分开。各模型支持的时长、分辨率及参考素材数量不同，提交时会检查。

参考素材必须能被即梦服务访问。本地上传的素材需要配置 `PUBLIC_BASE_URL` 为外网可访问的服务地址；已有公网素材链接可直接使用。生成完成后服务端会下载视频到本地存储，因为上游链接有有效期和访问限制。

接口文档：[即梦 API 开发者文档](https://bytedance.larkoffice.com/wiki/BDD9wjDZjiyQIPkI52ichaE0nhh)。该接入面向独立视频生成；文档中的短剧 Agent 剧本解析、角色及分镜设计等分步流程尚未接入。
