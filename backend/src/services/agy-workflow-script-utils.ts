import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import type { ScriptVideoStylePreset } from './script-video-style.js'
import type { ScriptVideoProject, ScriptVideoStore } from './script-video-store.js'
import type { AgyWorkflowSkill } from './agy-workflow-skills.js'
import { resolveStoryboardStyleProfile, type StoryboardStyleProfile } from './agy-workflow-style.js'

export interface ParsedScriptEpisode {
  number: number
  title: string
  script: string
  sceneCount: number
}

export interface ParsedScriptAssetPreview {
  kind: 'character' | 'scene' | 'prop' | 'creature'
  name: string
  voice?: string
}

export interface PlannedEpisode {
  episode: number
  title: string
  startLine?: number
  endLine?: number
  sourceRange?: string
  sourceFile?: string
  notes?: string
}

export function parseStandardScriptEpisodes(text: string): ParsedScriptEpisode[] {
  const chunks = text.replace(/\r\n/g, '\n').split(/(?=^第\d+集[：:])/gmu)
  const out: ParsedScriptEpisode[] = []
  for (const chunk of chunks) {
    const trimmed = chunk.trim()
    if (!trimmed) continue
    const m = /^第(\d+)集[：:]\s*([^\n]+)/u.exec(trimmed)
    if (!m) continue
    const number = Number.parseInt(m[1]!, 10)
    const title = m[2]!.trim()
    const sceneMatches = trimmed.match(/^\*{0,2}场次\*{0,2}[：:]/gmu)
    out.push({ number, title, script: `${trimmed}\n`, sceneCount: sceneMatches?.length ?? 0 })
  }
  return out.sort((a, b) => a.number - b.number)
}

export function parseStandardScriptAssets(text: string): ParsedScriptAssetPreview[] {
  const seen = new Set<string>()
  const out: ParsedScriptAssetPreview[] = []
  const voices = new Map<string, string>()

  for (const line of text.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = line.trim()
    const vm = /^\*{0,2}音色\*{0,2}[：:]\s*(.+)$/u.exec(trimmed)
    if (vm) {
      for (const item of vm[1]!.split('、')) {
        const eq = item.indexOf('＝')
        if (eq > 0) voices.set(item.slice(0, eq).trim(), item.slice(eq + 1).trim())
      }
      continue
    }
    const hm = /^\*{0,2}(人物|场景|道具|生物)\*{0,2}[：:]\s*(.+)$/u.exec(trimmed)
    if (!hm) continue
    const kindMap: Record<string, ParsedScriptAssetPreview['kind']> = {
      人物: 'character', 场景: 'scene', 道具: 'prop', 生物: 'creature',
    }
    const kind = kindMap[hm[1]!]!
    for (const raw of hm[2]!.split(/[、，,→]+|->/u)) {
      const name = raw.trim()
      if (!name || name === '无') continue
      const key = `${kind}:${name}`
      if (seen.has(key)) continue
      seen.add(key)
      const baseName = name.split('_')[0] || name
      out.push({ kind, name, ...(kind === 'character' && voices.get(baseName) ? { voice: voices.get(baseName) } : {}) })
    }
  }
  return out
}

export function readEpisodePlan(planPath: string): PlannedEpisode[] {
  if (!fs.existsSync(planPath)) return []
  try {
    const raw = JSON.parse(fs.readFileSync(planPath, 'utf8')) as { episodes?: unknown } | unknown[]
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.episodes) ? raw.episodes : []
    const out: PlannedEpisode[] = []
    for (let idx = 0; idx < list.length; idx++) {
      const item = list[idx]
      const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const num = Number(obj.episode ?? obj.number ?? idx + 1)
      if (!Number.isFinite(num) || num <= 0) continue
      const title = String(obj.title ?? `第${num}集`).trim()
      const startLine = Number(obj.startLine ?? obj.start_line)
      const endLine = Number(obj.endLine ?? obj.end_line)
      const sourceRange = typeof obj.sourceRange === 'string' ? obj.sourceRange : typeof obj.range === 'string' ? obj.range : undefined
      const notes = typeof obj.notes === 'string' ? obj.notes : typeof obj.summary === 'string' ? obj.summary : undefined
      out.push({
        episode: Math.round(num),
        title,
        ...(Number.isFinite(startLine) && startLine > 0 ? { startLine: Math.round(startLine) } : {}),
        ...(Number.isFinite(endLine) && endLine > 0 ? { endLine: Math.round(endLine) } : {}),
        ...(sourceRange ? { sourceRange } : {}),
        ...(notes ? { notes } : {}),
      })
    }
    return out.sort((a, b) => a.episode - b.episode)
  } catch {
    return []
  }
}

export function chunkItems<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

export async function pushStandardScriptToProject(params: {
  store: ScriptVideoStore
  projectTitle: string
  projectId?: string
  scriptText: string
  stylePreset?: ScriptVideoStylePreset
  owner?: { ownerUsername?: string | null; ownerGroupId?: string | null }
}): Promise<{ projectId: string; projectTitle: string; episodeCount: number; episodeIds: string[] }> {
  const episodes = parseStandardScriptEpisodes(params.scriptText)
  if (episodes.length === 0) {
    throw new Error('剧本中未识别到有效的「第N集：标题」格式，请先生成或核对标准剧本')
  }

  if (params.projectId) {
    const project = await params.store.get(params.projectId)
    const existingByNum = new Map(project.episodes.map((ep, idx) => [ep.number ?? idx + 1, ep]))
    const updatedEpisodes = [...project.episodes]
    const addedIds: string[] = []
    for (const ep of episodes) {
      const cleanTitle = ep.title.replace(/^第\d+集[·：:\s]*/u, '').trim() || ep.title
      const existing = existingByNum.get(ep.number)
      if (existing) {
        existing.title = cleanTitle
        existing.script = ep.script
        addedIds.push(existing.id)
      } else {
        const newId = `episode-${randomUUID()}`
        updatedEpisodes.push({
          id: newId,
          number: ep.number,
          title: cleanTitle,
          script: ep.script,
          cards: [],
          confirmed: false,
          outlineConfirmed: false,
          stage: 'script',
          revision: 1,
        } as unknown as typeof updatedEpisodes[number])
        addedIds.push(newId)
      }
    }
    project.episodes = updatedEpisodes
    if (params.stylePreset) {
      project.settings = { ...project.settings, stylePreset: params.stylePreset }
    }
    await params.store.update(project.id, project, project.revision)
    return { projectId: project.id, projectTitle: project.title, episodeCount: episodes.length, episodeIds: addedIds }
  }

  const newId = `project-${randomUUID()}`
  const created = await params.store.importScriptSnapshot(
    newId,
    {
      title: params.projectTitle.trim() || '新建短剧项目',
      episodes: episodes.map(ep => ({
        title: ep.title.replace(/^第\d+集[·：:\s]*/u, '').trim() || ep.title,
        script: ep.script,
      })),
      assets: [],
      stylePreset: (params.stylePreset ?? undefined) as unknown as Parameters<ScriptVideoStore['importScriptSnapshot']>[1]['stylePreset'],
    },
    params.owner,
  )
  return {
    projectId: created.id,
    projectTitle: created.title,
    episodeCount: created.episodes.length,
    episodeIds: created.episodes.map(e => e.id),
  }
}

export interface ExportedProjectAssetsWhitelist {
  jsonPath: string
  briefPath: string
  count: number
  crowdCount: number
  styleProfile: StoryboardStyleProfile
}

/**
 * Export real drama-plus project assets AND resolved visual style profile
 * so Storyboard Agents bind exact real `@资产名` and match the project's visual style
 * (e.g., photoreal live-action vs 3D CG) with 0 broken links and 0 style drift.
 */
export function exportProjectAssetsWhitelist(
  project: ScriptVideoProject,
  outDir: string,
): ExportedProjectAssetsWhitelist {
  const styleProfile = resolveStoryboardStyleProfile(project.settings?.stylePreset)
  const visualAssets = project.assets.filter(a => a.kind !== 'audio' && a.name?.trim())

  const items = visualAssets.map((a) => {
    const isCrowd = Boolean(a.isCrowd)
    const kind = isCrowd ? 'crowd' : a.kind
    const hasImage = Boolean(a.image?.trim() || (a.images && a.images.length > 0))
    const hasVoice = a.kind === 'character'
      ? (isCrowd || Boolean(a.voiceAudio?.url?.trim()) || a.voiceMode === 'model')
      : true
    const rawPrompt = (a.imagePrompt || a.description || '').replace(/\s+/gu, ' ').trim()
    const visualCue = rawPrompt.slice(0, 72)
    return {
      name: a.name.trim(),
      kind,
      isCrowd,
      hasImage,
      hasVoice,
      voiceMode: a.voiceMode || 'reference',
      visualCue,
    }
  })

  const pipelineDir = path.join(outDir, '_pipeline')
  fs.mkdirSync(pipelineDir, { recursive: true })
  const jsonPath = path.join(pipelineDir, 'project_assets_whitelist.json')
  const briefPath = path.join(pipelineDir, 'project_assets_brief.md')

  fs.writeFileSync(
    jsonPath,
    JSON.stringify({ projectId: project.id, projectTitle: project.title, total: items.length, styleProfile, assets: items }, null, 2),
    'utf8',
  )

  const groups: Array<{ title: string; list: typeof items }> = [
    { title: '场景（须严格使用以下 @真名）', list: items.filter(i => i.kind === 'scene') },
    { title: '人物（单人禁赘述外貌；同款制服 ≥2 人同框须加 3–4 字差异锚点）', list: items.filter(i => i.kind === 'character') },
    { title: '群众（已建档资产，在场时须前置 @ 绑定，根治群演双胞胎）', list: items.filter(i => i.kind === 'crowd') },
    { title: '道具（须严格使用以下 @真名）', list: items.filter(i => i.kind === 'prop') },
    { title: '生物（须严格使用以下 @真名）', list: items.filter(i => i.kind === 'creature') },
  ]

  const lines = [
    `# 《${project.title}》项目锁定画风与真实资产白名单`,
    '',
    `## 一、当前项目锁定画风（最高优先级，覆盖规范默认模板）`,
    `- **视觉类型**：${styleProfile.name}（\`${styleProfile.mode}\`）`,
    `- **常规段必用画质头**：\`${styleProfile.qualityHeader}\``,
    ...(styleProfile.combatQualityHeader !== styleProfile.qualityHeader ? [`- **真实战损/流血段可选画质头**：\`${styleProfile.combatQualityHeader}\``] : []),
    `- **特效与打斗铁律**：${styleProfile.vfxDirective}`,
    ...(styleProfile.forbiddenTerms.length ? [`- **严格反串风禁用词（出现即被硬门禁打回）**：${styleProfile.forbiddenTerms.join(' / ')}`] : []),
    '',
    `## 二、当前项目真实资产白名单（共 ${items.length} 项）`,
    '',
    items.length > 0
      ? '> 硬约束：分镜中所有 `@资产名` 必须 100% 命中下表真实名称（0 断链）；未列入下表的普通陈设或临时路人不加 `@`。'
      : '> 当前项目尚未提取资产，暂以剧本场头声明的四类标准资产名作为 `@` 白名单。',
    '',
  ]
  for (const g of groups) {
    if (g.list.length === 0) continue
    lines.push(`### ${g.title}（${g.list.length}）`)
    for (const item of g.list) {
      const status = item.hasImage ? '已配图' : '待配图'
      const cue = item.visualCue ? ` ｜ 特征摘要：${item.visualCue}` : ''
      lines.push(`- \`@${item.name}\` [${status}]${cue}`)
    }
    lines.push('')
  }
  fs.writeFileSync(briefPath, `${lines.join('\n')}\n`, 'utf8')

  return {
    jsonPath,
    briefPath,
    count: items.length,
    crowdCount: items.filter(i => i.isCrowd).length,
    styleProfile,
  }
}

/**
 * Dynamically classify any skill's `references/` files into compact must-reads (<= 48 KB)
 * vs large on-demand manuals (> 48 KB) so brand-new skills work zero-code without context bloat.
 */
export function classifySkillReferences(skill: AgyWorkflowSkill): {
  coreRefs: string[]
  onDemandRefs: string[]
} {
  const coreRefs: string[] = []
  const onDemandRefs: string[] = []
  for (const name of skill.references) {
    const full = path.join(skill.sourceDir, 'references', name)
    if (!fs.existsSync(full)) continue
    const size = fs.statSync(full).size
    if (size > 48 * 1024) onDemandRefs.push(full)
    else coreRefs.push(full)
  }
  return { coreRefs, onDemandRefs }
}

/**
 * Merge single-episode `drama-pack-v1` JSON files produced by any generic/custom storyboard skill
 * (zero-code fallback when the skill doesn't ship `qc_and_pack.py`).
 */
export function mergeGenericEpisodePacks(
  episodePackFiles: Array<{ episodeNumber: number; title: string; script: string; filePath: string }>,
  outMergedPath: string,
): void {
  const episodes: Array<Record<string, unknown>> = []
  for (const item of episodePackFiles) {
    if (!fs.existsSync(item.filePath)) {
      throw new Error(`第 ${item.episodeNumber} 集未生成分镜 JSON 文件：${item.filePath}`)
    }
    const raw = JSON.parse(fs.readFileSync(item.filePath, 'utf8')) as Record<string, unknown>
    if (Array.isArray(raw.episodes) && raw.episodes.length > 0) {
      for (const epObj of raw.episodes) {
        if (epObj && typeof epObj === 'object') {
          episodes.push({
            number: item.episodeNumber,
            title: item.title,
            script: item.script,
            ...(epObj as Record<string, unknown>),
          })
        }
      }
    } else if (Array.isArray(raw.segments)) {
      episodes.push({
        number: item.episodeNumber,
        title: typeof raw.title === 'string' && raw.title.trim() ? raw.title : item.title,
        script: item.script,
        assetNames: Array.isArray(raw.assetNames) ? raw.assetNames : [],
        segments: raw.segments,
      })
    } else {
      throw new Error(`第 ${item.episodeNumber} 集分镜 JSON 缺少 episodes 或 segments 字段：${item.filePath}`)
    }
  }
  episodes.sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0))
  fs.writeFileSync(
    outMergedPath,
    JSON.stringify({ schema: 'drama-pack-v1', assets: [], episodes }, null, 2),
    'utf8',
  )
}
