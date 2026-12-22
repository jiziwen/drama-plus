<div align="center">

# 🎥 漫剧老李 · 韩系电影感全流程 Skill

**只做 Seedance 2.5 + 16:9 横屏的韩系写实人像电影感导演系统**

`V6.9.8-CUSTOM v4.3.4` ｜ 八格定妆 ｜ 一场一风 ｜ 原生分块投喂词 ｜ K1~K16 机检

![Version](https://img.shields.io/badge/V6.9.8--CUSTOM-v4.3.4-6a5acd?style=for-the-badge)
![Model](https://img.shields.io/badge/%E6%A8%A1%E5%9E%8B-Seedance%202.5%20only-9d4edd?style=for-the-badge)
![Ratio](https://img.shields.io/badge/%E7%94%BB%E5%B9%85-16%3A9-38bdf8?style=for-the-badge)
![Look](https://img.shields.io/badge/LOOK-ARRI%20ALEXA%20LF-0ea5e9?style=for-the-badge)
![QC](https://img.shields.io/badge/%E6%9C%BA%E6%A3%80-K1~K16-fb7185?style=for-the-badge)
![License](https://img.shields.io/badge/License-MIT-ffca3a?style=for-the-badge)

</div>

> **一句话**：流程照 6.9.8，形态照参考剧。**只做 Seedance 2.5 + 16:9 横屏**，其余分支全部剔除。

## 🧭 这是什么

专为 **Seedance 2.5（16:9 横屏）** 构建的**韩系写实人像电影感** AI 短剧全流程导演系统，贯通「剧本开发 → 八格人物 / 电影级场景 / 灰底道具资产 → 动态风影分镜 → 原生分块投喂词 → K1~K16 机检」全链路。

核心锁定：**ARRI ALEXA LF 实拍级光学质感**、**一场一风动态树影**、**物理防穿帮四锁**，开箱即用。

以 V6.9.8 全流程方法论为底座，把**一集参考剧的全部提示词产物**（总文档四模块 + 三类原生投喂词 + 运镜写法 + 资产图版式）固化成规则，输出形态完全对标那一集。

## 🔒 生成硬契约（输出前逐条核对）

| # | 契约 | 判定 |
|:---:|:---|:---|
| 1 | **单段 25–30 秒**（默认 28–30s） | 禁止 8s / 16s / 22s 段；8s 仅限单镜特写 / 片头 / 片尾 |
| 2 | **段内镜数**：25s ≥10 镜、28s ≥11、30s ≥12 | 单镜 ≤6s，平均 ≤4s；镜数不够拆长镜，不拆段 |
| 3 | **台词容量** 4 字/秒 | 25s≈100 字、30s≈120 字；超了删冗并句提速，禁止拆段 |
| 4 | **段缝只允许换机位硬切** | 两侧机位或景别必须不同、不越轴；禁空镜过渡 / 叠化 / 动作接 / 声音桥 |
| 5 | **正文写完必扫** | 创面、破损、尘雾、上半身、情绪结果词——按 `custom/02` §③-bis 对照表替换，镜数时码不动 |

## 📋 出厂锁定

| 维度 | 内容 |
|---|---|
| **目标模型** | **Seedance 2.5**（唯一）。2.0 / 即梦 / MiniMax H3 已全部移除 |
| **画幅** | **16:9 横屏**（唯一）。9:16 / 21:9 / 1:1 已移除，不再询问 |
| **交付主件** | 《全项目资产与分镜提示词总文档》四模块纯文本 md |
| **投喂格式** | 三类原生分块：一镜到底 / 长段多镜 / 紧凑文戏 |
| **镜行语法** | `镜头15｜00:21.5—00:23.0｜1.5秒` + `［景别+主体｜机位运动｜75mm，T3.2］` + `**光影：**` / `**同期声／切点：**` |
| **运镜** | 「方位 + 带幅度限定的动作」两段式，禁空词「XX 镜头」「变焦」 |
| **资产引用** | `参考资产：` + 资产名称逐字引用；不写节点 ID（真实画布节点为可选分支） |
| **资产图** | **八格拼版**：正/侧/背全身带头 + 妆容 / 侧脸发饰 / 发髻背面 / 眼部 / 鞋履，灰底无文字 |
| **LOOK 锁** | ARRI ALEXA LF + Cooke S4/i + Kodak VISION3 / 24fps 1/48 / 低饱和墨青灰绿炭黑 / 全片无 BGM 无字幕 |
| **出稿自检** | 三条硬判据：结构齐备 / 段长与镜长达标 / 段缝硬切（人工过） |

## ✨ 保留的完整创作能力

剧本五阶门控 · 台词七维诊断 · 语速自检 · FACS 微表情引擎（AU 化 / 真假笑 / 情绪配方）· 12 节拍情绪曲线 · 16 项资产锁 · 亲缘资产推导 · 2×2 顶视空间机位（CAM1~CAM4）· 15 秒动作戏 PREVIS（R1/R2/R3）· 段缝末态继承 · 旁白独白编织 · 空间调度与质检门禁 · 画布自动化对接。

## 🚀 快速开始（给 AI 助手）

1. 读 `SKILL.md`。**A（模型 = 2.5）、B（画幅 = 16:9）已固定，直接开工**，不再问；
2. 多段任务按 **D · 段缝衔接 = 换机位硬切** 执行（不问方式、唯一方式）；
3. P1 剧本 → P2 资产包（角色走八格拼版）→ P3 分镜 → **P4 原生分块投喂词** → P5 质检；
4. 出稿必须跑本地机检，FAIL 清零才交付。

**常用指令**：`/定制投喂词` · `/全局规则` · `/资产图词` · `/总文档` · `/节点映射` · `/合规改写` · `/定制自检` · `/铺画布`，以及保留的 `/写剧本` `/台词诊断` `/数字资产包` `/做分镜` `/语速自检` `/微表情` `/审查`

## 📦 安装

与主线包并存，方法标识 `short-drama-director-custom`，**不覆盖** `short-drama-director`。

```bash
# 把本目录放入技能目录即可（Windows / WorkBuddy 用户级）
# C:/Users/<用户名>/.workbuddy/skills/short-drama-director-custom/
```

> ⚠️ 解压请用资源管理器 / 7-Zip / Bandizip——Git Bash 自带 `unzip` 不认 UTF-8 文件名标志，会把中文名解成乱码。

## 🧱 结构

```
short-drama-director-custom/
├── SKILL.md                     # 总控（A/B 已固定 + 六阶段 + 法则 + 指令路由）
├── references/                  # 27 份方法论规则库（已剔 H3 与画幅路由）
├── custom/                      # 交付形态层
│   ├── 00-定制形态总纲与冲突裁决表.md   # ★21 条裁决（最高优先级）
│   ├── 01-全局LOOK锁.md
│   ├── 02-原生投喂词格式.md
│   ├── 03-资产图规范.md
│   ├── 04-总文档四模块模板.md
│   ├── 05-node资产引用.md
│   ├── 06-合规改写与生产参数.md
│   ├── 07-运镜与镜头语言规范.md         # ★运镜权威
│   ├── 08-参考片节奏规范.md             # ★节奏权威：镜长 / 声段 / 语域
│   ├── 09-动态天气与风动唯美规范.md     # ★天气风动权威
│   └── 10-画布铺板规范.md               # ★画布权威：即梦原生画布铺板
└── README.md / LICENSE
```

## 🧾 合规声明

- **无凭据**：包内不含任何账号、密钥、授权头或接口凭证；
- **无第三方素材**：不附带任何影视片段、截图、音频或字体；节奏与光影数值均为本包自测量值；
- **资产全 AI 生成**：角色与场景参考图一律由 AI/CG 生成，不使用现实人物影像；
- **无受力细节**：只写接触、受力、位移与环境反应，不写创面、器官与极端后果；
- **无平台词表**：不列举任何平台高危词，避免文档自身成为命中源。

## 📄 License

[MIT](./LICENSE) · 供创作学习使用；输出内容须自行遵守所在平台的内容规范与素材授权要求。

---

## 🇬🇧 English Overview

A Korean-cinematic, live-action-portrait director system **for Seedance 2.5 at 16:9 only** — script → eight-panel character / cinematic scene / grey-background prop assets → dynamic light-and-wind storyboard → native chunked feed prompts → K1–K16 output checks.

**Locked at build time**

- Model: Seedance 2.5 (only) · Aspect: 16:9 (only)
- Look: ARRI ALEXA LF + Cooke S4/i + Kodak VISION3 · 24 fps 1/48 · low-saturation ink-teal / grey-green / charcoal · no BGM, no subtitles
- Character sheets: eight-panel (front/side/back full-body with head + makeup / side profile with hair ornament / back of bun / eyes / footwear), grey background, no text
- Segment: 25–30 s · 10–15 shots per segment · ≤6 s per shot
- Seams: hard camera cut only (different camera position or shot size, no axis crossing)

**Install**: copy the folder into your skills directory as `short-drama-director-custom`; it coexists with `short-drama-director`.

**Package**: pure rule pack — Markdown only, no scripts, no samples, no credentials. **License**: MIT.
