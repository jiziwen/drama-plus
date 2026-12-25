import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { episodeAssetSourceDigest } from '../../../../../backend/src/services/script-video-episode-assets.js'
import { formatScriptVideoVoiceTemplate } from '../../../../../backend/src/services/script-video-voice-profile.js'
import {
  listGlobalSettingsStylePresets,
  SKILL_NATIVE_STYLE_PRESETS,
  type GlobalStylePresetOption,
} from '../../../../../backend/src/services/script-video-global-style.js'
import {
  dramaPackSchema,
  normalizePackKey,
  type DramaPack,
  type DramaPackAsset,
} from '../../../../../backend/src/services/script-video-pack-parser.js'
import { parseStandardScriptEpisodes } from './novel.js'
import {
  validateStage1EpisodesGate,
  validateStage2AssetsGate,
  validateStage3StoryboardsGate,
} from './pack-gates.js'

export interface StoryboardStyleProfile {
  mode: 'live-action' | '3d-cg' | '2d-anime' | 'custom'
  name: string
  qualityHeader: string
  combatQualityHeader: string
  allowComicImpactFrames: boolean
  forbiddenTerms: string[]
  vfxDirective: string
}

const DRAMA_3D_HEADER = '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍，布料动力学真实，金属兵刃带使用划痕与旧化质感。'
const DRAMA_3D_COMBAT_HEADER = '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态、汗渍/血渍附着超写实，布料动力学真实，金属兵刃带使用划痕与旧化质感。'
const LIVE_HEADER = '8K 影视级仿真人实拍，超写实真人皮肤纹理与自然毛孔细节，全画幅电影摄影机实景拍摄，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级自然光影与色彩分级，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，真实发丝动态与面部微表情，面部干爽无泪痕无多余水渍，真实布料垂坠与器物旧化质感。'
const LIVE_COMBAT_HEADER = '8K 影视级仿真人实拍，超写实真人皮肤纹理与自然毛孔细节，全画幅电影摄影机实景拍摄，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级自然光影与色彩分级，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，真实发丝动态、汗渍/血渍自然附着与面部微表情，真实布料垂坠与金属兵刃使用划痕质感。'

export function resolveStylePresetByQuery(query?: string): GlobalStylePresetOption {
  const all = [...listGlobalSettingsStylePresets(), ...SKILL_NATIVE_STYLE_PRESETS]
  if (!query?.trim()) {
    throw new Error(`必须通过 --style 指定画风定调！可选画风：${all.map(s => `${s.name}(${s.value})`).join(' / ')}`)
  }
  const q = query.trim().toLowerCase()
  const hit = all.find(s =>
    s.id.toLowerCase() === q
    || (s.value ?? '').toLowerCase() === q
    || s.name.toLowerCase() === q
    || s.name.toLowerCase().includes(q),
  )
  if (!hit) {
    throw new Error(`未找到画风「${query}」。当前设置中可用画风：${all.map(s => `${s.name}(${s.value})`).join(' / ')}`)
  }
  return hit
}

export function deriveStoryboardStyleProfile(preset?: { name?: string; prefix?: string } | null): StoryboardStyleProfile {
  const name = preset?.name?.trim() || '3D 漫剧'
  const prefix = preset?.prefix?.trim() || ''
  const combined = `${name} ${prefix}`
  const is2dAnime = /2D\s*动漫|日漫|赛璐璐|吉卜力|水彩绘本|cel\s*shading|anime\s*style|Ghibli|watercolor/iu.test(combined)
    && !/真人实拍|3D\s*CG|3D\s*漫剧/iu.test(name)
  const isLive = !is2dAnime
    && /仿真人|真人实拍|实拍写实|影视实拍|古装实拍|实拍电影|live-action|photoreal/iu.test(combined)
    && !/3D\s*CG|3D\s*漫剧|3D\s*建模|UE5/iu.test(name)

  if (isLive) {
    const isNative = /套装自带画风/u.test(name)
    const isDefault = !prefix || prefix.includes('8K 影视级仿真人实拍')
    return {
      mode: 'live-action',
      name,
      qualityHeader: isNative ? '（沿用当前套装/Skill 自带真人实拍画质头）' : (isDefault ? LIVE_HEADER : `${prefix.replace(/[。.]$/u, '')}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，面部干爽无泪痕无多余水渍。`),
      combatQualityHeader: isNative ? '（沿用当前套装/Skill 自带真人实拍战损画质头）' : (isDefault ? LIVE_COMBAT_HEADER : `${prefix.replace(/[。.]$/u, '')}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，真实汗渍/血渍附着。`),
      allowComicImpactFrames: false,
      forbiddenTerms: ['3D 建模人物', '3D建模人物', '3D CG', 'UE5 Path Tracing', '虚幻引擎', 'Lumen 全局光照', 'Nanite', 'PBR 物理材质', '赛璐璐', 'cel shading', '漫画冲击帧', '黑白红高反差'],
      vfxDirective: '纯电影实拍光影与真实物理特效体系（零 3D 建模词、零动漫赛璐璐、完全禁用黑白红漫画冲击帧）；打斗改用实拍高速手持震动、升格慢动作、真实物理火星与碎石尘爆。',
    }
  }
  if (is2dAnime) {
    const clean = prefix.replace(/\s+/gu, ' ').trim().replace(/[。.]$/u, '')
    const header = clean ? `${clean}，16:9 画幅，全程无背景音乐，无字幕，无水印。` : '（沿用当前套装/Skill 自带 2D 动漫风格头）'
    return {
      mode: '2d-anime',
      name,
      qualityHeader: header,
      combatQualityHeader: header,
      allowComicImpactFrames: true,
      forbiddenTerms: ['真人实拍摄影', '单反定妆照', '全画幅电影定焦实景拍摄', '3D 建模人物', '3D建模人物', 'UE5 Path Tracing', '虚幻引擎', 'Nanite'],
      vfxDirective: '全程保持统一 2D 动漫/手绘美术体系，严禁混入真人单反实拍或 UE5 3D 建模词。',
    }
  }
  if (/3D\s*漫剧|3D\s*CG|UE5|冷色调|暖色调/iu.test(name) || (!prefix && !/套装自带画风/u.test(name)) || prefix.includes('8K 3D CG 写实')) {
    const isNative = /套装自带画风/u.test(name)
    return {
      mode: '3d-cg',
      name,
      qualityHeader: isNative ? '（沿用当前套装/Skill 自带 3D CG 画质头）' : DRAMA_3D_HEADER,
      combatQualityHeader: isNative ? '（沿用当前套装/Skill 自带 3D CG 战斗画质头）' : DRAMA_3D_COMBAT_HEADER,
      allowComicImpactFrames: true,
      forbiddenTerms: ['真人实拍摄影', '单反定妆照', '全画幅电影定焦实景拍摄', '赛璐璐', 'cel shading'],
      vfxDirective: '写实 3D CG 电影光影体系（零真人单反实拍词、零 2D 赛璐璐）；文戏不使用冲击帧，仅正式战斗碰撞按三级写出冲击帧参数。',
    }
  }
  const clean = prefix.replace(/\s+/gu, ' ').trim().replace(/[。.]$/u, '')
  const header = `${clean}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，面部干爽无泪痕无多余水渍。`
  return {
    mode: 'custom',
    name,
    qualityHeader: header,
    combatQualityHeader: header,
    allowComicImpactFrames: true,
    forbiddenTerms: ['3D 建模人物', 'UE5 Path Tracing', 'Nanite'],
    vfxDirective: `严格遵循「${name}」画风体系渲染，全程无BGM、无字幕、无水印。`,
  }
}

export function buildStage1ScriptPack(params: {
  workDir: string
  dramaName: string
  styleQuery: string
  scriptPath?: string
  outPackPath?: string
}): { packPath: string; mergedScriptPath: string; episodeCount: number; styleName: string } {
  const style = resolveStylePresetByQuery(params.styleQuery)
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

  const fullText = fs.readFileSync(mergedScriptPath, 'utf8')
  const episodes = parseStandardScriptEpisodes(fullText)
  if (!episodes.length) throw new Error(`未在 ${mergedScriptPath} 中识别到标准「第N集：标题」分集结构`)

  const pack: DramaPack = {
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
  }
  const validated = dramaPackSchema.parse(pack)
  validateStage1EpisodesGate(validated.episodes, { workDir: params.workDir })
  const packPath = params.outPackPath
    ? path.resolve(params.outPackPath)
    : path.join(params.workDir, `${params.dramaName}_01_剧本包.drama-pack.json`)
  fs.writeFileSync(packPath, JSON.stringify(validated, null, 2), 'utf8')
  return { packPath, mergedScriptPath, episodeCount: episodes.length, styleName: style.name }
}

export interface RawAssetSpecItem {
  name: string
  kind: 'character' | 'scene' | 'prop' | 'creature'
  isCrowd?: boolean
  assetIdentity?: string
  aliases?: string[]
  episodeNumbers?: number[]
  baseAssetName?: string
  /** 完整生图提示词：公共 pack-stage2 100% 原样直通入库，绝不掺入任何代码三视图模板或全局画风词 */
  imagePrompt?: string
  fullImagePrompt?: string
  visualDescription?: string
  voiceTag?: string
  voiceDescription?: string
  confirmedVoiceAge?: 'child' | 'teen' | 'adult' | 'older_adult'
  voiceMode?: 'reference' | 'model'
}

const memberHash = (a: { kind: string; name: string; assetIdentity?: string }) =>
  createHash('sha256').update(`${a.kind}:${normalizePackKey(a.assetIdentity || a.name)}`).digest('hex')

/**
 * Pure pass-through Stage 2 asset pack builder (100% prompt-neutral).
 * Preserves whatever `imagePrompt` each Asset Skill produced without injecting any hardcoded
 * layout templates, style prefixes, or genre-specific aesthetic restrictions.
 */
export function buildStage2AssetPack(params: {
  workDir: string
  dramaName: string
  styleQuery?: string
  assetsInputPath: string
  scriptPath?: string
  outPackPath?: string
}): { packPath: string; assetCount: number; readyEpisodes: number; styleName: string } {
  const style = params.styleQuery?.trim() ? resolveStylePresetByQuery(params.styleQuery) : undefined
  const absInput = path.resolve(params.assetsInputPath)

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

  // Deduplicate by kind + normalized name, merging episodeNumbers & aliases
  const byKey = new Map<string, DramaPackAsset>()
  const violations: string[] = []

  for (const item of rawItems) {
    const name = String(item.name || '').trim()
    if (!name) continue
    const passthroughPrompt = String(
      item.imagePrompt
      || item.fullImagePrompt
      || item.visualDescription
      || (item as unknown as { prompt?: string }).prompt
      || '',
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

  if (violations.length) {
    throw new Error(`资产包字段校验未通过（共 ${violations.length} 处）：\n- ${violations.join('\n- ')}`)
  }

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
        ready.push({
          number: ep.number,
          digest: episodeAssetSourceDigest(ep.script.trim()),
          members: epAssets.map(memberHash),
        })
      }
    }
  }

  const pack: DramaPack = {
    schema: 'drama-pack-v1',
    project: {
      title: params.dramaName,
      ...(style ? { stylePreset: { id: style.id, name: style.name, prefix: style.prefix } } : {}),
    },
    ...(ready.length ? { assetTransfer: { ready } } : {}),
    assets,
    episodes: [],
  }
  const validated = dramaPackSchema.parse(pack)
  const styleProfile = style ? deriveStoryboardStyleProfile(style) : null
  validateStage2AssetsGate(validated.assets, { styleProfile, scriptText: scopedScriptText })
  const packPath = params.outPackPath
    ? path.resolve(params.outPackPath)
    : path.join(params.workDir, `${params.dramaName}_02_资产包.drama-pack.json`)
  fs.writeFileSync(packPath, JSON.stringify(validated, null, 2), 'utf8')
  return { packPath, assetCount: assets.length, readyEpisodes: ready.length, styleName: style?.name || '' }
}

export function buildStage3StoryboardPack(params: {
  workDir: string
  dramaName: string
  mergedStoryboardPath: string
  styleQuery?: string
  outPackPath?: string
}): { packPath: string; episodeCount: number; segmentCount: number } {
  const targetAbs = path.resolve(params.mergedStoryboardPath)
  let raw: Record<string, unknown>
  if (fs.statSync(targetAbs).isDirectory()) {
    const epFiles = fs.readdirSync(targetAbs).filter(f => f.endsWith('.json')).sort()
    const episodes: unknown[] = []
    for (const f of epFiles) {
      const item = JSON.parse(fs.readFileSync(path.join(targetAbs, f), 'utf8')) as Record<string, unknown>
      if (Array.isArray(item.episodes)) episodes.push(...item.episodes)
      else if (typeof item.number === 'number' && Array.isArray(item.segments)) episodes.push(item)
    }
    raw = { episodes }
  } else {
    raw = JSON.parse(fs.readFileSync(targetAbs, 'utf8')) as Record<string, unknown>
  }

  const whitelistPath = path.join(params.workDir, 'storyboard-out', '_pipeline', 'project_assets_whitelist.json')
  let whitelistNames: string[] | null = null
  let sceneAssetNames: string[] | null = null
  if (fs.existsSync(whitelistPath)) {
    try {
      const wl = JSON.parse(fs.readFileSync(whitelistPath, 'utf8')) as { allNames?: string[]; assets?: Array<{ name?: string; kind?: string }> }
      const names = Array.isArray(wl.allNames)
        ? wl.allNames
        : (Array.isArray(wl.assets) ? wl.assets.map(a => String(a?.name || '')) : [])
      if (names.filter(Boolean).length > 0) {
        whitelistNames = names.filter(Boolean)
      }
      if (Array.isArray(wl.assets)) {
        sceneAssetNames = wl.assets.filter(a => a?.kind === 'scene' && a.name).map(a => String(a.name))
      }
    } catch { /* ignore */ }
  }

  const scriptByEpisode = new Map<number, string>()
  for (const cand of [path.join(params.workDir, 'episodes-input.md'), path.join(params.workDir, `${params.dramaName}_标准剧本.md`)]) {
    if (!fs.existsSync(cand)) continue
    for (const ep of parseStandardScriptEpisodes(fs.readFileSync(cand, 'utf8'))) {
      if (!scriptByEpisode.has(ep.number)) scriptByEpisode.set(ep.number, ep.script.trim())
    }
  }

  const normalizedEpisodes = (Array.isArray(raw.episodes) ? raw.episodes : []).map((epRaw) => {
    const ep = epRaw as Record<string, unknown>
    const segments = (Array.isArray(ep.segments) ? ep.segments : []).map((segRaw, idx) => {
      const seg = segRaw as Record<string, unknown>
      const assetNames = Array.isArray(seg.assetNames) ? seg.assetNames.map(String).filter(Boolean) : undefined
      return {
        ...seg,
        title: String(seg.title || `片段 ${idx + 1}`),
        preservePromptFormat: seg.preservePromptFormat ?? true,
        ...(assetNames ? { assetNames } : {}),
      }
    })
    return {
      ...ep,
      script: typeof ep.script === 'string' ? ep.script : '',
      segments,
    }
  })

  const style = params.styleQuery ? resolveStylePresetByQuery(params.styleQuery) : undefined
  const styleProfile = style ? deriveStoryboardStyleProfile(style) : null
  const packObj = {
    ...raw,
    schema: 'drama-pack-v1',
    project: {
      title: params.dramaName,
      ...(style ? { stylePreset: { id: style.id, name: style.name, prefix: style.prefix } } : (raw.project as object ?? {})),
    },
    assets: [],
    episodes: normalizedEpisodes,
  }
  const validated = dramaPackSchema.parse(packObj)
  validateStage3StoryboardsGate(validated.episodes, { whitelistNames, sceneAssetNames, scriptByEpisode, styleProfile })
  const segCount = validated.episodes.reduce((s, e) => s + e.segments.length, 0)
  const packPath = params.outPackPath
    ? path.resolve(params.outPackPath)
    : path.join(params.workDir, `${params.dramaName}_03_分镜包.drama-pack.json`)
  fs.writeFileSync(packPath, JSON.stringify(validated, null, 2), 'utf8')
  return { packPath, episodeCount: validated.episodes.length, segmentCount: segCount }
}
