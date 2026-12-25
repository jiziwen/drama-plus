import type {
  DramaScriptWorkflowMode,
  DramaSkillItem,
  DramaSkillStage,
} from '~/utils/dramaSkills'

export type DramaWorkspaceMode = 'team-zero-code' | 'local-repo'

export function isLocalStudioOrigin(rawOrigin?: string): boolean {
  const clean = String(rawOrigin || '').trim().replace(/\/+$/u, '')
  if (!clean) return false
  try {
    const u = new URL(clean)
    const h = u.hostname.toLowerCase().replace(/^\[|\]$/gu, '')
    return (
      h === 'localhost'
      || h === '127.0.0.1'
      || h === '0.0.0.0'
      || h === '::1'
      || h.endsWith('.local')
      || /^192\.168\.\d+\.\d+$/u.test(h)
      || /^10\.\d+\.\d+\.\d+$/u.test(h)
      || /^172\.(?:1[6-9]|2\d|3[01])\.\d+\.\d+$/u.test(h)
    )
  } catch {
    return false
  }
}

const STAGE_TITLES: Record<DramaSkillStage, string> = {
  novel: '小说转剧本',
  assets: '剧本提资产',
  storyboard: '转分镜',
}

function stageLabel(stage: DramaSkillStage): string {
  return STAGE_TITLES[stage] || stage
}

export function formatRunScopeAndDest(
  scopeMode: 'all' | 'trial1' | 'trial' | 'custom',
  customScope: string,
  destination: 'local' | 'online' | 'pack',
  workspaceMode: DramaWorkspaceMode = 'team-zero-code',
  serverOrigin?: string,
) {
  const isLocalSite = serverOrigin ? isLocalStudioOrigin(serverOrigin) : true
  // Online sites strictly enforce pushing only to the online site itself
  const effectiveDest: 'local' | 'online' | 'pack' = isLocalSite ? destination : 'local'
  const effectiveWs: DramaWorkspaceMode = isLocalSite ? workspaceMode : 'team-zero-code'

  const scopeText = scopeMode === 'trial1'
    ? '先只试跑第 1 集验收效果'
    : scopeMode === 'trial'
      ? '先试跑第 1-3 集验收效果'
      : scopeMode === 'custom'
        ? (customScope.trim() || '指定集数')
        : '处理全部未完成集数（已做完的集数自动跳过）'

  const cliName = effectiveWs === 'team-zero-code' ? 'node drama-bridge.mjs' : 'drama-plus-bridge'
  const onlineFlag = effectiveDest === 'online' ? ' --online' : ''
  const targetLabel = !isLocalSite
    ? '当前线上项目'
    : effectiveDest === 'online'
      ? '线上项目 (https://shuiqing.tech)'
      : '本机项目'

  const deliveryText = effectiveDest === 'pack'
    ? '完成后打包产出对应的 .drama-pack.json'
    : `每步完成后通过 ${cliName} push-pack${onlineFlag} 直推到${targetLabel}`

  const finalPushText = effectiveDest === 'pack'
    ? '打包产出对应的 .drama-pack.json'
    : `通过 ${cliName} push-pack${onlineFlag} 直推到${targetLabel}`

  return { scopeText, deliveryText, finalPushText, effectiveDest, effectiveWs }
}

function buildTeamBootstrapBlock(opts: {
  serverOrigin?: string
  bindCode?: string
  novelFileName?: string
  needsNovelPull?: boolean
  crossPushOnline?: boolean
}): string {
  const origin = (opts.serverOrigin || 'https://shuiqing.tech').replace(/\/+$/u, '')
  const code = opts.bindCode || '<点击复制时自动签发15分钟免登录绑定码>'
  const hasRealCode = Boolean(opts.bindCode && !opts.bindCode.startsWith('<'))
  const bridgeDownloadUrl = hasRealCode
    ? `${origin}/api/v1/drama-skills/bridge.mjs?code=${encodeURIComponent(code)}`
    : `${origin}/api/v1/drama-skills/bridge.mjs`

  // Cross-platform one-liner using Node built-in fetch (works identically on macOS zsh & Windows PowerShell/CMD without curl alias traps)
  const bootstrapCmd = hasRealCode
    ? `node -e "const fs=require('fs');(async()=>{if(!fs.existsSync('drama-bridge.mjs')){const r=await fetch('${bridgeDownloadUrl}');if(!r.ok)throw new Error('HTTP '+r.status);fs.writeFileSync('drama-bridge.mjs',await r.text());}})()" && node drama-bridge.mjs sync --server "${origin}" --code "${code}"`
    : `node drama-bridge.mjs sync`

  const lines = [
    '【零代码工作区自动同步（纯 Node · 无需仓库源码与 Python）】',
    `- 请先在当前工作目录执行一次规则与画风同步（若本地已有生效凭证可直接 \`node drama-bridge.mjs sync\`；首次或凭证过期请执行下方自举同步）：`,
    `  \`${bootstrapCmd}\``,
  ]
  if (opts.needsNovelPull && opts.novelFileName) {
    lines.push(`- 同步完成后拉取本剧小说原文：\`node drama-bridge.mjs pull-novel --novel "${opts.novelFileName}"\`（自动落盘至 \`data/agy-studio/novels/${opts.novelFileName}\`）`)
  }
  if (opts.crossPushOnline) {
    lines.push('- 本次在本机拉取规则与小说，最终制作包通过 `node drama-bridge.mjs push-pack --online ...` 跨环境直推线上 `https://shuiqing.tech`（凭证按域名独立并存、互不覆盖；若本机尚未保存过线上凭证，请提示我在线上站点复制一次绑定码执行 `bind --server "https://shuiqing.tech" --code <线上绑定码> --no-sync`）。')
  }
  const isLocalSite = isLocalStudioOrigin(origin)
  if (isLocalSite) {
    lines.push('- 若对话中我要求修改任何 Skill 规则、配置或 `scripts/*` 执行脚本（无论是加调优要求、改 SKILL.md 参考文档，还是改 `.mjs`/`.js`/`.py` 校验执行文件），改完本地文件后请立即自动执行 `node drama-bridge.mjs push-skill --stage <novel|assets|storyboard> --id <skillId>` 推回网页（除非我明确要求另存为新副本才加 `--as-copy`），并提醒我可在网页「短剧工坊」右侧实时查看「原来是啥 ↔ 现在改成了啥」对比与一键撤回。')
  } else {
    lines.push('- 【一文件夹一沙盒 · 线上只读母本与本地自由调优】当前连接的是线上站点：允许你在**当前本地文件夹**内根据我的要求自由修改 `.agents/skills/**`、`TUNING.md` 及 `.agents/qa-gates.json`（仅对本文件夹生效，后续 `sync` 会自动识别并保留你在本文件夹的本地修改，换另一个新文件夹拉取则仍是线上最新标准严规则）；但严禁执行 `push-skill` 写回线上公共规则库（服务端已拦截），最终创作成果仅通过 `push-pack` / `patch-*` 推送到「04 剧本转视频」。')
  }
  return lines.join('\n')
}

function extractFileName(relPath?: string): string | undefined {
  if (!relPath) return undefined
  const parts = relPath.replace(/\\/gu, '/').split('/')
  return parts[parts.length - 1] || undefined
}

export function buildDramaSkillRunPrompt(opts: {
  skill: DramaSkillItem
  dramaTitle: string
  novelRelPath?: string
  styleName: string
  scopeMode: 'all' | 'trial1' | 'trial' | 'custom'
  customScope: string
  destination: 'local' | 'online' | 'pack'
  scriptWorkflowMode?: DramaScriptWorkflowMode
  workspaceMode?: DramaWorkspaceMode
  serverOrigin?: string
  bindCode?: string
}): string {
  const wsMode = opts.workspaceMode ?? 'team-zero-code'
  const isCoCreate = opts.skill.stage === 'novel' && opts.scriptWorkflowMode === 'co-create'
  const title = opts.dramaTitle.trim() || (isCoCreate ? '待定新剧' : '未命名短剧')
  const style = opts.styleName.trim() || '待选画风'
  const stageName = stageLabel(opts.skill.stage)
  const { scopeText, deliveryText, finalPushText, effectiveDest, effectiveWs } = formatRunScopeAndDest(
    opts.scopeMode,
    opts.customScope,
    opts.destination,
    wsMode,
    opts.serverOrigin,
  )
  const novelFileName = extractFileName(opts.novelRelPath)
  const bridgeRef = effectiveWs === 'team-zero-code' ? 'node drama-bridge.mjs' : 'drama-plus-bridge'

  let corePrompt: string
  if (isCoCreate) {
    const sourceClause = opts.novelRelPath
      ? `参考小说原文路径 ${opts.novelRelPath}`
      : '暂不读取固定目录小说，从对话共创开始（我也可以随时在对话中补充梗概或素材）'
    corePrompt = `请使用 Skill【${opts.skill.displayName}】（${opts.skill.relDir}/SKILL.md，并优先遵守同目录 TUNING.md 启用项）配合 ${bridgeRef} 推进《${title}》的【${stageName}】（锁定画风「${style}」，范围：${scopeText}，${sourceClause}）。【先聊剧本再推送】本轮请先不要直接写盘、打包或推送！先和我讨论剧情方向、人物设定、分集大纲或出样稿，按我的反馈修改打磨；直到我明确确认“定稿并推送”后，再按该 Skill 标准格式写盘、跑完纯 Node 校验并${finalPushText}。`
  } else {
    const novelClause = opts.skill.stage === 'novel' && opts.novelRelPath
      ? `，小说原文读取固定路径 ${opts.novelRelPath}`
      : ''
    const batchGuard = opts.skill.stage === 'novel'
      ? '【按需懒加载省Token + 防偷懒门禁】仅加载本次指定的这 1 个剧本 Skill（严禁读取提资产/转分镜或空间调度文档）；按单集切片每次最多写 1–2 集即落盘校验，严禁概括删减原著动作与对白。'
      : opts.skill.stage === 'assets'
        ? '【按需懒加载省Token + 防偷懒门禁】仅加载本次指定的这 1 个资产 Skill（严禁读取剧本/分镜或空间调度文档）；按每批 6–8 项分批写盘，100% 覆盖剧本场头声明资产，严禁简写标签。'
        : '【按单集懒加载省Token + 空间状态表与“检写分离”硬门禁】严格每次只写 1 集分镜，仅加载本分镜 Skill、spatial-blocking-director-skill.md 以及当集单集切片（scripts-live/epNNN.md 与 ep_briefs/epNNN_brief.md）；动笔前必先将本集 10 字段《场景空间状态表》落盘至 storyboard-out/_work/epNNN_spatial_state.md（表仅留本地排调度，禁把表格符号粘入视频提示词），再对照该表在每段写出自包含自然语言「空间站位基准」（四维朝向+间距+五要素路径+左右手道具，禁模糊词），同场连戏（A→B 接 B）末 0.8–1.2s 单拆无声同轴全景写明【承接上镜末态】锁死原姿原位（异场严禁乱加）；初稿备份后派独立只读子 Agent（在子会话内拿 _work/epNNN_spatial_state.md 对账分镜出 A~H 清单，禁写文件），写入方仅按清单定点修站位（严禁改剧情与台词一字一句），跑通 verify-blocking-fix 零改台词锁并复检 PASS 后推送。'
    corePrompt = `请使用 Skill【${opts.skill.displayName}】（${opts.skill.relDir}/SKILL.md，并优先遵守同目录 TUNING.md 启用项）配合 ${bridgeRef} 执行《${title}》的【${stageName}】${novelClause}：锁定画风「${style}」，范围：${scopeText}，${deliveryText}。${batchGuard}`
  }

  if (effectiveWs !== 'team-zero-code') return corePrompt

  const bootstrap = buildTeamBootstrapBlock({
    serverOrigin: opts.serverOrigin,
    bindCode: opts.bindCode,
    novelFileName,
    needsNovelPull: opts.skill.stage === 'novel' && Boolean(novelFileName),
    crossPushOnline: effectiveDest === 'online' && Boolean(opts.serverOrigin && isLocalStudioOrigin(opts.serverOrigin)),
  })
  return `${corePrompt}\n\n${bootstrap}`
}

export function buildDramaSuiteRunPrompt(opts: {
  suiteName: string
  novelSkill: DramaSkillItem
  assetsSkill: DramaSkillItem
  storyboardSkill: DramaSkillItem
  dramaTitle: string
  novelRelPath?: string
  styleName: string
  scopeMode: 'all' | 'trial1' | 'trial' | 'custom'
  customScope: string
  destination: 'local' | 'online' | 'pack'
  scriptWorkflowMode?: DramaScriptWorkflowMode
  workspaceMode?: DramaWorkspaceMode
  serverOrigin?: string
  bindCode?: string
}): string {
  const wsMode = opts.workspaceMode ?? 'team-zero-code'
  const isCoCreate = opts.scriptWorkflowMode === 'co-create'
  const title = opts.dramaTitle.trim() || (isCoCreate ? '待定新剧' : '未命名短剧')
  const style = opts.styleName.trim() || '待选画风'
  const { scopeText, deliveryText, finalPushText, effectiveDest, effectiveWs } = formatRunScopeAndDest(
    opts.scopeMode,
    opts.customScope,
    opts.destination,
    wsMode,
    opts.serverOrigin,
  )
  const novelFileName = extractFileName(opts.novelRelPath)
  const bridgeRef = effectiveWs === 'team-zero-code' ? 'node drama-bridge.mjs' : 'drama-plus-bridge'

  let lines: string[]
  if (isCoCreate) {
    const sourceLine = opts.novelRelPath
      ? `- 参考小说原文路径：${opts.novelRelPath}（先一起聊改编方向与分集方案，暂不直接落盘推送）`
      : '- 剧本来源：不读取固定目录小说，先在对话中共同构思剧本（也可由我随后在对话里补充梗概或素材）'

    lines = [
      `请按整套预设【${opts.suiteName}】配合 ${bridgeRef} 推进短剧《${title}》（模式：先聊剧本再推送，锁定画风「${style}」，范围：${scopeText}，定稿后${finalPushText}）：`,
      sourceLine,
      `1. 转剧本：${opts.novelSkill.displayName}（${opts.novelSkill.relDir}/SKILL.md）`,
      `2. 提资产：${opts.assetsSkill.displayName}（${opts.assetsSkill.relDir}/SKILL.md）`,
      `3. 转分镜：${opts.storyboardSkill.displayName}（${opts.storyboardSkill.relDir}/SKILL.md，先 pull-project 拉取真实资产白名单）`,
      '【先聊剧本再推送 + 分步验收铁律】第 1 步先不要直接写盘、打包或推送！请先和我聊题材、人物、大纲或改编方向（可先出大纲/样稿反复打磨），直到我明确说“定稿并推送”后，再按第 1 步 Skill 标准格式写盘、跑完纯 Node 校验并推送；推完第 1 步后必须立即暂停等我验收，后续第 2、3 步同样每步暂停确认，严禁一口气自动连跑三步！（严格遵守各目录 TUNING.md 启用项）',
    ]
  } else {
    const novelLine = opts.novelRelPath
      ? `- 小说原文路径：${opts.novelRelPath}`
      : '- 小说原文：自动从固定目录 data/agy-studio/novels/ 按书名匹配（或通过 novels / pull-novel 从站点拉取）'

    lines = [
      `请按整套预设【${opts.suiteName}】配合 ${bridgeRef} 推进短剧《${title}》（锁定画风「${style}」，范围：${scopeText}，${deliveryText}）：`,
      novelLine,
      `1. 转剧本：${opts.novelSkill.displayName}（${opts.novelSkill.relDir}/SKILL.md）`,
      `2. 提资产：${opts.assetsSkill.displayName}（${opts.assetsSkill.relDir}/SKILL.md）`,
      `3. 转分镜：${opts.storyboardSkill.displayName}（${opts.storyboardSkill.relDir}/SKILL.md，先 pull-project 拉取真实资产白名单）`,
      '【分步验收 + 按阶段懒加载省Token铁律】本次只执行当前未完成的那 1 步，且严禁提前读取尚未执行的后续阶段 Skill 或其他未选流派（跑第 1 步转剧本或第 2 步提资产时严禁加载第 3 步分镜 Skill 与空间调度文档；跑完当前步立即暂停等我验收，严禁连跑三步！严格遵守当前步 TUNING.md 启用项）。',
      '【小批量限产与单集按需加载门禁】剧本按单集切片每次最多写 1–2 集、资产每批 6–8 项；仅当进入第 3 步转分镜时才每次处理 1 集（只读当集 scripts-live/epNNN.md + ep_briefs/epNNN_brief.md + spatial-blocking-director-skill.md 写出自包含空间站位与双向末 1 秒【承接上镜末态】尾镜，并在独立只读子 Agent 会话内跑 A~H 穿帮清单 → 定点修站位 → verify-blocking-fix 锁死剧情台词零改动后推送）。',
    ]
  }

  if (effectiveWs === 'team-zero-code') {
    lines.push(
      '',
      buildTeamBootstrapBlock({
        serverOrigin: opts.serverOrigin,
        bindCode: opts.bindCode,
        novelFileName,
        needsNovelPull: Boolean(novelFileName),
        crossPushOnline: effectiveDest === 'online' && Boolean(opts.serverOrigin && isLocalStudioOrigin(opts.serverOrigin)),
      }),
    )
  }

  return lines.join('\n')
}

export function buildQuickConnectWorkspacePrompt(opts?: {
  serverOrigin?: string
  bindCode?: string
}): string {
  const origin = (opts?.serverOrigin || 'https://shuiqing.tech').replace(/\/+$/u, '')
  const code = opts?.bindCode || '<点击复制时自动签发15分钟免登录绑定码>'
  const hasRealCode = Boolean(opts?.bindCode && !opts.bindCode.startsWith('<'))
  const bridgeDownloadUrl = hasRealCode
    ? `${origin}/api/v1/drama-skills/bridge.mjs?code=${encodeURIComponent(code)}`
    : `${origin}/api/v1/drama-skills/bridge.mjs`

  const bootstrapCmd = hasRealCode
    ? `node -e "const fs=require('fs');(async()=>{if(!fs.existsSync('drama-bridge.mjs')){const r=await fetch('${bridgeDownloadUrl}');if(!r.ok)throw new Error('HTTP '+r.status);fs.writeFileSync('drama-bridge.mjs',await r.text());}})()" && node drama-bridge.mjs sync --server "${origin}" --code "${code}"`
    : `node drama-bridge.mjs sync`

  const isLocalSite = isLocalStudioOrigin(origin)
  if (!isLocalSite) {
    return [
      '请把当前空文件夹连接为我的「小李短剧 AI 工作台」（纯 Node 零代码模式，无需项目源码与 Python）：',
      '1. 先在当前目录执行下方命令，自动拉取单文件桥接器 `drama-bridge.mjs` 以及网站上的全部三段创作规则、参考文档、纯 Node 校验/打包脚本与全局画风预设：',
      `   \`${bootstrapCmd}\``,
      '2. 若当前目录还没有 `AGENTS.md`，请顺手生成一份简短的本地 `AGENTS.md` 备忘：注明后续在此目录对话先跑 `node drama-bridge.mjs sync` 拉取线上新增规则（已在本文件夹本地修改过的文件会自动保留不覆盖）；允许在本文件夹内根据我的要求自由修改 `.agents/skills/**`、`TUNING.md` 与 `.agents/qa-gates.json` 调教本文件夹专属规则，但【线上公共库保护】严禁执行 `push-skill` 写回线上，最终创作成果仅通过 `push-pack` / `patch-*` 推送到「04 剧本转视频」。',
      '3. 同步完成后，请先不要自动开跑任何剧本，用简短大白话告诉我已连接就绪，并问我今天想做什么：',
      '   - ① 开一部新短剧（先陪我聊剧本共创，或拉取小说直接转剧本并推到剧本转视频）；',
      '   - ② 继续推进我账号下已有的短剧项目（可先用 `node drama-bridge.mjs projects` 列出供我选择）；',
      '   - ③ 在本文件夹内单独调整或解读某套创作规则（改动仅保存在当前文件夹，不影响线上公共母本和其他文件夹）。',
    ].join('\n')
  }

  return [
    '请把当前空文件夹连接为我的「小李短剧 AI 工作台」（纯 Node 零代码模式，无需项目源码与 Python）：',
    '1. 先在当前目录执行下方命令，自动拉取单文件桥接器 `drama-bridge.mjs` 以及网站上的全部三段创作规则、参考文档、纯 Node 校验/打包脚本与全局画风预设：',
    `   \`${bootstrapCmd}\``,
    '2. 若当前目录还没有 `AGENTS.md`，请顺手生成一份简短的本地 `AGENTS.md` 备忘：注明后续在此目录对话先跑 `node drama-bridge.mjs sync` 保持最新；凡修改任何 `.agents/skills/<01-script|02-assets|03-storyboard>/<id>/` 下的规则文档或 `scripts/*` 执行文件后，必须立即自动执行 `node drama-bridge.mjs push-skill --stage <novel|assets|storyboard> --id <id>` 推回网站。',
    '3. 同步完成后，请先不要自动开跑任何剧本，用简短大白话告诉我已连接就绪，并问我今天想做什么：',
    '   - ① 查看或修改某套创作规则/配置（改完你自动推回网站，我在网页上实时看「原来是啥 ↔ 现在改成了啥」对比）；',
    '   - ② 开一部新短剧（先陪我聊剧本共创，或拉取小说直接转剧本）；',
    '   - ③ 继续推进我账号下已有的短剧项目（可先用 `node drama-bridge.mjs projects` 列出供我选择）。',
  ].join('\n')
}

export function buildInstallPushSkillPrompt(opts?: {
  serverOrigin?: string
  bindCode?: string
}): string {
  const origin = (opts?.serverOrigin || 'https://shuiqing.tech').replace(/\/+$/u, '')
  const code = opts?.bindCode || '<点击复制时自动签发15分钟免登录绑定码>'
  const hasRealCode = Boolean(opts?.bindCode && !opts.bindCode.startsWith('<'))
  const bundleUrl = hasRealCode
    ? `${origin}/api/v1/drama-skills/push-skill/bundle?code=${encodeURIComponent(code)}`
    : `${origin}/api/v1/drama-skills/push-skill/bundle`

  const installNodeOneLiner = hasRealCode
    ? `node -e "const fs=require('fs'),os=require('os'),p=require('path'),{execFileSync}=require('child_process');(async()=>{const r=await fetch('${bundleUrl}');if(!r.ok)throw new Error('HTTP '+r.status);const d=(await r.json()).data;const home=os.homedir();const roots=[p.join(home,'.agents','skills','drama-plus-push')];if(fs.existsSync(p.join(home,'.codex')))roots.push(p.join(home,'.codex','skills','drama-plus-push'));if(fs.existsSync(p.join(home,'.claude')))roots.push(p.join(home,'.claude','skills','drama-plus-push'));for(const dir of roots){for(const f of d.files){const fp=p.join(dir,f.path);fs.mkdirSync(p.dirname(fp),{recursive:true});fs.writeFileSync(fp,f.content,'utf8');}}const mainDir=roots[0];execFileSync(process.execPath,[p.join(mainDir,'scripts','drama-bridge.mjs'),'bind','--server','${origin}','--code','${code}','--no-sync'],{cwd:mainDir,stdio:'inherit'});const cfg=p.join(mainDir,'.drama-bridge.json');if(fs.existsSync(cfg)){for(const dir of roots.slice(1))fs.copyFileSync(cfg,p.join(dir,'.drama-bridge.json'));}console.log('INSTALLED_TO:',roots.join(', '));})()"`
    : `node -e "/* 请从网页点击「一键复制安装口令」生成带 15 分钟绑定码的安装命令 */"`

  return [
    '请帮我全局安装「小李短剧万能推送器（drama-plus-push）」Skill，并绑定我的小李短剧账号（纯 Node 零依赖，无需项目源码与 Python）：',
    '1. 直接执行下方一键安装命令（会自动把 `drama-plus-push` 装到本机全局 Skill 目录 `~/.agents/skills/drama-plus-push`，若装有 Codex / Claude Code 会同步放一份，并自动绑定当前站点凭证）：',
    `   \`${installNodeOneLiner}\``,
    '2. 安装完成后验证一下连接是否通畅：`node ~/.agents/skills/drama-plus-push/scripts/drama-bridge.mjs projects`（Windows 请用 `%USERPROFILE%\\.agents\\skills\\drama-plus-push\\scripts\\drama-bridge.mjs`）。',
    '3. 验证通过后用一句大白话告诉我「小李短剧万能推送器已装好！以后不管用什么方式或什么 Skill 聊完剧本、资产或分镜，只要对我说一句『推到小李短剧』，我就会在不改内容的前提下帮你转成标准格式直接推到 04 剧本转视频」。',
  ].join('\n')
}
