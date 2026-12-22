import type {
  DramaScriptWorkflowMode,
  DramaSkillItem,
  DramaSkillStage,
} from '~/utils/dramaSkills'

export type DramaWorkspaceMode = 'team-zero-code' | 'local-repo'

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
) {
  const scopeText = scopeMode === 'trial1'
    ? '先只试跑第 1 集验收效果'
    : scopeMode === 'trial'
      ? '先试跑第 1-3 集验收效果'
      : scopeMode === 'custom'
        ? (customScope.trim() || '指定集数')
        : '处理全部未完成集数（先检查断点自动跳过已完成部分）'

  const cliName = workspaceMode === 'team-zero-code' ? 'node drama-bridge.mjs' : 'drama-plus-bridge'
  const onlineFlag = workspaceMode === 'local-repo' && destination === 'online' ? ' --online' : ''
  const targetLabel = destination === 'online' ? '线上项目' : '当前站点项目'

  const deliveryText = destination === 'pack'
    ? '完成后打包产出对应的 .drama-pack.json'
    : `每步完成后通过 ${cliName} push-pack${onlineFlag} 直推到${targetLabel}`

  const finalPushText = destination === 'pack'
    ? '打包产出对应的 .drama-pack.json'
    : `通过 ${cliName} push-pack${onlineFlag} 直推到${targetLabel}`

  return { scopeText, deliveryText, finalPushText }
}

function buildTeamBootstrapBlock(opts: {
  serverOrigin?: string
  bindCode?: string
  novelFileName?: string
  needsNovelPull?: boolean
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
  lines.push('- 若对话中我要求修改或沉淀 Skill 规则，改完本地 `TUNING.md` 后请先问我“直接更新团队共用规则，还是另存为个人副本”，确认后用 `node drama-bridge.mjs push-skill` 写回网页。')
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
  const { scopeText, deliveryText, finalPushText } = formatRunScopeAndDest(
    opts.scopeMode,
    opts.customScope,
    opts.destination,
    wsMode,
  )
  const novelFileName = extractFileName(opts.novelRelPath)
  const bridgeRef = wsMode === 'team-zero-code' ? 'node drama-bridge.mjs' : 'drama-plus-bridge'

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
    corePrompt = `请使用 Skill【${opts.skill.displayName}】（${opts.skill.relDir}/SKILL.md，并优先遵守同目录 TUNING.md 启用项）配合 ${bridgeRef} 执行《${title}》的【${stageName}】${novelClause}：锁定画风「${style}」，范围：${scopeText}，${deliveryText}。`
  }

  if (wsMode !== 'team-zero-code') return corePrompt

  const bootstrap = buildTeamBootstrapBlock({
    serverOrigin: opts.serverOrigin,
    bindCode: opts.bindCode,
    novelFileName,
    needsNovelPull: opts.skill.stage === 'novel' && Boolean(novelFileName),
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
  const { scopeText, deliveryText, finalPushText } = formatRunScopeAndDest(
    opts.scopeMode,
    opts.customScope,
    opts.destination,
    wsMode,
  )
  const novelFileName = extractFileName(opts.novelRelPath)
  const bridgeRef = wsMode === 'team-zero-code' ? 'node drama-bridge.mjs' : 'drama-plus-bridge'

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
      '【分步验收铁律】本次只执行当前未完成的那一步（若无剧本则只跑第 1 步转剧本并推送），跑完当前这步后必须立即暂停、等我验收确认后再继续下一步，严禁一口气自动连跑三步！（严格遵守各目录 TUNING.md 启用项）',
    ]
  }

  if (wsMode === 'team-zero-code') {
    lines.push(
      '',
      buildTeamBootstrapBlock({
        serverOrigin: opts.serverOrigin,
        bindCode: opts.bindCode,
        novelFileName,
        needsNovelPull: Boolean(novelFileName),
      }),
    )
  }

  return lines.join('\n')
}
