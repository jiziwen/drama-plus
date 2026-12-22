<div align="center">

# 🌸 小苏记 · 唯美资产分镜全流程 Skill

**女性向唯美高氛围 · 纯资产提示词 + 16:9 分镜投喂词 · 零编剧层**

`V1.3.0` ｜ 16:9 横屏 ｜ Seedance 2.5（≤30s）/ 2.0（15s 一拆二）｜ 纯规则包

![Version](https://img.shields.io/badge/version-V1.3.0-f472b6?style=for-the-badge)
![Scope](https://img.shields.io/badge/%E8%8C%83%E5%9B%B4-%E9%9B%B6%E7%BC%96%E5%89%A7%E5%B1%82%20%C2%B7%20%E8%B5%84%E4%BA%A7%2B%E5%88%86%E9%95%9C-c084fc?style=for-the-badge)
![Ratio](https://img.shields.io/badge/%E7%94%BB%E5%B9%85-16%3A9-38bdf8?style=for-the-badge)
![Model](https://img.shields.io/badge/%E6%A8%A1%E5%9E%8B-Seedance%202.5%20%7C%202.0-818cf8?style=for-the-badge)
![QC](https://img.shields.io/badge/%E6%9C%BA%E6%A3%80-C1~C87-fb7185?style=for-the-badge)

</div>

> **一句话**：你给小说、剧本或已有分镜，它只做两件事——**把资产锁成一条通用提示词，把画面锁成能直接投喂的 16:9 视频提示词**。不写剧本、不改故事。

---

## 🧭 这是什么

一套专为对标「小苏记」（如《柠语入夏》）**唯美治愈 / 甜苦女性向**视觉风格定制的 **资产 + 分镜提示词专精系统**。与全流程包不同，本技能**彻底剥离上游编剧层**：不构思剧情、不改人物，只负责把已有文本转成两样可直接使用的东西：

| 产出 | 形态 | 说明 |
|:---|:---|:---|
| **① 资产提示词** | 每项资产 **1 条单一代码块** | 角色 / 场景 / 道具各一条，内置专属五色 HEX 色卡，GPT-image / MJ / 即梦一稿通用，**不拆中英文两份** |
| **② 分镜视频提示词** | 七段式投喂单元 | 含《素材接线单》+ 逐段参考图挂载表，适配 Seedance 2.5 / 2.0 |

## 🔒 三条出厂硬锁

| 锁 | 内容 | 说明 |
|:---:|:---|:---|
| **画风锁 · 通道 C** | 5500K 正午清澈浅暖白日光 `#FAF8F2` / `#DBDCD4` + 冷灰暗部 `#232324`，**1:5 高反差** | 发丝穿梭明暗光区联动 · 窗纱间歇流动遮挡 · 全镜横向飘飞白色发光浮尘 · 2.5D 半厚涂手绘肌理 |
| **构图锁** | **纯单人构图**，禁点名画外他角 | 男主低沉磁性气泡贴耳苏音锁 |
| **模型双档** | Seedance **2.5**（单段 ≤30s）/ **2.0**（≤15s，2.5 母本同源一拆二） | 开工二选一锁定，画幅固定 16:9 |

## ✨ 看点在哪

- **五大场景光学光彩组合**：G1 晴日奶油逆光 / G2 黄昏琥珀 / G3 夜色雨后街灯散景 / G4 冷雨玻璃水珠 / G5 深夜单灯 × 冷月光，按剧本时段自动匹配。
- **一场一风 · 四档风动**：动态树影、双人迎风发丝、前景虚化飞叶，氛围不是滤镜，是写进提示词的物理运动。
- **生理微动态链**：轻颤 → 泛红 → 缩脖颈进高领，微表情落到可拍的身体反应。
- **机位库**：纯手部特写、窗外高空俯窥，配合**高级三维动态运镜网格**（弧线环绕 / 缓慢升降 / 平滑摇移 / 视差横移 / 呼吸移焦，动态占比 **≥75%~85%**）。
- **防穿帮底座**：中文场景锚点、双标方位 `C62`、跨段切景别 + 换机位硬切 `C31` / `C32a`、`G8` 跨段空间交接卡、`G7` 逐段挂载表、`C1~C87` 门内机检。
- **直铺画布**：md 定稿后按 `canvas-laying-spec.md` 把资产、投喂单元、镜行铺成画布节点（md 是真相、画布是视图；无画布权限时输出铺板清单）。

## ⚙️ 怎么用

1. 读 `SKILL.md`，按 **P0 前置固化** 确认画风通道与模型档；
2. 喂入小说章节 / 成型剧本 / 已有分镜；
3. **P2 资产**：角色、场景、道具各出 1 条通用提示词；
4. **P4 分镜**：逐段七段式投喂词 + 接线单 + 挂载表；
5. 按 `references/feed-gates-and-cleanup.md` 与 `qc-and-continuity-single-ep.md` 逐条自检后交付。

**常用指令**：`/资产提示词` · `/分镜` · `/光影增补` · `/风动` · `/接线单` · `/铺画布` · `/自检`

## 📦 结构

```
xiaosuji-aesthetic-asset-storyboard/
├── SKILL.md                    # 主控：P0 固化 · 资产 · 分镜 · 自检路由
├── MANIFEST.md                 # 文件清单与 SHA-256 指纹
├── README.md / LICENSE
└── references/                 # 26 份规则库
    ├── aesthetic-atmosphere-light-wind.md   # 氛围 / 光影 / 风动权威
    ├── character-portrait-templates.md      # 角色资产模板
    ├── scene-grid-template.md               # 场景网格
    ├── prop-template.md                     # 道具模板
    ├── color-card-and-image-models.md       # 五色卡与出图模型
    ├── short-drama-camera-system.md         # 机位与运镜
    ├── segment-splicing-sd25.md             # 分段与衔接
    ├── cross-segment-spatial-handoff.md     # 跨段空间交接（G8）
    ├── blooper-prevention-playbook.md       # 穿帮防治
    ├── feed-gates-and-cleanup.md            # 投喂闸门与清洗
    └── …                                    # 其余 16 份
```

## 🧾 包体声明

本包为**纯规则包**：只含 Markdown 规则、索引与判据，**不含可执行脚本、不含任何成稿示例、不含凭据与第三方素材**。机检 / 闸门 / 契约核销为可选组件，由执行者在本地自行实现。

## 📄 License

[MIT](./LICENSE) · 供创作与学习使用；输出内容须自行遵守所在平台的内容规范与素材授权要求。

---

## 🇬🇧 English Overview

A female-oriented, aesthetic, high-atmosphere **asset + storyboard prompt system** with **no screenwriting layer**: it never writes or rewrites the story — it turns an existing novel chapter, script or storyboard into (1) one universal asset prompt per asset and (2) feed-ready 16:9 storyboard prompts.

**Locked at build time**

- Aspect: 16:9 · Model: Seedance 2.5 (≤30 s) / 2.0 (≤15 s, split from the 2.5 master)
- Style channel C: 5500 K clear noon light `#FAF8F2` / `#DBDCD4` + cool grey shadows `#232324`, 1:5 contrast
- Composition: single-subject only; no off-screen characters may be named
- Asset prompts: one code block per asset, built-in five-colour HEX card, reusable across GPT-image / MJ / Jimeng
- Five scene light recipes (G1–G5) · one-wind-per-scene in four strengths · 3-D dynamic camera ≥75–85%
- Anti-blooper base: G7 per-segment mount table, G8 cross-segment handoff, C1–C87 in-pack criteria

**Install**: copy the folder into your skills directory as `xiaosuji-aesthetic-asset-storyboard`.

**Package**: pure rule pack — Markdown only, no scripts, no samples, no credentials. **License**: MIT.
