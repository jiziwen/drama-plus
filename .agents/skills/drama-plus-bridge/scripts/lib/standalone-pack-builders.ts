import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { parseStandardScriptEpisodes } from './novel.js'
import {
  validateStage1AntiLaziness,
  validateStage2AntiLaziness,
  validateStage3AntiLazinessAndTailContinuity,
} from './pack-quality-gates.js'
import {
  assertValidDramaPackSchema,
  deriveStoryboardStyleProfile,
  episodeAssetSourceDigest,
  formatScriptVideoVoiceTemplate,
  normalizePackKey,
  resolveStandaloneStylePreset,
  type StandaloneDramaPack,
  type StandalonePackAsset,
  type StandalonePackEpisode,
  type StandaloneStylePreset,
  type StoryboardStyleProfile,
} from './standalone-style-and-schema.js'

const PLACEHOLDER_JUNK_RE = /(?:\bTODO\b|待补充|此处省略|【略】|\{\{[^{}]{1,60}\}\})/iu
const EXTERNAL_TEMPLATE_LEAK_RE = /(?:@(?:CHR|SCN|PRP|AUD)-[A-Za-z0-9_\u4e00-\u9fa5-]+|<node\b|&lt;node&gt;|\{\{[^{}]{1,60}\}\})/gu
const STRAY_LATIN_TAIL_ON_CJK_RE = /[\u4e00-\u9fa5][\u00c0-\u024f]+$/u
const ILLEGAL_ASSET_NAME_CHAR_RE = /[@`"'\r\n\t]/u
const DIALOGUE_COSTUME_LEAK_RE = /^△[^：\n]+_[^：\n]+[：:]\s*[“"「]?[^”"」\n]*[\u4e00-\u9fa5]{1,12}_[\u4e00-\u9fa5]{1,12}/gmu
const UNIVERSAL_GORE_400_RE = /血肉模糊|皮肉翻卷|残肢|断肢|内脏|开膛|脑浆|割喉/u

export interface RawAssetSpecItem {
  name: string
  kind: 'character' | 'scene' | 'prop' | 'creature'
  isCrowd?: boolean
  assetIdentity?: string
  aliases?: string[]
  episodeNumbers?: number[]
  baseAssetName?: string
  imagePrompt?: string
  fullImagePrompt?: string
  visualDescription?: string
  voiceTag?: string
  voiceDescription?: string
  confirmedVoiceAge?: 'child' | 'teen' | 'adult' | 'older_adult'
  voiceMode?: 'reference' | 'model'
}

function findUnnegatedForbiddenTerm(prompt: string, forbiddenTerms: readonly string[]): string | undefined {
  for (const term of forbiddenTerms) {
    const idx = prompt.indexOf(term)
    if (idx === -1) continue
    const before = prompt.slice(Math.max(0, idx - 14), idx)
    if (/(?:avoid\s+|禁止|拒绝|严禁|无|不含|不要)\s*$/iu.test(before)) continue
    return term
  }
  return undefined
}

export function validateStandaloneStage1Gate(
  episodes: readonly StandalonePackEpisode[],
  opts?: { workDir?: string },
): void {
  const errors: string[] = []
  if (!episodes.length) errors.push('剧本包为空：未包含任何分集')
  const seenNums = new Set<number>()
  for (const ep of episodes) {
    const label = `第 ${ep.number} 集（${ep.title}）`
    if (seenNums.has(ep.number)) errors.push(`${label} 存在重复集号 ${ep.number}`)
    seenNums.add(ep.number)
    const text = (ep.script || '').trim()
    if (text.length < 40) {
      errors.push(`${label} 剧本正文过短（${text.length} 字），疑似残缺稿`)
      continue
    }
    if (!/^\*{0,2}场次\*{0,2}[：:]/mu.test(text)) {
      errors.push(`${label} 缺少标准「**场次**：」场头结构，小李短剧无法按场识别`)
    }
    const junk = PLACEHOLDER_JUNK_RE.exec(text)
    if (junk) errors.push(`${label} 残留未完成占位符「${junk[0]}」`)
    const leak = DIALOGUE_COSTUME_LEAK_RE.exec(text)
    DIALOGUE_COSTUME_LEAK_RE.lastIndex = 0
    if (leak) errors.push(`${label} 口播台词内疑似混入「_服装」资产后缀：${leak[0].slice(0, 42)}`)
  }
  if (!errors.length) {
    errors.push(...validateStage1AntiLaziness(episodes, opts).errors)
  }
  if (errors.length) {
    throw new Error(`阶段 1 剧本包硬门禁拦截（共 ${errors.length} 处错误，已阻止打包/推送）：\n- ${errors.join('\n- ')}`)
  }
}

export function validateStandaloneStage2Gate(
  assets: readonly StandalonePackAsset[],
  opts?: { styleProfile?: StoryboardStyleProfile | null; scriptText?: string },
): void {
  const errors: string[] = []
  if (!assets.length) errors.push('资产包为空：未提取到任何资产')
  const forbiddenTerms = (opts?.styleProfile?.forbiddenTerms ?? []).filter(
    t => t !== '漫画冲击帧' && t !== '黑白红高反差',
  )
  for (const asset of assets) {
    const name = asset.name.trim()
    if (ILLEGAL_ASSET_NAME_CHAR_RE.test(name)) errors.push(`资产名「${name}」包含非法符号（禁止含 @、引号或反引号）`)
    if (STRAY_LATIN_TAIL_ON_CJK_RE.test(name)) errors.push(`资产名「${name}」末尾疑似误触乱码字符，请清理后再打包`)
    if (asset.kind !== 'audio') {
      const prompt = (asset.imagePrompt || '').trim()
      if (prompt.length < 20) errors.push(`资产「${name}」生图提示词过短（${prompt.length} 字）`)
      const junk = PLACEHOLDER_JUNK_RE.exec(prompt) || EXTERNAL_TEMPLATE_LEAK_RE.exec(prompt)
      EXTERNAL_TEMPLATE_LEAK_RE.lastIndex = 0
      if (junk) errors.push(`资产「${name}」生图提示词残留未替换模板占位符「${junk[0]}」`)
      const goreHit = UNIVERSAL_GORE_400_RE.exec(prompt)
      if (goreHit) errors.push(`资产「${name}」含平台通用 API-400 高危血腥违禁词「${goreHit[0]}」，请改用安全影视伤妆描述`)
      if (forbiddenTerms.length) {
        const hitTerm = findUnnegatedForbiddenTerm(prompt, forbiddenTerms)
        if (hitTerm) errors.push(`资产「${name}」与本剧锁定画风「${opts?.styleProfile?.name}」串台（混入冲突媒介词「${hitTerm}」）`)
      }
    }
  }
  if (!errors.length) {
    errors.push(...validateStage2AntiLaziness(assets, { scriptText: opts?.scriptText }).errors)
  }
  if (errors.length) {
    throw new Error(`阶段 2 资产包硬门禁拦截（共 ${errors.length} 处错误，已阻止打包/推送）：\n- ${errors.join('\n- ')}`)
  }
}

function extractPromptMentions(prompt: string, whitelistByNorm: Map<string, string>) {
  const matched = new Set<string>()
  const unknown: string[] = []
  const mentionRe = /@([^\s@，。！？、；：,.!?;:（）()【】[\]「」『』“”"'《》<>]+)/gu
  const sortedKnown = [...whitelistByNorm.entries()].sort((a, b) => b[1].length - a[1].length)
  for (const m of prompt.matchAll(mentionRe)) {
    const rawToken = m[1]!.trim()
    if (!rawToken) continue
    const normToken = normalizePackKey(rawToken)
    if (whitelistByNorm.has(normToken)) {
      matched.add(whitelistByNorm.get(normToken)!)
      continue
    }
    const prefixHit = sortedKnown.find(([, realName]) => rawToken.startsWith(realName))?.[1]
    if (prefixHit) matched.add(prefixHit)
    else unknown.push(`@${rawToken.slice(0, 28)}`)
  }
  return { matchedNames: [...matched], unknownTokens: [...new Set(unknown)] }
}

export function validateStandaloneStage3Gate(
  episodes: readonly StandalonePackEpisode[],
  opts?: {
    whitelistNames?: readonly string[] | null
    sceneAssetNames?: readonly string[] | null
    scriptByEpisode?: ReadonlyMap<number, string>
    styleProfile?: StoryboardStyleProfile | null
  },
): void {
  const errors: string[] = []
  if (!episodes.length) errors.push('分镜包为空：未包含任何分集')
  const whitelistByNorm = opts?.whitelistNames?.length
    ? new Map(opts.whitelistNames.filter(Boolean).map(n => [normalizePackKey(n), n.trim()]))
    : null
  const seenNums = new Set<number>()
  for (const ep of episodes) {
    const epLabel = `第 ${ep.number} 集`
    if (seenNums.has(ep.number)) errors.push(`${epLabel} 存在重复集号`)
    seenNums.add(ep.number)
    if (!ep.segments.length) {
      errors.push(`${epLabel} 没有任何分镜片段（segments 为空）`)
      continue
    }
    ep.segments.forEach((seg, idx) => {
      const segLabel = `${epLabel}第 ${idx + 1} 段（${seg.title}）`
      const prompt = (seg.prompt || '').trim()
      if (prompt.length < 30) errors.push(`${segLabel} 分镜提示词过短（${prompt.length} 字），疑似残缺`)
      const junk = PLACEHOLDER_JUNK_RE.exec(prompt)
      if (junk) errors.push(`${segLabel} 残留未完成占位符「${junk[0]}」`)
      const leaks = [...prompt.matchAll(EXTERNAL_TEMPLATE_LEAK_RE)].map(m => m[0])
      if (leaks.length) {
        errors.push(`${segLabel} 残留未转换的外部 Skill 模板标记（${[...new Set(leaks)].slice(0, 3).join('、')}），必须替换为项目真实 @资产名`)
      }
      if (opts?.styleProfile?.forbiddenTerms.length) {
        const badTerm = findUnnegatedForbiddenTerm(prompt, opts.styleProfile.forbiddenTerms)
        if (badTerm) errors.push(`${segLabel} 与本剧锁定画风「${opts.styleProfile.name}」串台（禁止混入冲突媒介词「${badTerm}」）`)
      }
      if (whitelistByNorm && whitelistByNorm.size > 0) {
        if (seg.assetNames?.length) {
          const badDeclared = seg.assetNames.filter(n => !whitelistByNorm.has(normalizePackKey(n)))
          if (badDeclared.length) errors.push(`${segLabel} assetNames 引用了项目不存在的资产：${badDeclared.join('、')}`)
        }
        const { matchedNames, unknownTokens } = extractPromptMentions(prompt, whitelistByNorm)
        if (unknownTokens.length) errors.push(`${segLabel} 正文出现了未在项目资产白名单建档的 @提及：${unknownTokens.slice(0, 4).join('、')}`)
        if (matchedNames.length === 0 && (!seg.assetNames || seg.assetNames.length === 0)) {
          errors.push(`${segLabel} 未绑定任何项目真实资产（正文无有效 @资产名 且 assetNames 为空），会导致抽卡丢失参考图`)
        }
      }
    })
  }
  if (!errors.length) {
    errors.push(...validateStage3AntiLazinessAndTailContinuity(episodes, {
      sceneAssetNames: opts?.sceneAssetNames ?? undefined,
      scriptByEpisode: opts?.scriptByEpisode,
    }).errors)
  }
  if (errors.length) {
    throw new Error(`阶段 3 分镜包硬门禁拦截（共 ${errors.length} 处错误，已阻止打包/推送）：\n- ${errors.join('\n- ')}`)
  }
}

export function assertStandalonePackPassesAllGates(pack: StandaloneDramaPack, extraStyles?: readonly StandaloneStylePreset[]): void {
  const hasAssets = pack.assets.length > 0
  const hasEpisodes = pack.episodes.length > 0
  const hasSegments = pack.episodes.some(ep => ep.segments.length > 0)
  let styleProfile: StoryboardStyleProfile | null = null
  const rawStyle = pack.project?.stylePreset
  if (typeof rawStyle === 'string' && rawStyle.trim()) {
    try {
      styleProfile = deriveStoryboardStyleProfile(resolveStandaloneStylePreset(rawStyle, extraStyles))
    } catch {
      styleProfile = deriveStoryboardStyleProfile({ name: rawStyle, prefix: '' })
    }
  } else if (rawStyle && typeof rawStyle === 'object') {
    styleProfile = deriveStoryboardStyleProfile(rawStyle)
  }
  if (hasAssets) validateStandaloneStage2Gate(pack.assets, { styleProfile })
  if (hasEpisodes && !hasSegments) validateStandaloneStage1Gate(pack.episodes)
  if (hasSegments) {
    const sceneAssetNames = pack.assets.filter(a => a.kind === 'scene').map(a => a.name)
    validateStandaloneStage3Gate(pack.episodes, { styleProfile, sceneAssetNames })
  }
}

export function buildStandaloneStage1Pack(params: {
  workDir: string
  dramaName: string
  styleQuery: string
  scriptPath?: string
  outPackPath?: string
  extraStyles?: readonly StandaloneStylePreset[]
}) {
  const style = resolveStandaloneStylePreset(params.styleQuery, params.extraStyles)
  fs.mkdirSync(params.workDir, { recursive: true })
  const mergedScriptPath = params.scriptPath
    ? path.resolve(params.scriptPath)
    : path.join(params.workDir, `${params.dramaName}_标准剧本.md`)

  if (!params.scriptPath) {
    const epFiles = fs.readdirSync(params.workDir)
      .filter(f => /^ep\d{3,4}\.md$/u.test(f))
      .sort((a, b) => a.localeCompare(b))
    if (!epFiles.length) throw new Error(`目录 ${params.workDir} 下未找到任何 epNNN.md 分集剧本文件`)
    const merged = epFiles.map(f => fs.readFileSync(path.join(params.workDir, f), 'utf8').trim()).filter(Boolean).join('\n\n') + '\n'
    fs.writeFileSync(mergedScriptPath, merged, 'utf8')
  }

  const episodes = parseStandardScriptEpisodes(fs.readFileSync(mergedScriptPath, 'utf8'))
  if (!episodes.length) throw new Error(`未在 ${mergedScriptPath} 中识别到标准「第N集：标题」分集结构`)

  const validated = assertValidDramaPackSchema({
    schema: 'drama-pack-v1',
    project: {
      title: params.dramaName,
      stylePreset: { id: style.id, name: style.name, prefix: style.prefix },
    },
    assets: [],
    episodes: episodes.map(ep => ({
      number: ep.number,
      title: ep.title,
      script: ep.script.trim(),
      segments: [],
    })),
  })
  validateStandaloneStage1Gate(validated.episodes, { workDir: params.workDir })
  const packPath = params.outPackPath
    ? path.resolve(params.outPackPath)
    : path.join(params.workDir, `${params.dramaName}_01_剧本包.drama-pack.json`)
  fs.writeFileSync(packPath, JSON.stringify(validated, null, 2), 'utf8')
  return { packPath, mergedScriptPath, episodeCount: episodes.length, styleName: style.name }
}

const memberHash = (a: { kind: string; name: string; assetIdentity?: string }) =>
  createHash('sha256').update(`${a.kind}:${normalizePackKey(a.assetIdentity || a.name)}`).digest('hex')

export function loadRawAssetSpecs(absInput: string): RawAssetSpecItem[] {
  const rawItems: RawAssetSpecItem[] = []
  const loadJsonFile = (fp: string) => {
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as { assets?: unknown } | unknown[]
    const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.assets) ? parsed.assets : []
    for (const item of arr) if (item && typeof item === 'object') rawItems.push(item as RawAssetSpecItem)
  }
  if (fs.statSync(absInput).isDirectory()) {
    for (const f of fs.readdirSync(absInput).filter(n => n.endsWith('.json')).sort()) {
      loadJsonFile(path.join(absInput, f))
    }
  } else {
    loadJsonFile(absInput)
  }
  if (!rawItems.length) throw new Error(`未在 ${absInput} 中读取到任何有效资产项`)
  return rawItems
}

export function buildStandaloneStage2Pack(params: {
  workDir: string
  dramaName: string
  styleQuery?: string
  assetsInputPath: string
  scriptPath?: string
  outPackPath?: string
  extraStyles?: readonly StandaloneStylePreset[]
}) {
  const style = params.styleQuery?.trim() ? resolveStandaloneStylePreset(params.styleQuery, params.extraStyles) : undefined
  const rawItems = loadRawAssetSpecs(path.resolve(params.assetsInputPath))
  const byKey = new Map<string, StandalonePackAsset>()
  const violations: string[] = []

  for (const item of rawItems) {
    const name = String(item.name || '').trim()
    if (!name) continue
    const passthroughPrompt = String(
      item.imagePrompt || item.fullImagePrompt || item.visualDescription || (item as unknown as { prompt?: string }).prompt || '',
    ).trim()
    if (!passthroughPrompt) {
      violations.push(`资产「${name}」缺少生图提示词 imagePrompt`)
      continue
    }
    const isCrowd = Boolean(item.isCrowd)
    const key = `${item.kind}:${normalizePackKey(name)}`
    const prev = byKey.get(key)
    const eps = [...new Set([...(prev?.episodeNumbers ?? []), ...(item.episodeNumbers ?? [])])].sort((a, b) => a - b)
    const aliases = [...new Set([...(prev?.aliases ?? []), ...(item.aliases ?? [])])]
    const baseSpeaker = (item.assetIdentity?.split(/[｜|]/u)[0] || name.split('_')[0] || name).trim()
    const resolvedVoiceDesc = item.voiceDescription?.trim()
      || (item.voiceTag?.trim() && !isCrowd && (item.kind === 'character' || item.kind === 'creature')
        ? formatScriptVideoVoiceTemplate(baseSpeaker, item.voiceTag.trim())
        : undefined)

    byKey.set(key, {
      name,
      kind: item.kind,
      ...(isCrowd ? { isCrowd: true } : {}),
      ...(item.assetIdentity || prev?.assetIdentity ? { assetIdentity: item.assetIdentity || prev?.assetIdentity } : {}),
      ...(aliases.length ? { aliases } : {}),
      ...(eps.length ? { episodeNumbers: eps } : {}),
      ...(item.baseAssetName || prev?.baseAssetName ? { baseAssetName: item.baseAssetName || prev?.baseAssetName } : {}),
      imagePrompt: prev?.imagePrompt || passthroughPrompt,
      ...(resolvedVoiceDesc || prev?.voiceDescription ? { voiceDescription: resolvedVoiceDesc || prev?.voiceDescription } : {}),
      ...(item.confirmedVoiceAge || prev?.confirmedVoiceAge ? { confirmedVoiceAge: item.confirmedVoiceAge || prev?.confirmedVoiceAge } : {}),
      ...(item.voiceMode || prev?.voiceMode ? { voiceMode: item.voiceMode || prev?.voiceMode } : {}),
    })
  }
  if (violations.length) throw new Error(`资产包字段校验未通过（共 ${violations.length} 处）：\n- ${violations.join('\n- ')}`)

  const assets = [...byKey.values()]
  const ready: Array<{ number: number; digest: string; members: string[] }> = []
  const candidateScript = params.scriptPath
    ? path.resolve(params.scriptPath)
    : path.join(params.workDir, `${params.dramaName}_标准剧本.md`)

  let scopedScriptText: string | undefined
  if (fs.existsSync(candidateScript)) {
    const rawScriptFile = fs.readFileSync(candidateScript, 'utf8')
    const parsedEps = parseStandardScriptEpisodes(rawScriptFile)
    const coveredNums = new Set(assets.flatMap(a => a.episodeNumbers ?? []))
    scopedScriptText = coveredNums.size > 0
      ? parsedEps.filter(ep => coveredNums.has(ep.number)).map(ep => ep.script).join('\n\n')
      : rawScriptFile
    for (const ep of parsedEps) {
      const epAssets = assets.filter(a => a.episodeNumbers?.includes(ep.number))
      if (epAssets.length > 0) {
        ready.push({ number: ep.number, digest: episodeAssetSourceDigest(ep.script.trim()), members: epAssets.map(memberHash) })
      }
    }
  }

  fs.mkdirSync(params.workDir, { recursive: true })
  const validated = assertValidDramaPackSchema({
    schema: 'drama-pack-v1',
    project: {
      title: params.dramaName,
      ...(style ? { stylePreset: { id: style.id, name: style.name, prefix: style.prefix } } : {}),
    },
    ...(ready.length ? { assetTransfer: { ready } } : {}),
    assets,
    episodes: [],
  })
  validateStandaloneStage2Gate(validated.assets, {
    styleProfile: style ? deriveStoryboardStyleProfile(style) : null,
    scriptText: scopedScriptText,
  })
  const packPath = params.outPackPath
    ? path.resolve(params.outPackPath)
    : path.join(params.workDir, `${params.dramaName}_02_资产包.drama-pack.json`)
  fs.writeFileSync(packPath, JSON.stringify(validated, null, 2), 'utf8')
  return { packPath, assetCount: assets.length, readyEpisodes: ready.length, styleName: style?.name ?? 'Skill 原生直通' }
}

export function buildStandaloneStage3Pack(params: {
  workDir: string
  dramaName: string
  mergedStoryboardPath: string
  styleQuery?: string
  outPackPath?: string
  extraStyles?: readonly StandaloneStylePreset[]
}) {
  const absMerged = path.resolve(params.mergedStoryboardPath)
  const rawList: Array<Record<string, unknown>> = []
  if (fs.statSync(absMerged).isDirectory()) {
    for (const f of fs.readdirSync(absMerged).filter(n => n.endsWith('.json')).sort()) {
      const obj = JSON.parse(fs.readFileSync(path.join(absMerged, f), 'utf8')) as { episodes?: unknown }
      if (Array.isArray(obj.episodes)) rawList.push(...(obj.episodes as Array<Record<string, unknown>>))
      else rawList.push(obj as Record<string, unknown>)
    }
  } else {
    const raw = JSON.parse(fs.readFileSync(absMerged, 'utf8')) as { episodes?: unknown }
    if (!Array.isArray(raw.episodes) || !raw.episodes.length) {
      throw new Error(`合并分镜文件 ${absMerged} 中未包含任何 episodes`)
    }
    rawList.push(...(raw.episodes as Array<Record<string, unknown>>))
  }

  const scriptByNum = new Map<number, { title: string; script: string }>()
  for (const cand of [path.join(params.workDir, 'episodes-input.md'), path.join(params.workDir, `${params.dramaName}_标准剧本.md`)]) {
    if (!fs.existsSync(cand)) continue
    for (const ep of parseStandardScriptEpisodes(fs.readFileSync(cand, 'utf8'))) {
      if (!scriptByNum.has(ep.number)) scriptByNum.set(ep.number, { title: ep.title, script: ep.script.trim() })
    }
  }

  let whitelistNames: string[] | null = null
  let sceneAssetNames: string[] | null = null
  let savedWhitelistStyle: StoryboardStyleProfile | null = null
  const wlFile = path.join(params.workDir, 'storyboard-out', '_pipeline', 'project_assets_whitelist.json')
  if (fs.existsSync(wlFile)) {
    try {
      const wlRaw = JSON.parse(fs.readFileSync(wlFile, 'utf8')) as { assets?: Array<{ name?: string; kind?: string }>; styleProfile?: StoryboardStyleProfile }
      whitelistNames = (wlRaw.assets ?? []).map(a => String(a.name || '').trim()).filter(Boolean)
      sceneAssetNames = (wlRaw.assets ?? []).filter(a => a.kind === 'scene' && a.name).map(a => String(a.name))
      if (wlRaw.styleProfile) savedWhitelistStyle = wlRaw.styleProfile
    } catch { /* ignore */ }
  }

  const style = params.styleQuery ? resolveStandaloneStylePreset(params.styleQuery, params.extraStyles) : undefined
  const activeStyleProfile = style ? deriveStoryboardStyleProfile(style) : savedWhitelistStyle

  let segmentCount = 0
  const episodes = rawList.map((ep, idx) => {
    const num = Number(ep.number ?? idx + 1)
    const fallback = scriptByNum.get(num)
    const segs = Array.isArray(ep.segments) ? ep.segments as Array<Record<string, unknown>> : []
    segmentCount += segs.length
    return {
      number: num,
      title: String(ep.title || fallback?.title || `第${num}集`).trim(),
      script: String(ep.script || fallback?.script || '').trim(),
      ...(Array.isArray(ep.assetNames) ? { assetNames: ep.assetNames as string[] } : {}),
      segments: segs.map((s, sIdx) => ({
        title: String(s.title || `第${sIdx + 1}段`).trim(),
        duration: Math.min(30, Math.max(1, Number(s.duration ?? 25))),
        ...(typeof s.summary === 'string' && s.summary.trim() ? { summary: s.summary.trim().slice(0, 1000) } : {}),
        ...(typeof s.combat === 'boolean' ? { combat: s.combat } : {}),
        preservePromptFormat: s.preservePromptFormat !== false,
        ...(Array.isArray(s.assetNames) ? { assetNames: s.assetNames as string[] } : {}),
        prompt: String(s.prompt || '').trim(),
      })),
    }
  }).sort((a, b) => a.number - b.number)

  fs.mkdirSync(params.workDir, { recursive: true })
  const validated = assertValidDramaPackSchema({
    schema: 'drama-pack-v1',
    project: {
      title: params.dramaName,
      ...(style ? { stylePreset: { id: style.id, name: style.name, prefix: style.prefix } } : {}),
    },
    assets: [],
    episodes,
  })
  const scriptOnlyMap = new Map<number, string>()
  for (const [k, v] of scriptByNum.entries()) scriptOnlyMap.set(k, v.script)
  validateStandaloneStage3Gate(validated.episodes, {
    whitelistNames,
    sceneAssetNames,
    scriptByEpisode: scriptOnlyMap,
    styleProfile: activeStyleProfile,
  })
  const packPath = params.outPackPath
    ? path.resolve(params.outPackPath)
    : path.join(params.workDir, `${params.dramaName}_03_分镜包.drama-pack.json`)
  fs.writeFileSync(packPath, JSON.stringify(validated, null, 2), 'utf8')
  return { packPath, episodeCount: episodes.length, segmentCount }
}
