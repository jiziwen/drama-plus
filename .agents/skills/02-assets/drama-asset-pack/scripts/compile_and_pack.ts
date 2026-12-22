#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { scriptVideoAssetImagePrompt } from '../../../../../backend/src/services/script-video-asset-image-prompt.js'
import { mergeAdaptedStyleIntoAssetPrompt } from '../../../../../backend/src/services/script-video-asset-style-filter.js'
import {
  buildStage2AssetPack,
  deriveStoryboardStyleProfile,
  resolveStylePresetByQuery,
  type RawAssetSpecItem,
} from '../../../drama-plus-bridge/scripts/lib/packs.js'

const PINK_ELEPHANT_OIL_RE = /禁用油光|拒绝油光|禁止磨皮|拒绝3D|禁止CG|无油光反光/u
const SCENE_COMPASS_RE = /(?:东侧|西侧|南侧|北侧|东墙|西墙|南墙|北墙|东北角|东南角|西北角|西南角|东北侧|东南侧|西北侧|西南侧)/u
const SCENE_NIGHT_BRIGHT_RE = /(?:银白月光|冷白月光|清亮月色|银白色月光|均匀洒满)/u
const NIGHT_SCENE_NAME_RE = /(?:^|[_｜|\-\s·])(?:夜|夜间|深夜|子夜|雪夜|雨夜|凌晨)(?:$|[_｜|\-\s·])/u
const NIGHT_DAYLIGHT_LEAK_RE = /(?:[4-9]\d{3}\s*[kK]|1\d{4}\s*[kK]|正午(?:清澈)?(?:浅暖白)?日光|自然日光|白天场景保持明亮|禁止生成黑夜感|明亮通透|曝光充足偏高)/u

export interface StandardThreeViewCompileParams {
  workDir: string
  dramaName: string
  styleQuery: string
  assetsInputPath: string
  scriptPath?: string
  outPackPath?: string
}

/**
 * Exclusive compiler for `drama-asset-pack` (标准 0.618 三视图提资产):
 * Applies smart per-kind/per-time style filtering, wraps 0.618 golden-ratio 3-views /
 * left-1-right-2 scene 3-grids / white-BG isolated props, enforces relative-coordinate &
 * night anti-brightening craft gates, then delegates to the prompt-neutral `buildStage2AssetPack`.
 */
export function compileAndBuildStandardThreeViewAssetPack(params: StandardThreeViewCompileParams) {
  const style = resolveStylePresetByQuery(params.styleQuery)
  const styleProfile = deriveStoryboardStyleProfile(style)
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
    compiledAssets.push({
      ...rest,
      name,
      imagePrompt,
    })
  }

  if (violations.length) {
    throw new Error(`标准 0.618 三视图流派门禁拦截（共 ${violations.length} 处）：\n- ${violations.join('\n- ')}`)
  }

  fs.mkdirSync(params.workDir, { recursive: true })
  const compiledPath = path.join(params.workDir, 'assets-compiled.json')
  fs.writeFileSync(compiledPath, JSON.stringify({ assets: compiledAssets }, null, 2), 'utf8')

  return buildStage2AssetPack({
    workDir: params.workDir,
    dramaName: params.dramaName,
    styleQuery: params.styleQuery,
    assetsInputPath: compiledPath,
    scriptPath: params.scriptPath,
    outPackPath: params.outPackPath,
  })
}

function defaultStudioDir(dramaName: string): string {
  const safe = dramaName.trim().replace(/[\\/:*?"<>|]+/gu, '_')
  return path.resolve(process.cwd(), 'data', 'agy-studio', safe)
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const argv = process.argv.slice(2)
  const flags = new Map<string, string>()
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]!
    if (tok.startsWith('--') && argv[i + 1] && !argv[i + 1]!.startsWith('--')) {
      flags.set(tok.slice(2), argv[i + 1]!)
      i++
    }
  }
  const drama = flags.get('drama')
  const style = flags.get('style')
  const assets = flags.get('assets')
  if (!drama || !style || !assets) {
    console.error('用法：compile_and_pack.ts --drama <剧名> --style <画风名或value> --assets <assets-raw目录或JSON> [--script <标准剧本.md>] [--work-dir <dir>] [--out <pack.json>]')
    process.exit(1)
  }
  const workDir = flags.get('work-dir') ? path.resolve(flags.get('work-dir')!) : defaultStudioDir(drama)
  try {
    const res = compileAndBuildStandardThreeViewAssetPack({
      workDir,
      dramaName: drama,
      styleQuery: style,
      assetsInputPath: assets,
      scriptPath: flags.get('script'),
      outPackPath: flags.get('out'),
    })
    console.log(JSON.stringify(res, null, 2))
  } catch (err) {
    console.error(`[drama-asset-pack ERROR] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  }
}
