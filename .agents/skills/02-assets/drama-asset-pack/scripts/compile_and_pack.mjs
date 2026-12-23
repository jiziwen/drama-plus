#!/usr/bin/env node
// ============================================================================
// 阶段 2（drama-asset-pack 专属）：0.618 三视图独立纯 Node 编译、门禁校验与打包器
// 用法：node compile_and_pack.mjs --drama <剧名> --style <画风名或value> --assets <assets-raw目录或JSON>
// ============================================================================

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  buildStandardAssetImagePrompt,
  mergeAdaptedStyleIntoAssetPrompt,
} from './three_view_templates.mjs'

// 可在短剧工坊直接调整的三大流派生图护栏词表：
export const PINK_ELEPHANT_OIL_RE = /禁用油光|拒绝油光|禁止磨皮|拒绝3D|禁止CG|无油光反光/u
export const SCENE_COMPASS_RE = /(?:东侧|西侧|南侧|北侧|东墙|西墙|南墙|北墙|东北角|东南角|西北角|西南角|东北侧|东南侧|西北侧|西南侧)/u
export const SCENE_NIGHT_BRIGHT_RE = /(?:银白月光|冷白月光|清亮月色|银白色月光|均匀洒满)/u
export const NIGHT_SCENE_NAME_RE = /(?:^|[_｜|\-\s·])(?:夜|夜间|深夜|子夜|雪夜|雨夜|凌晨)(?:$|[_｜|\-\s·])/u
export const NIGHT_DAYLIGHT_LEAK_RE = /(?:[4-9]\d{3}\s*[kK]|1\d{4}\s*[kK]|正午(?:清澈)?(?:浅暖白)?日光|自然日光|白天场景保持明亮|禁止生成黑夜感|明亮通透|曝光充足偏高)/u
export const UNIVERSAL_GORE_400_RE = /血肉模糊|皮肉翻卷|残肢|断肢|内脏|开膛|脑浆|割喉/u

function normalizePackKey(value) {
  return String(value || '').normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '')
}

function stylePresetId(value) {
  const hex = createHash('sha256').update(`settings-style-preset:${value}`).digest('hex')
  return `custom-${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const BUILTIN_STYLE_SEEDS = [
  {
    id: stylePresetId('photoreal-live'),
    value: 'photoreal-live',
    name: '仿真人实拍',
    prefix: '真人实拍摄影质感，全画幅电影定焦实景拍摄，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部层次扎实，中性真实白平衡，保留人物与服饰固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥蓬松自然发丝与真实微表情，棉麻布料垂坠与器物旧化质感朴实厚重，未修图影视剧单反定妆照实拍纪实氛围。',
  },
  {
    id: stylePresetId('daguaren-live'),
    value: 'daguaren-live',
    name: '古装实拍·大官人',
    prefix: '东方古装真人实拍摄影质感，全画幅电影定焦实景拍摄，自然柔和漫反射散射光，曝光均匀克制，高光轻柔收束，暗部黑位扎实且保留微弱环境反光，白平衡中性微暖，保留人物与服化道固有色，人物皮肤覆薄层哑光定妆散粉感、呈干爽雾面自然哑光真实肌理与清晰细微毛孔，干燥略毛躁自然黑发与真实微表情，粗麻斜纹织物、哑光皮毛与做旧哑光黄铜器物质感朴实厚重，未修图古装剧组单反定妆照与实拍纪实电影氛围。',
  },
  {
    id: stylePresetId('3d'),
    value: '3d',
    name: '3D 漫剧',
    prefix: '8K 3D CG 写实，超精致 3D 建模人物，PBR 物理材质，16:9 画幅，60 帧全程无背景音乐，无字幕，无水印，纯画面输出电影级色彩分级，UE5 Path Tracing，Lumen 全局光照，Nanite 几何精度，35mm Kodak 5219 胶片颗粒，色彩空间 Rec.2020，人物皮肤纹理、发丝动态与面部微表情超写实，面部干爽无泪痕无多余水渍，布料动力学真实，金属兵刃带使用划痕与旧化质感。',
  },
  { id: stylePresetId('cool-tone'), value: 'cool-tone', name: '冷色调', prefix: '3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，HDR高动态范围成像，细节极度丰富真实，低调高反差影调，蓝灰低饱和调色，暗部压黑但保留细节，人物皮肤触发高级次表面散射SSS，肤质细腻真实。' },
  { id: stylePresetId('warm-tone'), value: 'warm-tone', name: '暖色调', prefix: '3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，现代甜宠3D漫剧明亮高质感影调，清爽通透，柔和高反差但不压黑，人物皮肤触发高级次表面散射SSS，肤质细腻真实。' },
  { id: stylePresetId('anime'), value: 'anime', name: '日漫赛璐璐', prefix: 'Japanese TV anime style, clean cel shading with hard-edged shadow shapes, crisp uniform black line art, vivid saturated color palette, expressive large-eyed character design with on-model proportions, detailed hand-painted anime backgrounds, avoid 3D CGI look, avoid photorealism' },
  { id: stylePresetId('ghibli'), value: 'ghibli', name: '吉卜力手绘', prefix: 'Studio Ghibli hand-drawn animation style, soft painterly brushwork with organic hand-crafted line quality, lush warm watercolor painted backgrounds, muted earthy natural color palette, avoid hard cel shading, avoid 3D render look, avoid photorealism' },
  { id: stylePresetId('watercolor'), value: 'watercolor', name: '水彩绘本', prefix: 'delicate watercolor storybook illustration, soft translucent color washes, visible cold-press paper texture, fluid hand-painted brushstrokes, harmonious pastel palette, avoid 3D rendering, avoid photorealism' },
  { id: stylePresetId('comic'), value: 'comic', name: '美式漫画', prefix: 'Western graphic-novel comic book style, bold confident black ink outlines, halftone dot shading and screentone gradients, dynamic saturated colors, avoid photorealistic rendering, avoid 3D CGI look' },
  { id: stylePresetId('guofeng'), value: 'guofeng', name: '国风 2.5D', prefix: 'Chinese guofeng 2.5D illustration style, semi-realistic donghua-quality character art, elegant flowing line work, rich traditional Chinese aesthetic elements, refined silk and fabric textures, avoid photorealism, avoid plastic 3D look' },
  { id: stylePresetId('webtoon'), value: 'webtoon', name: '韩系网漫', prefix: 'Korean webtoon manhwa style, clean digital painting with soft gradient shading, slim elegant character proportions, large expressive eyes, avoid 3D render look, avoid photorealism' },
  { id: stylePresetId('noir'), value: 'noir', name: '黑白漫画', prefix: 'black and white manga illustration, high-contrast monochrome ink work, dynamic hatching and cross-hatching shading, strictly no color, avoid photorealism, avoid 3D render look' },
  { id: stylePresetId('pen-ink-sketch'), value: 'pen-ink-sketch', name: '钢笔写生', prefix: 'monochrome pen-and-ink observational sketch, black ink on subtly textured white drawing paper, economical freehand contours, black and white only, avoid photorealism and 3D rendering' },
  { id: stylePresetId('skill-native-live'), value: 'skill-native-live', name: '套装自带画风 · 真人实拍', prefix: '' },
  { id: stylePresetId('skill-native-3d'), value: 'skill-native-3d', name: '套装自带画风 · 3D CG', prefix: '' },
  { id: stylePresetId('skill-native-2d'), value: 'skill-native-2d', name: '套装自带画风 · 2D 动漫', prefix: '' },
]

function readCachedStyles() {
  const candidates = [
    path.join(process.cwd(), '.drama-bridge-cache.json'),
    path.join(os.homedir(), '.config', 'drama-plus-bridge', 'style-cache.json'),
  ]
  for (const fp of candidates) {
    if (!fs.existsSync(fp)) continue
    try {
      const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'))
      if (Array.isArray(parsed?.stylePresets) && parsed.stylePresets.length > 0) {
        return parsed.stylePresets.filter(s => s && typeof s.name === 'string').map(s => ({
          id: String(s.id || stylePresetId(s.value || s.name)),
          name: String(s.name),
          value: String(s.value || s.id || ''),
          prefix: String(s.prefix ?? ''),
        }))
      }
    } catch { /* ignore */ }
  }
  return []
}

function resolveStylePreset(query, extraStyles = []) {
  const merged = []
  const byKey = new Map()
  for (const item of [...extraStyles, ...readCachedStyles(), ...BUILTIN_STYLE_SEEDS]) {
    if (!item?.name?.trim() || item.id === 'empty') continue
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
  if (!String(query || '').trim()) {
    throw new Error(`必须通过 --style 指定画风定调！可选：${merged.map(s => s.name).join(' / ')}`)
  }
  const q = String(query).trim().toLowerCase()
  const hit = merged.find(s =>
    s.id.toLowerCase() === q
    || (s.value || '').toLowerCase() === q
    || s.name.toLowerCase() === q
    || s.name.toLowerCase().includes(q),
  )
  if (!hit) {
    throw new Error(`未找到画风「${query}」（若刚在网页新建了自定义画风，请先执行 node drama-bridge.mjs sync 同步）。当前可用：${merged.map(s => s.name).join(' / ')}`)
  }
  return hit
}

function isLiveActionStyle(style) {
  const combined = `${style.name || ''} ${style.prefix || ''}`
  const is2d = /2D\s*动漫|日漫|赛璐璐|吉卜力|水彩绘本|cel\s*shading|anime\s*style|Ghibli|watercolor/iu.test(combined)
  return !is2d && /仿真人|真人实拍|实拍写实|影视实拍|古装实拍|实拍电影|live-action|photoreal/iu.test(combined) && !/3D\s*CG|3D\s*漫剧|3D\s*建模|UE5/iu.test(style.name || '')
}

function formatVoiceTemplate(character, voiceTag) {
  const prefix = '禁止出现背景音乐，禁止字幕：帮我制作一个视频，一个古风3d人物坐在桌子前，情感丰富地念出这段台词：'
  const speaker = String(character || '').trim().replace(/[\r\n]+/gu, ' ') || '角色'
  const tag = String(voiceTag || '').trim().replace(/[\r\n]+/gu, ' ').replace(/^[【[]+|[】\]]+$/gu, '').trim() || '自然声线'
  return `${prefix}\n${speaker}：【${tag}】：“把场地清出来，四周派人把守，闲人一概不准靠近。”`
}

function parseScriptEpisodesForReadyDigest(markdown) {
  const lines = String(markdown || '').replace(/\r\n/gu, '\n').split('\n')
  const episodes = []
  let current = null
  const flush = () => {
    if (!current) return
    episodes.push({ number: current.num, script: current.buf.join('\n').trim() })
  }
  for (const line of lines) {
    const m = /^\s*(?:#{1,4}\s*)?第\s*(\d{1,4})\s*集[：:\s—\-｜|]+(.+?)\s*$/u.exec(line)
    if (m) {
      flush()
      current = { num: Number(m[1]), buf: [line] }
      continue
    }
    if (current) current.buf.push(line)
  }
  flush()
  return episodes
}

function loadRawAssetSpecs(absInput) {
  const rawItems = []
  const loadFile = (fp) => {
    const parsed = JSON.parse(fs.readFileSync(fp, 'utf8'))
    const arr = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.assets) ? parsed.assets : [])
    for (const item of arr) if (item && typeof item === 'object') rawItems.push(item)
  }
  if (fs.statSync(absInput).isDirectory()) {
    for (const f of fs.readdirSync(absInput).filter(n => n.endsWith('.json')).sort()) loadFile(path.join(absInput, f))
  } else {
    loadFile(absInput)
  }
  if (!rawItems.length) throw new Error(`未在 ${absInput} 中读取到任何有效资产项`)
  return rawItems
}

export function compileAndBuildStandardThreeViewAssetPack(params) {
  const style = resolveStylePreset(params.styleQuery, params.extraStyles || [])
  const liveAction = isLiveActionStyle(style)
  const rawItems = loadRawAssetSpecs(path.resolve(params.assetsInputPath))
  const violations = []
  const compiledAssets = []

  for (const item of rawItems) {
    const name = String(item.name || '').trim()
    if (!name) continue
    const desc = String(item.visualDescription || item.imagePrompt || '').trim()
    if (!desc) {
      violations.push(`资产「${name}」缺少 visualDescription 外观描述`)
      continue
    }
    if (/[@`"'\r\n\t]/u.test(name) || /[\u4e00-\u9fa5][\u00c0-\u024f]+$/u.test(name)) {
      violations.push(`资产名「${name}」包含非法字符或末尾误触乱码`)
    }
    if (liveAction) {
      const oilHit = PINK_ELEPHANT_OIL_RE.exec(desc)
      if (oilHit) violations.push(`实拍资产「${name}」含反向激活油光词「${oilHit[0]}」，请改为纯正向哑光肤质词`)
    }
    if (item.kind === 'scene') {
      const compassHit = SCENE_COMPASS_RE.exec(desc)
      if (compassHit) {
        violations.push(`场景「${name}」含生图模型难以理解的绝对罗盘词「${compassHit[0]}」，请换算为入口相对坐标（深处正墙 / 左手墙 / 右手墙 / 入口墙（机位身后） / 左后墙角 / 右前墙角）`)
      }
      if (NIGHT_SCENE_NAME_RE.test(`${name} ${item.assetIdentity ?? ''}`)) {
        const brightHit = SCENE_NIGHT_BRIGHT_RE.exec(desc)
        if (brightHit) violations.push(`夜戏场景「${name}」含易提亮成清晨的月光词「${brightHit[0]}」，请改用深靛蓝/深蓝黑极低照度暗夜压暗表述`)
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
    const imagePrompt = buildStandardAssetImagePrompt(item.kind, bodyWithAdaptedStyle, name, isCrowd)
    if (item.kind === 'scene' && NIGHT_SCENE_NAME_RE.test(`${name} ${item.assetIdentity ?? ''}`)) {
      const daylightHit = NIGHT_DAYLIGHT_LEAK_RE.exec(imagePrompt)
      if (daylightHit) violations.push(`夜戏场景「${name}」混入白昼/高亮色温词「${daylightHit[0]}」，请仅保留媒介质感并按夜戏极低照度布光`)
    }
    const goreHit = UNIVERSAL_GORE_400_RE.exec(imagePrompt)
    if (goreHit) violations.push(`资产「${name}」含平台通用 API-400 高危血腥违禁词「${goreHit[0]}」，请改用安全影视伤妆描述`)

    const { visualDescription: _vd, ...rest } = item
    compiledAssets.push({ ...rest, name, imagePrompt })
  }

  if (violations.length) {
    throw new Error(`标准 0.618 三视图流派门禁拦截（共 ${violations.length} 处）：\n- ${violations.join('\n- ')}`)
  }

  fs.mkdirSync(params.workDir, { recursive: true })
  const compiledPath = path.join(params.workDir, 'assets-compiled.json')
  fs.writeFileSync(compiledPath, JSON.stringify({ assets: compiledAssets }, null, 2), 'utf8')

  const byKey = new Map()
  for (const item of compiledAssets) {
    const isCrowd = Boolean(item.isCrowd)
    const key = `${item.kind}:${normalizePackKey(item.name)}`
    const prev = byKey.get(key)
    const eps = [...new Set([...(prev?.episodeNumbers ?? []), ...(item.episodeNumbers ?? [])])].sort((a, b) => a - b)
    const aliases = [...new Set([...(prev?.aliases ?? []), ...(item.aliases ?? [])])]
    const baseSpeaker = (item.assetIdentity?.split(/[｜|]/u)[0] || item.name.split('_')[0] || item.name).trim()
    const resolvedVoiceDesc = item.voiceDescription?.trim()
      || (item.voiceTag?.trim() && !isCrowd && (item.kind === 'character' || item.kind === 'creature')
        ? formatVoiceTemplate(baseSpeaker, item.voiceTag.trim())
        : undefined)

    byKey.set(key, {
      name: item.name,
      kind: item.kind,
      ...(isCrowd ? { isCrowd: true } : {}),
      ...(item.assetIdentity || prev?.assetIdentity ? { assetIdentity: item.assetIdentity || prev?.assetIdentity } : {}),
      ...(aliases.length ? { aliases } : {}),
      ...(eps.length ? { episodeNumbers: eps } : {}),
      ...(item.baseAssetName || prev?.baseAssetName ? { baseAssetName: item.baseAssetName || prev?.baseAssetName } : {}),
      imagePrompt: prev?.imagePrompt || item.imagePrompt,
      ...(resolvedVoiceDesc || prev?.voiceDescription ? { voiceDescription: resolvedVoiceDesc || prev?.voiceDescription } : {}),
      ...(item.confirmedVoiceAge || prev?.confirmedVoiceAge ? { confirmedVoiceAge: item.confirmedVoiceAge || prev?.confirmedVoiceAge } : {}),
      ...(item.voiceMode || prev?.voiceMode ? { voiceMode: item.voiceMode || prev?.voiceMode } : {}),
    })
  }

  const assets = [...byKey.values()]
  const ready = []
  const candidateScript = params.scriptPath
    ? path.resolve(params.scriptPath)
    : path.join(params.workDir, `${params.dramaName}_标准剧本.md`)
  if (fs.existsSync(candidateScript)) {
    const memberHash = a => createHash('sha256').update(`${a.kind}:${normalizePackKey(a.assetIdentity || a.name)}`).digest('hex')
    for (const ep of parseScriptEpisodesForReadyDigest(fs.readFileSync(candidateScript, 'utf8'))) {
      const epAssets = assets.filter(a => a.episodeNumbers?.includes(ep.number))
      if (epAssets.length > 0) {
        const digest = createHash('sha256').update(ep.script).digest('hex')
        ready.push({ number: ep.number, digest, members: epAssets.map(memberHash) })
      }
    }
  }

  const pack = {
    schema: 'drama-pack-v1',
    project: {
      title: params.dramaName,
      stylePreset: { id: style.id, name: style.name, prefix: style.prefix },
    },
    ...(ready.length ? { assetTransfer: { ready } } : {}),
    assets,
    episodes: [],
  }
  const packPath = params.outPackPath
    ? path.resolve(params.outPackPath)
    : path.join(params.workDir, `${params.dramaName}_02_资产包.drama-pack.json`)
  fs.writeFileSync(packPath, JSON.stringify(pack, null, 2), 'utf8')

  return { packPath, compiledPath, assetCount: assets.length, readyEpisodes: ready.length, styleName: style.name }
}

async function maybeFetchRemoteStyles() {
  try {
    let baseUrl = ''
    let token = ''
    const localCfgPath = path.join(process.cwd(), '.drama-bridge.json')
    if (fs.existsSync(localCfgPath)) {
      const cfg = JSON.parse(fs.readFileSync(localCfgPath, 'utf8'))
      baseUrl = String(cfg.serverUrl || cfg.baseUrl || '').replace(/\/+$/u, '')
      token = String(cfg.token || '')
    }
    const candidates = baseUrl ? [baseUrl] : ['http://127.0.0.1:3013', 'http://127.0.0.1:5679']
    for (const url of candidates) {
      const headers = { Accept: 'application/json', Origin: url, ...(token ? { 'X-Drama-Bridge-Token': token } : {}) }
      const res = await fetch(`${url}/api/v1/script-video/style-presets`, { headers, signal: AbortSignal.timeout(1200) }).catch(() => null)
      if (!res?.ok) continue
      const payload = await res.json().catch(() => null)
      const list = Array.isArray(payload?.data) ? payload.data : (Array.isArray(payload) ? payload : [])
      if (list.length > 0) {
        return list.filter(p => p && p.id !== 'empty').map(p => ({
          id: String(p.id), name: String(p.name), value: String(p.value || p.id), prefix: String(p.prefix || ''),
        }))
      }
    }
  } catch { /* ignore */ }
  return []
}

const isMain = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
})()
if (isMain) {
  ;(async () => {
    const argv = process.argv.slice(2)
    const flags = new Map()
    for (let i = 0; i < argv.length; i++) {
      const tok = argv[i]
      if (tok.startsWith('--') && i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags.set(tok.slice(2), argv[++i])
    }
    const drama = flags.get('drama')
    const style = flags.get('style')
    const assets = flags.get('assets')
    if (!drama || !style || !assets) {
      console.error('用法：node compile_and_pack.mjs --drama <剧名> --style <画风名或value> --assets <assets-raw目录或JSON> [--script <标准剧本.md>] [--work-dir <dir>] [--out <pack.json>]')
      process.exit(1)
    }
    const workDir = flags.get('work-dir')
      ? path.resolve(flags.get('work-dir'))
      : path.resolve(process.cwd(), 'data', 'agy-studio', drama.trim().replace(/[\\/:*?"<>|]+/gu, '_'))
    const extraStyles = await maybeFetchRemoteStyles()
    const res = compileAndBuildStandardThreeViewAssetPack({
      workDir,
      dramaName: drama,
      styleQuery: style,
      assetsInputPath: assets,
      scriptPath: flags.get('script'),
      outPackPath: flags.get('out'),
      extraStyles,
    })
    console.log(JSON.stringify(res, null, 2))
  })().catch((err) => {
    console.error(`[drama-asset-pack ERROR] ${err instanceof Error ? err.message : String(err)}`)
    process.exit(1)
  })
}
