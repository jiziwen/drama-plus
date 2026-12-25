import {
  type DramaPack,
  type DramaPackAsset,
  type DramaPackEpisode,
  normalizePackKey,
} from '../../../../../backend/src/services/script-video-pack-parser.js'
import { deriveStoryboardStyleProfile, resolveStylePresetByQuery, type StoryboardStyleProfile } from './packs.js'
import {
  validateStage1AntiLaziness,
  validateStage2AntiLaziness,
  validateStage3AntiLazinessAndTailContinuity,
} from './pack-quality-gates.js'

const PLACEHOLDER_JUNK_RE = /(?:\bTODO\b|待补充|此处省略|【略】|\{\{[^{}]{1,60}\}\})/iu
const EXTERNAL_TEMPLATE_LEAK_RE = /(?:@(?:CHR|SCN|PRP|AUD)-[A-Za-z0-9_\u4e00-\u9fa5-]+|<node\b|&lt;node&gt;|\{\{[^{}]{1,60}\}\})/gu
// Catch accidental Latin diacritic typo suffixes appended to CJK asset names (e.g. "十七_黑衣_带血迹å")
const STRAY_LATIN_TAIL_ON_CJK_RE = /[\u4e00-\u9fa5][\u00c0-\u024f]+$/u
const ILLEGAL_ASSET_NAME_CHAR_RE = /[@`"'\r\n\t]/u
const DIALOGUE_COSTUME_LEAK_RE = /^△[^：\n]+_[^：\n]+[：:]\s*[“"「]?[^”"」\n]*[\u4e00-\u9fa5]{1,12}_[\u4e00-\u9fa5]{1,12}/gmu
// Universal platform HTTP-400 gore ban only (genre-agnostic; aesthetic rules live inside individual Skills)
const UNIVERSAL_GORE_400_RE = /血肉模糊|皮肉翻卷|残肢|断肢|内脏|开膛|脑浆|割喉/u

export function validateStage1EpisodesGate(
  episodes: readonly DramaPackEpisode[],
  opts?: { workDir?: string },
): void {
  const errors: string[] = []
  if (!episodes.length) {
    errors.push('剧本包为空：未包含任何分集')
  }
  const seenNums = new Set<number>()
  for (const ep of episodes) {
    const label = `第 ${ep.number} 集（${ep.title}）`
    if (seenNums.has(ep.number)) {
      errors.push(`${label} 存在重复集号 ${ep.number}`)
    }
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
    if (junk) {
      errors.push(`${label} 残留未完成占位符「${junk[0]}」`)
    }
    const leak = DIALOGUE_COSTUME_LEAK_RE.exec(text)
    DIALOGUE_COSTUME_LEAK_RE.lastIndex = 0
    if (leak) {
      errors.push(`${label} 口播台词内疑似混入「_服装」资产后缀：${leak[0].slice(0, 42)}`)
    }
  }
  if (!errors.length) {
    errors.push(...validateStage1AntiLaziness(episodes, opts).errors)
  }
  if (errors.length) {
    throw new Error(`阶段 1 剧本包硬门禁拦截（共 ${errors.length} 处错误，已阻止打包/推送）：\n- ${errors.join('\n- ')}`)
  }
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

export function validateStage2AssetsGate(
  assets: readonly DramaPackAsset[],
  opts?: { styleProfile?: StoryboardStyleProfile | null; scriptText?: string },
): void {
  const errors: string[] = []
  if (!assets.length) {
    errors.push('资产包为空：未提取到任何资产')
  }
  const forbiddenTerms = (opts?.styleProfile?.forbiddenTerms ?? []).filter(
    t => t !== '漫画冲击帧' && t !== '黑白红高反差',
  )
  for (const asset of assets) {
    const name = asset.name.trim()
    if (ILLEGAL_ASSET_NAME_CHAR_RE.test(name)) {
      errors.push(`资产名「${name}」包含非法符号（禁止含 @、引号或反引号）`)
    }
    if (STRAY_LATIN_TAIL_ON_CJK_RE.test(name)) {
      errors.push(`资产名「${name}」末尾疑似误触乱码字符，请清理后再打包`)
    }
    if (asset.kind !== 'audio') {
      const prompt = (asset.imagePrompt || '').trim()
      if (prompt.length < 20) {
        errors.push(`资产「${name}」生图提示词过短（${prompt.length} 字）`)
      }
      const junk = PLACEHOLDER_JUNK_RE.exec(prompt) || EXTERNAL_TEMPLATE_LEAK_RE.exec(prompt)
      EXTERNAL_TEMPLATE_LEAK_RE.lastIndex = 0
      if (junk) {
        errors.push(`资产「${name}」生图提示词残留未替换模板占位符「${junk[0]}」`)
      }
      const goreHit = UNIVERSAL_GORE_400_RE.exec(prompt)
      if (goreHit) {
        errors.push(`资产「${name}」含平台通用 API-400 高危血腥违禁词「${goreHit[0]}」，请改用安全影视伤妆描述`)
      }
      if (forbiddenTerms.length) {
        const hitTerm = findUnnegatedForbiddenTerm(prompt, forbiddenTerms)
        if (hitTerm) {
          errors.push(`资产「${name}」与本剧锁定画风「${opts?.styleProfile?.name}」串台（混入冲突媒介词「${hitTerm}」）`)
        }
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

function extractPromptMentions(prompt: string, whitelistByNorm: Map<string, string>): {
  matchedNames: string[]
  unknownTokens: string[]
} {
  const matched = new Set<string>()
  const unknown: string[] = []
  // Match @ tokens up to whitespace or common CJK/ASCII punctuation
  const mentionRe = /@([^\s@，。！？、；：,.!?;:（）()【】\[\]「」『』“”"'《》<>]+)/gu
  // Sort known names longest-first so prefix matching works even when followed immediately by CJK verbs (e.g. "@安渔_粗布衣走进")
  const sortedKnown = [...whitelistByNorm.entries()].sort((a, b) => b[1].length - a[1].length)

  for (const m of prompt.matchAll(mentionRe)) {
    const rawToken = m[1]!.trim()
    if (!rawToken) continue
    const normToken = normalizePackKey(rawToken)
    if (whitelistByNorm.has(normToken)) {
      matched.add(whitelistByNorm.get(normToken)!)
      continue
    }
    // Check if token starts with a known asset name followed immediately by CJK action text (e.g. "@十七_黑衣_带血迹转身")
    let prefixHit: string | undefined
    for (const [, realName] of sortedKnown) {
      if (rawToken.startsWith(realName)) {
        prefixHit = realName
        break
      }
    }
    if (prefixHit) {
      matched.add(prefixHit)
    } else {
      unknown.push(`@${rawToken.slice(0, 28)}`)
    }
  }
  return { matchedNames: [...matched], unknownTokens: [...new Set(unknown)] }
}

export function validateStage3StoryboardsGate(
  episodes: readonly DramaPackEpisode[],
  opts?: {
    whitelistNames?: readonly string[] | null
    sceneAssetNames?: readonly string[] | null
    scriptByEpisode?: ReadonlyMap<number, string>
    styleProfile?: StoryboardStyleProfile | null
  },
): void {
  const errors: string[] = []
  if (!episodes.length) {
    errors.push('分镜包为空：未包含任何分集')
  }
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
      if (prompt.length < 30) {
        errors.push(`${segLabel} 分镜提示词过短（${prompt.length} 字），疑似残缺`)
      }
      const junk = PLACEHOLDER_JUNK_RE.exec(prompt)
      if (junk) {
        errors.push(`${segLabel} 残留未完成占位符「${junk[0]}」`)
      }
      const leaks = [...prompt.matchAll(EXTERNAL_TEMPLATE_LEAK_RE)].map(m => m[0])
      if (leaks.length) {
        errors.push(`${segLabel} 残留未转换的外部 Skill 模板标记（${[...new Set(leaks)].slice(0, 3).join('、')}），必须替换为项目真实 @资产名`)
      }

      if (opts?.styleProfile?.forbiddenTerms.length) {
        const badTerm = findUnnegatedForbiddenTerm(prompt, opts.styleProfile.forbiddenTerms)
        if (badTerm) {
          errors.push(`${segLabel} 与本剧锁定画风「${opts.styleProfile.name}」串台（禁止混入冲突媒介词「${badTerm}」）`)
        }
      }

      if (whitelistByNorm && whitelistByNorm.size > 0) {
        if (seg.assetNames?.length) {
          const badDeclared = seg.assetNames.filter(n => !whitelistByNorm.has(normalizePackKey(n)))
          if (badDeclared.length) {
            errors.push(`${segLabel} assetNames 引用了项目不存在的资产：${badDeclared.join('、')}`)
          }
        }
        const { matchedNames, unknownTokens } = extractPromptMentions(prompt, whitelistByNorm)
        if (unknownTokens.length) {
          errors.push(`${segLabel} 正文出现了未在项目资产白名单建档的 @提及：${unknownTokens.slice(0, 4).join('、')}`)
        }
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

export function assertPackPassesAllGatesBeforePush(pack: DramaPack): void {
  const hasAssets = pack.assets.length > 0
  const hasEpisodes = pack.episodes.length > 0
  const hasSegments = pack.episodes.some(ep => ep.segments.length > 0)

  let styleProfile: StoryboardStyleProfile | null = null
  const rawStyle = pack.project?.stylePreset
  if (typeof rawStyle === 'string' && rawStyle.trim()) {
    try {
      styleProfile = deriveStoryboardStyleProfile(resolveStylePresetByQuery(rawStyle))
    } catch {
      styleProfile = deriveStoryboardStyleProfile({ name: rawStyle, prefix: '' })
    }
  } else if (rawStyle && typeof rawStyle === 'object') {
    styleProfile = deriveStoryboardStyleProfile(rawStyle)
  }

  if (hasAssets) {
    validateStage2AssetsGate(pack.assets, { styleProfile })
  }
  if (hasEpisodes && !hasSegments) {
    validateStage1EpisodesGate(pack.episodes)
  }
  if (hasSegments) {
    const sceneAssetNames = pack.assets.filter(a => a.kind === 'scene').map(a => a.name)
    validateStage3StoryboardsGate(pack.episodes, { styleProfile, sceneAssetNames })
  }
}
