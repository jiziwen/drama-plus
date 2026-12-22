export type AssetStyleTargetKind = 'character' | 'scene' | 'prop' | 'creature'

export interface AssetStyleAdaptOptions {
  kind: AssetStyleTargetKind
  name?: string
  assetIdentity?: string
  description?: string
  isCrowd?: boolean
}

const META_WRAPPER_RE = /具体内容（需根据[^）]*）（需根据[^）]*）[^：:\r\n]*[：:]?/gu
const LINE_LABEL_PREFIX_RE = /^(?:全局核心要求复核确认画面(?:风格|为)|相机\s*\/\s*镜头参数|光影质感|画质规格|色调倾向|影调)\s*[：:]?\s*/u

// Universal drops for ALL static reference sheets (video/audio/BGM noise, Kelvin/WB overrides, portrait bokeh, time-of-day/exposure overrides)
const UNIVERSAL_STATIC_DROP_RE = new RegExp([
  // Video / audio / subtitle noise
  '^\\d+\\s*帧',
  '全程无背景音乐',
  '(?:禁止(?:生成|出现)|不许出现|避免)(?:背景音乐|环境氛围音|字幕|文字)',
  '无字幕',
  '不要出现重复的人物',
  '只有(?:必要物理)?音效',
  '仅保留对白',
  '(?:^|和)角色台词$',
  '^具体内容$',
  '^图片画风影调参考$',
  // Kelvin color temperatures (4-5 digits + K, e.g. 3200K / 4200K / 5500K / 6500K; preserves 4K / 8K resolution!) & white balance
  '\\b[1-9]\\d{3,4}\\s*[kK]\\b',
  '白平衡',
  '色温',
  'white\\s*balance',
  'color\\s*temperature',
  // Portrait lens shallow depth-of-field / bokeh (breaks full-body 3-views and 3-grid scene sheets)
  'f\\/\\d+(?:\\.\\d+)?\\s*大光圈',
  '超浅景深',
  '浅景深',
  '焦外柔焦',
  '眼部对焦',
  '\\d+mm(?:\\/\\d+mm)?\\s*中长焦定焦',
  // Global daylight / bright exposure / time-of-day / moody hard-shadow overrides
  '漫反射散射光',
  '均匀散射光',
  '曝光(?:均匀|充足|偏高|偏低)',
  '(?:高|低)曝光',
  '明亮通透',
  '清爽明亮',
  '清爽通透',
  '^明亮$',
  '明亮高质感',
  '整体画面清爽',
  '禁止生成黑夜感',
  '暗部保留充足细节',
  '(?:白天|室内|夜晚)场景(?:保持|使用)',
  '自然日光',
  '街道阳光',
  '光线穿过室内窗边',
  '现代浪漫感',
  '正午',
  '暖阳',
  '城市夜景灯光',
  '咖啡厅玻璃',
  '霓虹反射',
  'natural\\s+daylight',
  'nostalgic\\s+warm\\s+glow',
  'light\\s+airy\\s+atmosphere',
  'dramatic\\s+anime\\s+key\\s+lighting',
  '低调戏剧光',
  '伦勃朗光',
  '硬调肖像',
  'Chiaroscuro',
  '高反差硬光',
  '侧前方主光',
  '弱轮廓光',
  '低调布光',
  '深邃阴影',
  '硬光质感',
  '暗部压黑',
  '柔和高反差但不压黑',
  '画面带有柔和泛光',
  '清晰自然方向光照射',
  '体积光轻微可见',
  '(?:暖|冷)色调',
  '电影\\s*LUT\\s*调色',
  '蓝灰低饱和调色',
  '^暗色系$',
  '冷暖对比',
  '恋爱氛围',
].join('|'), 'iu')

// Human skin / hair / makeup / facial expression / portrait tokens — must never pollute empty scenes, props, or creatures
const HUMAN_PORTRAIT_DROP_RE = new RegExp([
  '人物皮肤',
  '角色皮肤',
  '皮肤(?:覆|纹理|触发|内部|细节)',
  '哑光定妆',
  '散粉感',
  '真实肌理',
  '细微毛孔',
  '毛孔细节',
  '肤质细腻',
  '肤色',
  '血肉感',
  '自然血色',
  '发丝',
  '自然黑发',
  '微表情',
  '面部(?:光影|干爽)',
  '无泪痕',
  '人物面部',
  '写实人像',
  '单反定妆照',
  '人物质感',
  '布料动力学',
  'character\\s+design',
  'large-eyed',
].join('|'), 'iu')

// Environment / background / aspect-ratio framing tokens — dropped on isolated white-background props & creatures
const ISOLATED_OBJECT_ENV_DROP_RE = new RegExp([
  '^16:9\\s*画幅$',
  '暗部(?:层次|黑位)扎实',
  '高光轻柔收束',
  '实拍纪实(?:电影)?氛围',
  '远景空气透视',
  '空间纵深强',
  '空气中有干净细腻的氛围感',
  'painted\\s+backgrounds',
  'hand-painted.*backgrounds',
  'storybook\\s+atmosphere',
  'background\\s+art\\s+quality',
].join('|'), 'iu')

const NIGHT_OR_DARK_NAME_RE = /(?:^|[_｜|\-\s·])(?:夜|夜间|深夜|子夜|雪夜|雨夜|凌晨)(?:$|[_｜|\-\s·])|(?:夜景|黑夜|地牢|死牢|天牢|密室|地宫)/u
const NIGHT_OR_DARK_DESC_RE = /(?:深夜|子夜|黑夜|纯黑如墨|极低照度|深靛蓝|暗夜)/u

export function isNightOrDarkSceneAsset(opts: { name?: string; assetIdentity?: string; description?: string }): boolean {
  const header = `${opts.name ?? ''} ${opts.assetIdentity ?? ''}`
  if (NIGHT_OR_DARK_NAME_RE.test(header)) return true
  return Boolean(opts.description && NIGHT_OR_DARK_DESC_RE.test(opts.description))
}

function rewriteMixedClauseForNonCharacter(clause: string, kind: Exclude<AssetStyleTargetKind, 'character'>): string {
  let out = clause
    .replace(/未修图(?:影视剧|古装剧组)?单反定妆照(?:与)?/gu, '')
    .replace(
      /保留人物与服(?:饰|化道)固有色/gu,
      kind === 'scene' ? '保留建筑与环境器物固有色' : kind === 'prop' ? '保留器物固有色' : '保留生物固有色',
    )
    .replace(
      /超精致\s*3D\s*建模人物/gu,
      kind === 'scene' ? '超精致 3D 场景建模' : kind === 'prop' ? '超精致 3D 器物建模' : '超精致 3D 生物建模',
    )
  if (kind === 'scene') {
    out = out
      .replace(/棉麻布料垂坠与(?=.+器物)/gu, '')
      .replace(/金属兵刃带(?=.+旧化质感)/gu, '金属与器物带')
  } else if (kind === 'prop') {
    out = out.replace(/棉麻布料垂坠与(?=.+器物)/gu, '')
  }
  return out.trim()
}

/**
 * Extracts only the non-conflicting rendering medium & material texture tokens
 * from a global style preset for a specific static asset type, stripping out
 * Kelvin/white-balance/daylight/exposure overrides and cross-category portrait noise.
 */
export function adaptStylePrefixForAsset(
  stylePrefix: string | undefined | null,
  opts: AssetStyleAdaptOptions,
): string {
  const raw = (stylePrefix ?? '').trim()
  if (!raw) return ''

  const usesAsciiPunct = !/[，。；]/u.test(raw) && /,\s/u.test(raw)
  const cleanedBlock = raw.replace(META_WRAPPER_RE, '\n')
  const rawClauses = cleanedBlock
    .split(/[\r\n]+/u)
    .map(line => line.trim().replace(LINE_LABEL_PREFIX_RE, ''))
    .flatMap(line => line.split(/[，；。]+|,\s+|;\s+|\.\s+/u))

  const kept: string[] = []
  const seen = new Set<string>()

  for (const piece of rawClauses) {
    let clause = piece.trim().replace(/^[、，,;；.。：:\s]+|[、，,;；.。\s]+$/gu, '')
    if (!clause) continue

    if (opts.kind !== 'character') {
      clause = rewriteMixedClauseForNonCharacter(clause, opts.kind)
      if (!clause) continue
    }

    // Filter sub-items joined by `、` when some sub-items are portrait/lighting directives
    if (clause.includes('、') && !/(?:织物|皮毛|器物|材质|纹理)/u.test(clause)) {
      const subKept = clause
        .split('、')
        .map(s => s.trim())
        .filter(s => s && !UNIVERSAL_STATIC_DROP_RE.test(s) && (opts.kind === 'character' || !HUMAN_PORTRAIT_DROP_RE.test(s)))
      clause = subKept.join('、')
      if (!clause) continue
    }

    if (UNIVERSAL_STATIC_DROP_RE.test(clause)) continue
    if (opts.kind !== 'character' && HUMAN_PORTRAIT_DROP_RE.test(clause)) continue
    if ((opts.kind === 'prop' || opts.kind === 'creature') && ISOLATED_OBJECT_ENV_DROP_RE.test(clause)) continue

    const dedupeKey = clause.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    kept.push(clause)
  }

  if (!kept.length) return ''
  return usesAsciiPunct ? kept.join(', ') : `${kept.join('，')}。`
}

/**
 * Sanitizes an already-generated asset prompt (e.g. from LLM extraction or an external
 * fullImagePrompt template) so `[0.画风与光影]` or night-scene headers don't retain leaked
 * daylight / Kelvin / human-skin tokens.
 */
export function sanitizeExtractedAssetPrompt(
  kind: AssetStyleTargetKind,
  prompt: string,
  name?: string,
  assetIdentity?: string,
): string {
  let out = prompt.trim()
  if (!out) return out

  if (kind === 'scene') {
    out = out.replace(/^(\[0[.．]\s*画风与光影\]\s*[:：]?\s*)([^\r\n]+)/mu, (_all, tag: string, body: string) => {
      const hasEmptyShotTail = /纯空镜/u.test(body)
      const adapted = adaptStylePrefixForAsset(body.replace(/[，,、\s]*纯空镜[。.]?/gu, ''), {
        kind: 'scene',
        name,
        assetIdentity,
        description: out,
      }).replace(/[。.]$/u, '')
      const core = adapted || '沿用项目画风媒介质感'
      return `${tag}${hasEmptyShotTail ? `${core}，纯空镜。` : `${core}。`}`
    })

    if (isNightOrDarkSceneAsset({ name, assetIdentity, description: out })) {
      out = out
        .replace(/[1-9]\d{3,4}\s*[kK]\s*正午[^，,；;。\r\n]*[，,；;]?/gu, '')
        .replace(/正午(?:清澈)?(?:浅暖白)?日光[，,；;]?/gu, '')
        .replace(/白天场景保持明亮自然日光[，,]?\s*禁止生成黑夜感[，,；;。]?/gu, '')
    }
  }
  return out
}

export function mergeAdaptedStyleIntoAssetPrompt(
  stylePrefix: string | undefined | null,
  opts: AssetStyleAdaptOptions & { description: string; isFullPrompt?: boolean },
): string {
  const sanitizedDesc = sanitizeExtractedAssetPrompt(opts.kind, opts.description, opts.name, opts.assetIdentity)
  const adapted = adaptStylePrefixForAsset(stylePrefix, opts)
  if (!adapted) return sanitizedDesc

  const adaptedCore = adapted.replace(/[。.]$/u, '').trim()
  const firstClause = adaptedCore.split(/[，,]/u)[0]?.trim() || ''
  if (sanitizedDesc.includes(adaptedCore) || (firstClause.length >= 6 && sanitizedDesc.includes(firstClause))) {
    return sanitizedDesc
  }

  if (opts.kind === 'scene') {
    if (/^\[0[.．]\s*画风/mu.test(sanitizedDesc)) return sanitizedDesc
    if (/^\[1[.．]\s*空间档案\]/mu.test(sanitizedDesc)) {
      return `[0.画风与光影] ${adaptedCore}，纯空镜。\n${sanitizedDesc}`
    }
  }

  return `${adapted}\n${sanitizedDesc}`
}
