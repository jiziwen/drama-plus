import fs from 'node:fs'
import path from 'node:path'
import { scriptVideoAssetImagePrompt } from '../../../../../backend/src/services/script-video-asset-image-prompt.js'
import { mergeAdaptedStyleIntoAssetPrompt } from '../../../../../backend/src/services/script-video-asset-style-filter.js'
import {
  buildStandaloneStage2Pack,
  loadRawAssetSpecs,
  type RawAssetSpecItem,
} from './standalone-pack-builders.js'
import {
  deriveStoryboardStyleProfile,
  resolveStandaloneStylePreset,
  type StandaloneStylePreset,
} from './standalone-style-and-schema.js'

const PINK_ELEPHANT_OIL_RE = /禁用油光|拒绝油光|禁止磨皮|拒绝3D|禁止CG|无油光反光/u
const SCENE_COMPASS_RE = /(?:东侧|西侧|南侧|北侧|东墙|西墙|南墙|北墙|东北角|东南角|西北角|西南角|东北侧|东南侧|西北侧|西南侧)/u
const SCENE_NIGHT_BRIGHT_RE = /(?:银白月光|冷白月光|清亮月色|银白色月光|均匀洒满)/u
const NIGHT_SCENE_NAME_RE = /(?:^|[_｜|\-\s·])(?:夜|夜间|深夜|子夜|雪夜|雨夜|凌晨)(?:$|[_｜|\-\s·])/u
const NIGHT_DAYLIGHT_LEAK_RE = /(?:[4-9]\d{3}\s*[kK]|1\d{4}\s*[kK]|正午(?:清澈)?(?:浅暖白)?日光|自然日光|白天场景保持明亮|禁止生成黑夜感|明亮通透|曝光充足偏高)/u

export function compileStandardThreeViewAssets(params: {
  workDir: string
  dramaName: string
  styleQuery: string
  assetsInputPath: string
  scriptPath?: string
  outPackPath?: string
  extraStyles?: readonly StandaloneStylePreset[]
}) {
  const style = resolveStandaloneStylePreset(params.styleQuery, params.extraStyles)
  const styleProfile = deriveStoryboardStyleProfile(style)
  const rawItems = loadRawAssetSpecs(path.resolve(params.assetsInputPath))
  const violations: string[] = []
  const compiledAssets: RawAssetSpecItem[] = []

  for (const item of rawItems) {
    const name = String(item.name || '').trim()
    if (!name) continue
    const desc = String(item.visualDescription || item.imagePrompt || '').trim()
    if (!desc) {
      violations.push(`资产「${name}」缺少 visualDescription 外观描述`)
      continue
    }
    if (styleProfile.mode === 'live-action') {
      const oilHit = PINK_ELEPHANT_OIL_RE.exec(desc)
      if (oilHit) {
        violations.push(`实拍资产「${name}」含反向激活油光词「${oilHit[0]}」，请改为纯正向哑光肤质词`)
      }
    }
    if (item.kind === 'scene') {
      const compassHit = SCENE_COMPASS_RE.exec(desc)
      if (compassHit) {
        violations.push(`场景「${name}」含生图模型难以理解的绝对罗盘词「${compassHit[0]}」，请换算为以主入口面朝深处为准的相对坐标（深处正墙 / 左手墙 / 右手墙 / 入口墙（机位身后） / 左后墙角 / 右前墙角）`)
      }
      if (NIGHT_SCENE_NAME_RE.test(`${name} ${item.assetIdentity ?? ''}`)) {
        const brightHit = SCENE_NIGHT_BRIGHT_RE.exec(desc)
        if (brightHit) {
          violations.push(`夜戏场景「${name}」含易提亮成清晨的月光词「${brightHit[0]}」，请改用深靛蓝/深蓝黑极低照度暗夜压暗表述`)
        }
      }
    }

    const isCrowd = Boolean(item.isCrowd)
    const bodyWithAdaptedStyle = mergeAdaptedStyleIntoAssetPrompt(style.prefix, {
      kind: item.kind,
      name,
      assetIdentity: item.assetIdentity,
      description: desc,
      isCrowd,
    })
    const imagePrompt = scriptVideoAssetImagePrompt(item.kind, bodyWithAdaptedStyle, name, isCrowd)
    if (item.kind === 'scene' && NIGHT_SCENE_NAME_RE.test(`${name} ${item.assetIdentity ?? ''}`)) {
      const daylightHit = NIGHT_DAYLIGHT_LEAK_RE.exec(imagePrompt)
      if (daylightHit) {
        violations.push(`夜戏场景「${name}」混入白昼/高亮色温词「${daylightHit[0]}」，请仅保留媒介质感并按夜戏极低照度布光`)
      }
    }

    const { visualDescription: _vd, ...rest } = item
    compiledAssets.push({ ...rest, name, imagePrompt })
  }

  if (violations.length) {
    throw new Error(`标准 0.618 三视图流派门禁拦截（共 ${violations.length} 处）：\n- ${violations.join('\n- ')}`)
  }

  fs.mkdirSync(params.workDir, { recursive: true })
  const compiledPath = path.join(params.workDir, 'assets-compiled.json')
  fs.writeFileSync(compiledPath, JSON.stringify({ assets: compiledAssets }, null, 2), 'utf8')

  return buildStandaloneStage2Pack({
    workDir: params.workDir,
    dramaName: params.dramaName,
    styleQuery: params.styleQuery,
    assetsInputPath: compiledPath,
    scriptPath: params.scriptPath,
    outPackPath: params.outPackPath,
    extraStyles: params.extraStyles,
  })
}
