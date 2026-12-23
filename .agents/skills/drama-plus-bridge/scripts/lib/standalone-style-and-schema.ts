import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface StandaloneStylePreset {
  id: string
  name: string
  prefix: string
  value?: string
  description?: string
}

export interface StoryboardStyleProfile {
  mode: 'live-action' | '3d-cg' | '2d-anime' | 'custom'
  name: string
  qualityHeader: string
  combatQualityHeader: string
  allowComicImpactFrames: boolean
  forbiddenTerms: string[]
  vfxDirective: string
}

export interface StandalonePackAsset {
  episodeNumbers?: number[]
  name: string
  kind: 'character' | 'scene' | 'prop' | 'creature' | 'audio'
  isCrowd?: boolean
  assetIdentity?: string
  aliases?: string[]
  imagePrompt?: string
  imageFile?: string
  baseAssetName?: string
  voiceDescription?: string | { text: string; sourceLabel?: string }
  voiceMode?: 'reference' | 'model'
  confirmedVoiceAge?: 'child' | 'teen' | 'adult' | 'older_adult'
  audioFile?: string
  audioName?: string
  audioDuration?: number
}

export interface StandalonePackSegment {
  title: string
  duration: number
  summary?: string
  combat?: boolean
  assetNames?: string[]
  manualAssetNames?: string[]
  manualReferenceAssetNames?: string[]
  excludedAssetNames?: string[]
  preservePromptFormat?: boolean
  promptNeedsSync?: boolean
  storyboardTemplateId?: string
  prompt: string
}

export interface StandalonePackEpisode {
  number: number
  title: string
  script: string
  assetSourceDigest?: string | null
  storyboardMode?: string
  stylePreset?: string | { id: string; name: string; prefix: string }
  assetNames?: string[]
  segments: StandalonePackSegment[]
}

export interface StandaloneDramaPack {
  schema: 'drama-pack-v1'
  assetTransfer?: {
    ready: Array<{ number: number; digest: string; members: string[] }>
  }
  project?: {
    title?: string
    stylePreset?: string | { id: string; name: string; prefix: string }
  }
  assets: StandalonePackAsset[]
  episodes: StandalonePackEpisode[]
}

export function normalizePackKey(value: string): string {
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '')
}

export function episodeAssetSourceDigest(script: string): string {
  return createHash('sha256').update(script.trim()).digest('hex')
}

export function formatScriptVideoVoiceTemplate(
  character: string,
  voiceTag: string,
  dialogue = '把场地清出来，四周派人把守，闲人一概不准靠近。',
): string {
  const prefix = '禁止出现背景音乐，禁止字幕：帮我制作一个视频，一个古风3d人物坐在桌子前，情感丰富地念出这段台词：'
  const speaker = character.trim().replace(/[\r\n]+/gu, ' ') || '角色'
  const tag = voiceTag.trim().replace(/[\r\n]+/gu, ' ').replace(/^[【[]+|[】\]]+$/gu, '').trim() || '自然声线'
  return `${prefix}\n${speaker}：【${tag}】：“${dialogue}”`
}

export function globalSettingsStylePresetId(value: string): string {
  const hex = createHash('sha256').update(`settings-style-preset:${value}`).digest('hex')
  return `custom-${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const BUILTIN_STYLE_SEEDS: StandaloneStylePreset[] = [
  {
    id: globalSettingsStylePresetId('photoreal-live'),
    value: 'photoreal-live',
    name: '仿真人实拍',
    prefix: '真人实拍摄影质感，全画幅电影定焦实景拍摄，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部层次扎实，中性真实白平衡，保留人物与服饰固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥蓬松自然发丝与真实微表情，棉麻布料垂坠与器物旧化质感朴实厚重，未修图影视剧单反定妆照实拍纪实氛围。',
  },
  {
    id: globalSettingsStylePresetId('daguaren-live'),
    value: 'daguaren-live',
    name: '古装实拍·大官人',
    prefix: '东方古装真人实拍摄影质感，全画幅电影定焦实景拍摄，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部黑位扎实且保留微弱环境反光，白平衡中性微暖，保留人物与服化道固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥略毛躁自然黑发与真实微表情，粗麻斜纹织物、哑光皮毛与做旧哑光黄铜器物质感朴实厚重，未修图古装剧组单反定妆照与实拍纪实电影氛围。',
  },
  {
    id: globalSettingsStylePresetId('3d'),
    value: '3d',
    name: '3D 漫剧',
    prefix: '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍，布料动力学真实，金属兵刃带使用划痕与旧化质感。',
  },
  {
    id: globalSettingsStylePresetId('cool-tone'),
    value: 'cool-tone',
    name: '冷色调',
    prefix: '3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，HDR高动态范围成像，细节极度丰富真实，低调高反差影调，蓝灰低饱和调色，暗部压黑但保留细节，人物皮肤触发高级次表面散射SSS，肤质细腻真实。',
  },
  {
    id: globalSettingsStylePresetId('warm-tone'),
    value: 'warm-tone',
    name: '暖色调',
    prefix: '3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，现代甜宠3D漫剧明亮高质感影调，清爽通透，柔和高反差但不压黑，人物皮肤触发高级次表面散射SSS，肤质细腻真实。',
  },
  {
    id: globalSettingsStylePresetId('anime'),
    value: 'anime',
    name: '日漫赛璐璐',
    prefix: 'Japanese TV anime style, clean cel shading with hard-edged shadow shapes, crisp uniform black line art, vivid saturated color palette, expressive large-eyed character design with on-model proportions, detailed hand-painted anime backgrounds, avoid 3D CGI look, avoid photorealism',
  },
  {
    id: globalSettingsStylePresetId('ghibli'),
    value: 'ghibli',
    name: '吉卜力手绘',
    prefix: 'Studio Ghibli hand-drawn animation style, soft painterly brushwork with organic hand-crafted line quality, lush warm watercolor painted backgrounds, muted earthy natural color palette, avoid hard cel shading, avoid 3D render look, avoid photorealism',
  },
  {
    id: globalSettingsStylePresetId('watercolor'),
    value: 'watercolor',
    name: '水彩绘本',
    prefix: 'delicate watercolor storybook illustration, soft translucent color washes, visible cold-press paper texture, fluid hand-painted brushstrokes, harmonious pastel palette, avoid 3D rendering, avoid photorealism',
  },
  {
    id: globalSettingsStylePresetId('comic'),
    value: 'comic',
    name: '美式漫画',
    prefix: 'Western graphic-novel comic book style, bold confident black ink outlines, halftone dot shading and screentone gradients, dynamic saturated colors, avoid photorealistic rendering, avoid 3D CGI look',
  },
  {
    id: globalSettingsStylePresetId('guofeng'),
    value: 'guofeng',
    name: '国风 2.5D',
    prefix: 'Chinese guofeng 2.5D illustration style, semi-realistic donghua-quality character art, elegant flowing line work, rich traditional Chinese aesthetic elements, refined silk and fabric textures, avoid photorealism, avoid plastic 3D look',
  },
  {
    id: globalSettingsStylePresetId('webtoon'),
    value: 'webtoon',
    name: '韩系网漫',
    prefix: 'Korean webtoon manhwa style, clean digital painting with soft gradient shading, slim elegant character proportions, large expressive eyes, avoid 3D render look, avoid photorealism',
  },
  {
    id: globalSettingsStylePresetId('noir'),
    value: 'noir',
    name: '黑白漫画',
    prefix: 'black and white manga illustration, high-contrast monochrome ink work, dynamic hatching and cross-hatching shading, strictly no color, avoid photorealism, avoid 3D render look',
  },
  {
    id: globalSettingsStylePresetId('pen-ink-sketch'),
    value: 'pen-ink-sketch',
    name: '钢笔写生',
    prefix: 'monochrome pen-and-ink observational sketch, black ink on subtly textured white drawing paper, economical freehand contours, black and white only, avoid photorealism and 3D rendering',
  },
  {
    id: globalSettingsStylePresetId('skill-native-live'),
    value: 'skill-native-live',
    name: '套装自带画风 · 真人实拍',
    prefix: '',
  },
  {
    id: globalSettingsStylePresetId('skill-native-3d'),
    value: 'skill-native-3d',
    name: '套装自带画风 · 3D CG',
    prefix: '',
  },
  {
    id: globalSettingsStylePresetId('skill-native-2d'),
    value: 'skill-native-2d',
    name: '套装自带画风 · 2D 动漫',
    prefix: '',
  },
]

function readCachedStylePresets(cwd = process.cwd()): StandaloneStylePreset[] {
  const candidates = [
    path.join(cwd, '.drama-bridge-cache.json'),
    path.join(os.homedir(), '.config', 'drama-plus-bridge', 'style-cache.json'),
  ]
  for (const fp of candidates) {
    if (!fs.existsSync(fp)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8')) as { stylePresets?: unknown }
      if (Array.isArray(parsed.stylePresets) && parsed.stylePresets.length > 0) {
        return parsed.stylePresets.filter((s): s is StandaloneStylePreset =>
          Boolean(s && typeof s === 'object' && typeof (s as StandaloneStylePreset).name === 'string'),
        ).map(s => ({
          id: String(s.id || globalSettingsStylePresetId(s.value || s.name)),
          name: String(s.name),
          prefix: String(s.prefix ?? ''),
          ...(s.value ? { value: String(s.value) } : {}),
          ...(s.description ? { description: String(s.description) } : {}),
        }))
      }
    } catch {
      // ignore invalid cache
    }
  }
  return []
}

export function saveCachedStylePresets(presets: StandaloneStylePreset[], cwd = process.cwd()): void {
  const localPath = path.join(cwd, '.drama-bridge-cache.json')
  try {
    let existing: Record<string, unknown> = {}
    if (fs.existsSync(localPath)) {
      existing = JSON.parse(fs.readFileSync(localPath, 'utf8')) as Record<string, unknown>
    }
    fs.writeFileSync(localPath, JSON.stringify({ ...existing, updatedAt: new Date().toISOString(), stylePresets: presets }, null, 2), 'utf8')
  } catch {
    // non-fatal
  }
  try {
    const globalDir = path.join(os.homedir(), '.config', 'drama-plus-bridge')
    fs.mkdirSync(globalDir, { recursive: true })
    fs.writeFileSync(path.join(globalDir, 'style-cache.json'), JSON.stringify({ updatedAt: new Date().toISOString(), stylePresets: presets }, null, 2), 'utf8')
  } catch {
    // non-fatal
  }
}

export function listAvailableStylePresets(extra?: readonly StandaloneStylePreset[]): StandaloneStylePreset[] {
  const merged: StandaloneStylePreset[] = []
  const byKey = new Map<string, StandaloneStylePreset>()
  for (const item of [...(extra ?? []), ...readCachedStylePresets(), ...BUILTIN_STYLE_SEEDS]) {
    if (!item.name?.trim() || item.id === 'empty') continue
    const key = normalizePackKey(item.name)
    const existing = byKey.get(key)
    if (existing) {
      if (item.value && (!existing.value || existing.value === existing.id)) {
        existing.value = item.value
      }
      continue
    }
    const copy = { ...item }
    byKey.set(key, copy)
    merged.push(copy)
  }
  return merged
}

export function resolveStandaloneStylePreset(query?: string, extra?: readonly StandaloneStylePreset[]): StandaloneStylePreset {
  const all = listAvailableStylePresets(extra)
  if (!query?.trim()) {
    throw new Error(`必须通过 --style 指定画风定调！可选画风：${all.map(s => `${s.name}(${s.value || s.id})`).join(' / ')}`)
  }
  const q = query.trim().toLowerCase()
  const hit = all.find(s =>
    s.id.toLowerCase() === q
    || (s.value ?? '').toLowerCase() === q
    || s.name.toLowerCase() === q
    || s.name.toLowerCase().includes(q),
  )
  if (!hit) {
    throw new Error(`未找到画风「${query}」（如刚在网页新建了自定义画风，请先执行 node drama-bridge.mjs sync 同步）。当前可用画风：${all.map(s => s.name).join(' / ')}`)
  }
  return hit
}

const DRAMA_3D_HEADER = '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍，布料动力学真实，金属兵刃带使用划痕与旧化质感。'
const DRAMA_3D_COMBAT_HEADER = '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态、汗渍/血渍附着超写实，布料动力学真实，金属兵刃带使用划痕与旧化质感。'
const LIVE_HEADER = '8K 影视级仿真人实拍，超写实真人皮肤纹理与自然毛孔细节，全画幅电影摄影机实景拍摄，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级自然光影与色彩分级，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，真实发丝动态与面部微表情，面部干爽无泪痕无多余水渍，真实布料垂坠与器物旧化质感。'
const LIVE_COMBAT_HEADER = '8K 影视级仿真人实拍，超写实真人皮肤纹理与自然毛孔细节，全画幅电影摄影机实景拍摄，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级自然光影与色彩分级，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，真实发丝动态、汗渍/血渍自然附着与面部微表情，真实布料垂坠与金属兵刃使用划痕质感。'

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

const VALID_ASSET_KINDS = new Set(['character', 'scene', 'prop', 'creature', 'audio'])

export function assertValidDramaPackSchema(raw: unknown): StandaloneDramaPack {
  if (!raw || typeof raw !== 'object') throw new Error('制作包 JSON 格式无效')
  const obj = raw as Record<string, unknown>
  if (obj.schema !== 'drama-pack-v1') throw new Error(`不支持的制作包 schema：${String(obj.schema)}（应为 drama-pack-v1）`)
  if (!Array.isArray(obj.assets) || !Array.isArray(obj.episodes)) {
    throw new Error('制作包必须包含 assets 与 episodes 数组')
  }
  if (obj.assets.length === 0 && obj.episodes.length === 0) {
    throw new Error('制作包至少需要包含 1 项资产或 1 个分集')
  }
  for (const a of obj.assets) {
    if (!a || typeof a !== 'object') throw new Error('资产项必须为对象')
    const asset = a as Record<string, unknown>
    if (typeof asset.name !== 'string' || !asset.name.trim()) throw new Error('资产名称不能为空')
    if (typeof asset.kind !== 'string' || !VALID_ASSET_KINDS.has(asset.kind)) {
      throw new Error(`资产「${asset.name}」类型无效：${String(asset.kind)}`)
    }
  }
  for (const e of obj.episodes) {
    if (!e || typeof e !== 'object') throw new Error('分集项必须为对象')
    const ep = e as Record<string, unknown>
    if (typeof ep.number !== 'number' || !Number.isInteger(ep.number) || ep.number < 1) {
      throw new Error(`分集集号必须为正整数：${String(ep.number)}`)
    }
    if (typeof ep.title !== 'string' || !ep.title.trim()) throw new Error(`第 ${ep.number} 集标题不能为空`)
    if (typeof ep.script !== 'string') throw new Error(`第 ${ep.number} 集 script 字段必须为字符串`)
    if (!Array.isArray(ep.segments)) throw new Error(`第 ${ep.number} 集 segments 必须为数组`)
    for (const s of ep.segments) {
      const seg = s as Record<string, unknown>
      if (typeof seg.title !== 'string' || !seg.title.trim()) throw new Error(`第 ${ep.number} 集存在无标题片段`)
      if (typeof seg.duration !== 'number' || seg.duration <= 0 || seg.duration > 30) {
        throw new Error(`第 ${ep.number} 集片段「${seg.title}」时长须在 (0, 30] 秒之间，当前：${String(seg.duration)}`)
      }
      if (typeof seg.prompt !== 'string' || !seg.prompt.trim() || seg.prompt.length > 20000) {
        throw new Error(`第 ${ep.number} 集片段「${seg.title}」分镜提示词为空或超过 20000 字`)
      }
    }
  }
  return obj as unknown as StandaloneDramaPack
}
