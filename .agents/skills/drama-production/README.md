# 短剧制作与交付技能包

分享时发送整个 `skill` 文件夹。收件人把整个目录复制到目标 Codex 项目的 `.agents/skills/drama-production/`，确保 `SKILL.md` 就在该目录的第一层。打开该项目后，在 Codex 输入「用 `$drama-production` 处理这份剧本」并附上剧本。也可以直接让 Codex 读取包里的 [SKILL.md](SKILL.md)。

技能会确认新项目的题材，按集整理资产和分镜，每批交付一个小李短剧可直接导入的 ZIP。原版和修仙均按剧情落点确定段长，每段最多 30 秒，短段按实际时长收束。图片、录音和视频在小李短剧制作。包内的题材规则、提示词、格式、样例和本地工具可以随目录一同带走。

每部剧使用固定的本地制作目录，保存原稿、共享台账、分集草稿、正式交付及断点。新对话可以说「用 `$drama-production` 在 `D:/短剧制作/天下第一` 继续做第 4 集」。技能会先核对原项目及断点，再继续目标集。[制作目录与续作说明](references/production-work.md)

使用校验工具需 Node.js 22.13 或更高版本。打包和断点工具需 Python 3.9 或更高版本。打开终端并进入技能包目录，运行样例验收。

```text
node scripts/validate-codex-production.mjs examples/assets.json examples/e03.json examples/e04.json
```

离线样例通过时显示 2 集、6 个子资产、2 份分镜，`warnings` 为空。正式交付时使用[带导入预检的打包命令](references/production-package.md#打包与导入)，当实际目标项目预检通过后才发布 ZIP。摘要、场次、提示词草稿和断点命令的用法见包内说明。

- [技能入口](SKILL.md)
- [制作包格式和校验](references/production-package.md)
- [资产、大纲和分镜规则索引](references/rules/README.md)
- [随包工具的来源与许可证](licenses/README.md)
