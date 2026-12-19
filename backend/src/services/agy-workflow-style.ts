import { createHash } from 'node:crypto'
import { db, schema } from '../db/index.js'
import { isScriptVideoStylePreset, type ScriptVideoStylePreset } from './script-video-style.js'
import type { ScriptVideoStore } from './script-video-store.js'

export const DRAMA_3D_QUALITY_HEADER =
  '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍，布料动力学真实，金属兵刃带使用划痕与旧化质感。'

export const DRAMA_3D_COMBAT_QUALITY_HEADER =
  '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态、汗渍/血渍附着超写实，布料动力学真实，金属兵刃带使用划痕与旧化质感。'

export const PHOTOREAL_LIVE_QUALITY_HEADER =
  '8K 影视级仿真人实拍，超写实真人皮肤纹理与自然毛孔细节，全画幅电影摄影机实景拍摄，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级自然光影与色彩分级，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，真实发丝动态与面部微表情，面部干爽无泪痕无多余水渍，真实布料垂坠与器物旧化质感。'

export const PHOTOREAL_LIVE_COMBAT_QUALITY_HEADER =
  '8K 影视级仿真人实拍，超写实真人皮肤纹理与自然毛孔细节，全画幅电影摄影机实景拍摄，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级自然光影与色彩分级，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，真实发丝动态、汗渍/血渍自然附着与面部微表情，真实布料垂坠与金属兵刃使用划痕质感。'

export interface StoryboardStyleProfile {
  mode: 'live-action' | '3d-cg' | 'custom'
  name: string
  qualityHeader: string
  combatQualityHeader: string
  qualitySignature: string
  allowComicImpactFrames: boolean
  forbiddenTerms: string[]
  vfxDirective: string
}

export function agySettingsStylePresetId(value: string): `custom-${string}` {
  const hex = createHash('sha256').update(`settings-style-preset:${value}`).digest('hex')
  return `custom-${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

export function isGlobalSettingsStylePresetId(id: string): boolean {
  try {
    const rows = db.select({ value: schema.stylePresets.value, isActive: schema.stylePresets.isActive }).from(schema.stylePresets).all()
    return rows.some(row => row.isActive && agySettingsStylePresetId(row.value) === id)
  } catch {
    return false
  }
}

export function resolveLatestProjectStylePreset(preset?: ScriptVideoStylePreset | null): ScriptVideoStylePreset | undefined {
  if (!preset) return undefined
  try {
    const rows = db.select().from(schema.stylePresets).all()
    const hit = rows.find(row => row.isActive && agySettingsStylePresetId(row.value) === preset.id)
    if (hit) {
      return {
        id: preset.id,
        name: hit.name.trim() || preset.name,
        prefix: (hit.prompt ?? '').trim(),
      }
    }
  } catch {
    // fallback to saved snapshot
  }
  return preset
}

export interface UnifiedAgyStylePreset extends ScriptVideoStylePreset {
  description?: string
  value?: string
}

export async function listUnifiedAgyStylePresets(_store?: ScriptVideoStore): Promise<UnifiedAgyStylePreset[]> {
  const result: UnifiedAgyStylePreset[] = []
  const seenIds = new Set<string>()
  const seenNames = new Set<string>()

  const rows = db.select().from(schema.stylePresets).all()
    .filter(row => row.isActive)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0) || a.id - b.id)

  for (const row of rows) {
    const id = agySettingsStylePresetId(row.value)
    const name = row.name.trim()
    const candidate: UnifiedAgyStylePreset = {
      id,
      name,
      prefix: (row.prompt ?? '').trim(),
      description: row.description || undefined,
      value: row.value,
    }
    if (!isScriptVideoStylePreset(candidate) || seenIds.has(id) || seenNames.has(name)) continue
    seenIds.add(id)
    seenNames.add(name)
    result.push(candidate)
  }

  return result
}

export function resolveStoryboardStyleProfile(preset?: ScriptVideoStylePreset | null): StoryboardStyleProfile {
  const latest = resolveLatestProjectStylePreset(preset)
  const name = latest?.name?.trim() || '3D 漫剧'
  const prefix = latest?.prefix?.trim() || ''
  const combined = `${name} ${prefix}`

  const isLiveAction = /仿真人|真人实拍|实拍写实|影视实拍|古装实拍|实拍电影|live-action|photoreal/iu.test(combined)
    && !/3D\s*CG|3D\s*漫剧|3D\s*建模|UE5/iu.test(name)

  if (isLiveAction) {
    const isDefaultLive = !prefix || prefix.includes('8K 影视级仿真人实拍')
    const baseHeader = isDefaultLive
      ? PHOTOREAL_LIVE_QUALITY_HEADER
      : `${prefix.replace(/[。.]$/u, '')}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，面部干爽无泪痕无多余水渍。`
    const combatHeader = isDefaultLive
      ? PHOTOREAL_LIVE_COMBAT_QUALITY_HEADER
      : `${prefix.replace(/[。.]$/u, '')}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，真实汗渍/血渍附着。`
    const sig = isDefaultLive ? '8K 影视级仿真人实拍' : baseHeader.slice(0, Math.min(18, baseHeader.length))
    return {
      mode: 'live-action',
      name,
      qualityHeader: baseHeader,
      combatQualityHeader: combatHeader,
      qualitySignature: sig,
      allowComicImpactFrames: false,
      forbiddenTerms: [
        '3D 建模人物', '3D建模人物', '3D CG', 'UE5 Path Tracing', 'Lumen 全局光照',
        'Nanite', 'PBR 物理材质', '漫画冲击帧', '漫改冲击帧', '放射冲击帧', '黑白红高反差',
      ],
      vfxDirective: '纯电影实拍光影与真实物理特效体系（零 3D 建模词、零水墨、完全禁用黑白红漫画冲击帧）；打斗/重击改用实拍高速手持震动、升格慢动作、真实物理火星、碎石尘爆与精准光学景深表现。',
    }
  }

  const isDefault3d = !prefix
    || preset?.id === 'empty'
    || /3D\s*漫剧|3D\s*CG|UE5|冷色调|暖色调/iu.test(name)
    || prefix.includes('8K 3D CG 写实')

  if (isDefault3d) {
    return {
      mode: '3d-cg',
      name: preset?.name?.trim() || '3D 漫剧',
      qualityHeader: DRAMA_3D_QUALITY_HEADER,
      combatQualityHeader: DRAMA_3D_COMBAT_QUALITY_HEADER,
      qualitySignature: '8K 3D CG 写实，超精致 3D 建模人物',
      allowComicImpactFrames: true,
      forbiddenTerms: [],
      vfxDirective: '写实 3D CG 电影光影体系（零水墨）；文戏纯写实不使用冲击帧，仅正式战斗碰撞按轻/重/大招三级写出完整冲击帧参数。',
    }
  }

  const normalized = prefix.replace(/\s+/gu, ' ').trim()
  const header = `${normalized.replace(/[。.]$/u, '')}，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，面部干爽无泪痕无多余水渍。`
  return {
    mode: 'custom',
    name,
    qualityHeader: header,
    combatQualityHeader: header,
    qualitySignature: normalized.slice(0, Math.min(16, normalized.length)),
    allowComicImpactFrames: true,
    forbiddenTerms: ['3D 建模人物', 'UE5 Path Tracing', 'Nanite'],
    vfxDirective: `严格遵循「${name}」画风体系渲染，全程无BGM、无字幕、无水印。`,
  }
}
