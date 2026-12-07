# Drama Pack v1 格式规范

极简、人类可读、零冗余哈希的外部制作导入协议。支持单文件 `.json`，或将 `drama-pack.json` 与 `images/`、`audio/` 打包为 `.zip`。

## 顶层结构

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `schema` | `"drama-pack-v1"` | 是 | 固定协议版本号 |
| `project` | object | 否 | `{ title?, stylePreset? }`，供预览提示或新建参考 |
| `assets` | array | 是 | 本批用到的全部项目资产（导入时按 `kind + (assetIdentity \|\| name)` 自动去重复用） |
| `episodes` | array | 是 | 1 集或多集数据（导入时按 `number` 新建或更新） |

## `assets[]` 资产对象

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `name` | string | 是 | 资产唯一显示名，直接对应分镜中的 `@资产名` |
| `kind` | `"character" \| "scene" \| "prop" \| "creature"` | 是 | 资产分类 |
| `assetIdentity` | string | 否 | 稳定身份标识，多造型/日夜版建议用 `"主体｜版本"`（如 `"元宝｜常态"`） |
| `aliases` | string[] | 否 | 常见别称（便于匹配识别） |
| `imagePrompt` | string | 条件必填 | 100% 自包含生图提示词；若未提供 `imageFile` 则必填 |
| `imageFile` | string | 否 | 本地参考图路径（打包为 ZIP 后为 `images/xxx.png`，支持 png/jpg/jpeg/webp） |
| `voiceDescription` | string | 否 | 仅 `character`/`creature`：音色与表演描述，供站内生成试音 |
| `voiceMode` | `"reference" \| "model"` | 否 | 仅 `character`/`creature`：默认 `"reference"`；填 `"model"` 可直接用视频模型配音 |
| `audioFile` | string | 否 | 仅 `character`/`creature`：本地参考音频路径（打包为 ZIP 后为 `audio/xxx.mp3\|wav`） |

## `episodes[]` 分集对象

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `number` | integer (>=1) | 是 | 集号（第几集） |
| `title` | string | 是 | 分集标题 |
| `script` | string | 是 | 本集完整剧本正文 |
| `assetNames` | string[] | 否 | 本集可用资产名清单；省略时导入器自动从 `segments` 的 `@资产名` 中推导 |
| `segments` | array | 是 | 本集全部视频分镜片段（顺序即播放顺序） |

## `episodes[].segments[]` 分镜片段对象

| 字段 | 类型 | 必填 | 说明 |
| --- | --- | --- | --- |
| `title` | string | 是 | 片段标题（如 `"第1段·砸笼蒙冤"`） |
| `duration` | integer (1–30) | 是 | 片段总时长（优先 30 秒，自然断点可低于 30 秒） |
| `summary` | string | 否 | 片段剧情概要 |
| `combat` | boolean | 否 | 是否强动作/打斗片段，默认 `false` |
| `assetNames` | string[] | 否 | 额外显式关联的资产名；正文中所有 `@资产名` 会自动解析绑定 |
| `prompt` | string | 是 | 完整分镜正文（按 `分镜X（总时长：T秒）` + `镜头NN（As-Bs）` + `@资产名` + `【配音指令】` 编排） |

## 最小合法示例

```json
{
  "schema": "drama-pack-v1",
  "project": {
    "title": "二球流浪记",
    "stylePreset": "realistic"
  },
  "assets": [
    {
      "name": "元宝",
      "kind": "character",
      "assetIdentity": "元宝｜常态",
      "imagePrompt": "超写实电影级棚拍宠物三视图（正面、侧面、背面全身），纯白背景无文字，发腮圆润的棕橘黑虎斑肥猫，白下巴白胸口，四只白手套爪，冷面眼神。",
      "voiceDescription": "30岁左右冷面毒舌青年男声，低沉松弛，带世故嫌弃感。",
      "voiceMode": "model",
      "imageFile": "images/元宝_三视图.png"
    },
    {
      "name": "老张家院落",
      "kind": "scene",
      "assetIdentity": "老张家院落｜日景",
      "imagePrompt": "超写实电影级农村院落场景定场图，上午晴朗自然光，水泥地、青砖高墙、院角竹棚，无人物和动物。"
    }
  ],
  "episodes": [
    {
      "number": 1,
      "title": "救狗把自己搭进去，还焊死了？！",
      "script": "第 1 场 · 村头老张家院落（上午 · 外）\n...",
      "segments": [
        {
          "title": "第1段·砸笼蒙冤",
          "duration": 30,
          "summary": "老张砸笼栽赃，元宝冷眼旁观",
          "prompt": "分镜1（总时长：30秒）\n场景：@老张家院落（唯一空间）\n画面风格：电影级真人超写实，自然日光，真实毛发质感。\n\n镜头01（0s-5s）\n中近景平拍，@老张家院落 院墙顶上，@元宝 揣着白手套前爪冷冷往下瞥。\n【配音指令】：@元宝｜（动物频道心声，保持自然神态不对人话口型，冷漠）：“少往自己脸上贴金，咱俩很熟吗？”\n\n镜头02（5s-30s）\n...\n【配音指令】：无台词"
        }
      ]
    }
  ]
}
```
