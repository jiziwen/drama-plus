import fs from 'node:fs'
import path from 'node:path'

export interface BriefAssetItem {
  name: string
  kind: string
  isCrowd?: boolean
  hasImage: boolean
  hasVoice: boolean
  visualCue: string
  spatialRef: string
  sourceEpisodes?: readonly number[]
}

export interface BriefStyleProfileLike {
  name: string
  mode: string
  qualityHeader: string
  combatQualityHeader: string
  vfxDirective: string
  forbiddenTerms: readonly string[]
}

export function extractAssetSpatialReferenceSummary(kind: string, rawPrompt?: string | null): string {
  let text = String(rawPrompt || '').trim()
  if (!text) return ''

  text = text.replace(/^\[0\.[^\]]*\][^\n]*\r?\n?/u, '')
  text = text
    .replace(/^【正向提示词】\s*/u, '')
    .replace(/^(?:16:9|1:1|9:16|4:3|3:2)[^，,。；\n]{0,36}?(?:三宫格|三视图|单体|群像)?设定图[，,。；\s]*/u, '')
    .replace(/\s+/gu, ' ')
    .trim()

  const maxChars = kind === 'scene' ? 240 : (kind === 'prop' || kind === 'creature') ? 160 : 120
  return text.length > maxChars ? `${text.slice(0, maxChars - 1)}…` : text
}

function renderStyleAndAssetsSection(params: {
  heading: string
  styleProfile: BriefStyleProfileLike
  items: readonly BriefAssetItem[]
  tipLine?: string
  maxSpatialEntries?: number
}): string {
  const { heading, styleProfile, items, tipLine, maxSpatialEntries } = params
  const sceneItems = items.filter(i => i.kind === 'scene' && i.spatialRef)
  const propItems = items.filter(i => (i.kind === 'prop' || i.kind === 'creature') && i.spatialRef)
  const cap = maxSpatialEntries ?? Number.POSITIVE_INFINITY

  const lines: string[] = [
    `# ${heading}`,
    ...(tipLine ? [`> ${tipLine}`, ''] : []),
    `- **视觉类型**：${styleProfile.name}（\`${styleProfile.mode}\`）`,
    `- **常规段必用画质头**：\`${styleProfile.qualityHeader}\``,
    `- **战斗/战损段画质头**：\`${styleProfile.combatQualityHeader}\``,
    `- **特效与打斗铁律**：${styleProfile.vfxDirective}`,
    ...(styleProfile.forbiddenTerms.length ? [`- **反串风禁用词**：${styleProfile.forbiddenTerms.join(' / ')}`] : []),
    '',
    `## 真实资产白名单（共 ${items.length} 项，分镜内所有 @资产名 必须 100% 命中下表）`,
    ...items.map(i => `- \`@${i.name}\` (${i.kind}${i.hasImage ? ' · 已生图' : ' · 待生图'})`),
  ]

  if (sceneItems.length > 0 || propItems.length > 0) {
    const shownScenes = sceneItems.slice(0, cap)
    const remainingCap = Math.max(0, cap - shownScenes.length)
    const shownProps = propItems.slice(0, remainingCap)
    lines.push(
      '',
      '## 场景与关键道具空间参考基准（排分镜立「空间站位基准」必对齐，严禁编造相反陈设方位）',
      ...shownScenes.map(s => `- **场景 \`@${s.name}\`**：${s.spatialRef}`),
      ...shownProps.map(p => `- **${p.kind === 'creature' ? '生物' : '道具'} \`@${p.name}\`**：${p.spatialRef}`),
    )
    const omitted = (sceneItems.length - shownScenes.length) + (propItems.length - shownProps.length)
    if (omitted > 0) {
      lines.push(`- *（其余 ${omitted} 项跨集资产已按单集拆分至 \`ep_briefs/epNNN_brief.md\`，写哪集只读哪集以节省 Token）*`)
    }
  }

  return `${lines.join('\n')}\n`
}

export function formatProjectAssetsBriefMarkdown(params: {
  projectTitle: string
  styleProfile: BriefStyleProfileLike
  items: readonly BriefAssetItem[]
  hasPerEpisodeBriefs?: boolean
}): string {
  const isLargeProject = params.items.length > 36 && params.hasPerEpisodeBriefs
  return renderStyleAndAssetsSection({
    heading: `《${params.projectTitle}》项目锁定画风与真实资产白名单`,
    styleProfile: params.styleProfile,
    items: params.items,
    tipLine: params.hasPerEpisodeBriefs
      ? '【省 Token 懒加载提示】生第 N 集分镜或派只读子 Agent 检查第 N 集时，请直接只读单集精简包 `storyboard-out/_pipeline/ep_briefs/epNNN_brief.md` + `scripts-live/epNNN.md`，无需加载全剧几十集剧本与未出场资产！'
      : undefined,
    maxSpatialEntries: isLargeProject ? 36 : undefined,
  })
}

export function writePerEpisodeAssetBriefs(params: {
  pipelineDir: string
  projectTitle: string
  styleProfile: BriefStyleProfileLike
  items: readonly BriefAssetItem[]
  episodes: ReadonlyArray<{ number?: number; title?: string; script?: string; confirmedScript?: string }>
}): string[] {
  const epBriefDir = path.join(params.pipelineDir, 'ep_briefs')
  fs.mkdirSync(epBriefDir, { recursive: true })
  const written: string[] = []

  params.episodes.forEach((ep, idx) => {
    const epNum = ep.number ?? idx + 1
    const script = (ep.script?.trim() || ep.confirmedScript?.trim() || '')
    if (!script) return

    const matched = params.items.filter((item) => {
      if (item.sourceEpisodes?.includes(epNum)) return true
      if (script.includes(item.name)) return true
      const baseName = item.name.split('_')[0]?.replace(/（群众）|\(群众\)/gu, '').trim()
      return Boolean(baseName && baseName.length >= 2 && script.includes(baseName))
    })

    const scopedItems = matched.length > 0 ? matched : params.items
    const pad = String(epNum).padStart(3, '0')
    const outFile = path.join(epBriefDir, `ep${pad}_brief.md`)
    fs.writeFileSync(
      outFile,
      renderStyleAndAssetsSection({
        heading: `《${params.projectTitle}》第 ${epNum} 集专属出场资产与空间参考简报（仅含本集关联 ${scopedItems.length}/${params.items.length} 项）`,
        styleProfile: params.styleProfile,
        items: scopedItems,
      }),
      'utf8',
    )
    written.push(outFile)
  })

  return written
}
