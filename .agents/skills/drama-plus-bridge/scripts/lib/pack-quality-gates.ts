import fs from 'node:fs'
import path from 'node:path'
import {
  extractSegmentSceneSpan,
  normGateSceneKey,
  parseStoryboardShotSlices,
  TAIL_PANORAMIC_CUE_RE,
  validateSameSceneTailRuleBetweenSegments,
  type SegmentSceneSpanInfo,
} from './pack-tail-continuity-gate.js'
import { validateSegmentSpatialBlocking } from './pack-spatial-blocking-gate.js'
import { resolveFolderQaGatesConfig, type FolderQaGatesConfig } from './qa-gates-config.js'

export {
  extractSegmentSceneSpan,
  parseStoryboardShotSlices,
  resolveFolderQaGatesConfig,
  TAIL_PANORAMIC_CUE_RE,
  validateSameSceneTailRuleBetweenSegments,
  validateSegmentSpatialBlocking,
  type FolderQaGatesConfig,
  type SegmentSceneSpanInfo,
}

export interface GateEpisodeLike {
  number: number
  title: string
  script: string
  segments: Array<{
    title: string
    duration: number
    prompt: string
    summary?: string
    assetNames?: string[]
  }>
}

export interface GateAssetLike {
  name: string
  kind: string
  isCrowd?: boolean
  imagePrompt?: string
  imageFile?: string
}

const LAZY_SUMMARY_RE = /(?:两人(?:寒暄|交谈|商量|聊)了几句|一番(?:交谈|寒暄|解释|打斗|厮杀)后|简单交代了|过程从略|过程略|此处从略|下略|不再赘述|省略\d+字)/u

function stripCjkPunct(raw: string): string {
  return raw.replace(/[^\u4e00-\u9fa5A-Za-z0-9]/gu, '')
}

function extractDialogueQuotesFromNovel(novelText: string): string[] {
  const quotes: string[] = []
  for (const m of novelText.matchAll(/[“「]([^”」\r\n]{6,120})[”」]/gu)) {
    const clean = stripCjkPunct(m[1]!)
    if (clean.length >= 6) quotes.push(clean)
  }
  return [...new Set(quotes)]
}

export function extractScriptDeltaLines(scriptText: string): Array<{ raw: string; core: string }> {
  const results: Array<{ raw: string; core: string }> = []
  for (const line of scriptText.split(/\r?\n/u)) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('△')) continue
    const colonIdx = trimmed.search(/[：:]/u)
    if (colonIdx === -1) continue
    const spoken = trimmed.slice(colonIdx + 1).trim().replace(/^[“"「]|[”"」]$/gu, '')
    const core = stripCjkPunct(spoken)
    if (core.length >= 5) results.push({ raw: trimmed, core })
  }
  return results
}

function containsCorePhrase(haystackClean: string, core: string): boolean {
  if (haystackClean.includes(core)) return true
  if (core.length >= 8) {
    const head = core.slice(0, 6)
    const tail = core.slice(-6)
    return haystackClean.includes(head) || haystackClean.includes(tail)
  }
  return false
}

export function validateStage1AntiLaziness(
  episodes: readonly GateEpisodeLike[],
  opts?: { workDir?: string; gates?: FolderQaGatesConfig },
): { errors: string[]; stats: { checkedNovelSlices: number; minRetentionPct: number } } {
  const gates = opts?.gates ?? resolveFolderQaGatesConfig({ workDir: opts?.workDir })
  if (!gates.antiLaziness) return { errors: [], stats: { checkedNovelSlices: 0, minRetentionPct: 100 } }
  const errors: string[] = []
  let checkedNovelSlices = 0
  let minRetentionPct = 100

  for (const ep of episodes) {
    const label = `第 ${ep.number} 集（${ep.title}）`
    const text = (ep.script || '').trim()
    const lazyHit = LAZY_SUMMARY_RE.exec(text)
    if (lazyHit) {
      errors.push(`${label} 出现偷懒概括套话「${lazyHit[0]}」，必须展开为具体可视动作与对白`)
    }

    const sceneSplits = text.split(/^\*{0,2}场次\*{0,2}[：:]/gmu).slice(1)
    if (sceneSplits.length > 0) {
      sceneSplits.forEach((block, idx) => {
        const lines = block.split(/\r?\n/u).map(l => l.trim()).filter(Boolean)
        const bodyLines = lines.filter(l =>
          !/^(?:\*{0,2}(?:标题|场景|天气\/环境|人物|道具|生物|群众|音色|【台词字数】)\*{0,2}[：:]|【下一[段集]分镜承接】|={4,})/u.test(l),
        )
        const bodyChars = bodyLines.join('').length
        if (bodyChars < 55) {
          errors.push(`${label} 第 ${idx + 1} 场正文描写过短（仅 ${bodyChars} 字），禁止空壳场次或一句话带过`)
        }
      })
    }

    if (opts?.workDir) {
      const candidates = [
        path.join(opts.workDir, 'episodes_src', `ep${String(ep.number).padStart(4, '0')}.txt`),
        path.join(opts.workDir, 'episodes_src', `ep${String(ep.number).padStart(3, '0')}.txt`),
      ]
      const srcFile = candidates.find(fp => fs.existsSync(fp))
      if (srcFile) {
        const rawSrc = fs.readFileSync(srcFile, 'utf8')
        const cleanSrc = rawSrc.replace(/^L\d+:\s?/gmu, '').trim()
        if (cleanSrc.length >= 300) {
          checkedNovelSlices++
          const ratio = text.length / cleanSrc.length
          if (ratio < 0.50) {
            errors.push(
              `${label} 疑似大幅删减压缩原著：原著切片 ${cleanSrc.length} 字，剧本仅 ${text.length} 字（保真比 ${(ratio * 100).toFixed(0)}% < 50% 下限）`,
            )
          }
          const quotes = extractDialogueQuotesFromNovel(cleanSrc)
          if (quotes.length >= 3) {
            const cleanScript = stripCjkPunct(text)
            const missed = quotes.filter(q => !containsCorePhrase(cleanScript, q))
            const keptPct = Math.round(((quotes.length - missed.length) / quotes.length) * 100)
            if (keptPct < minRetentionPct) minRetentionPct = keptPct
            if (keptPct < 65) {
              errors.push(
                `${label} 原著对白丢失过多：原著 ${quotes.length} 句对白仅保留 ${quotes.length - missed.length} 句（${keptPct}% < 65%），漏掉原句示例：「${missed[0]!.slice(0, 22)}…」`,
              )
            }
          }
        }
      }
    }
  }

  return { errors, stats: { checkedNovelSlices, minRetentionPct } }
}

export function extractDeclaredScriptAssetNames(scriptText: string): Array<{ kind: string; name: string }> {
  const found = new Map<string, { kind: string; name: string }>()
  const headerMap: Array<{ re: RegExp; kind: string }> = [
    { re: /^\*{0,2}人物\*{0,2}[：:]\s*(.+)$/gmu, kind: 'character' },
    { re: /^\*{0,2}场景\*{0,2}[：:]\s*(.+)$/gmu, kind: 'scene' },
    { re: /^\*{0,2}道具\*{0,2}[：:]\s*(.+)$/gmu, kind: 'prop' },
    { re: /^\*{0,2}生物\*{0,2}[：:]\s*(.+)$/gmu, kind: 'creature' },
    { re: /^\*{0,2}群众\*{0,2}[：:]\s*(.+)$/gmu, kind: 'character' },
  ]
  for (const { re, kind } of headerMap) {
    for (const m of scriptText.matchAll(re)) {
      const tokens = m[1]!
        .split(/[、，,；;→/]|->/u)
        .map(s => s.replace(/^@+/u, '').replace(/[（(][^）)]*[）)]/gu, '').replace(/\*\*/gu, '').trim())
        .filter(s => s && s !== '无' && s !== '暂无' && s !== '空' && !/^同上/u.test(s))
      for (const name of tokens) {
        const key = `${kind}:${normGateSceneKey(name)}`
        if (!found.has(key)) found.set(key, { kind, name })
      }
    }
  }
  return [...found.values()]
}

export function validateStage2AntiLaziness(
  assets: readonly GateAssetLike[],
  opts?: { scriptText?: string; gates?: FolderQaGatesConfig },
): { errors: string[]; declaredCount: number } {
  const gates = opts?.gates ?? resolveFolderQaGatesConfig()
  if (!gates.antiLaziness) return { errors: [], declaredCount: 0 }
  const errors: string[] = []

  for (const asset of assets) {
    if (asset.kind === 'audio' || asset.imageFile) continue
    const name = asset.name.trim()
    const prompt = (asset.imagePrompt || '').trim()
    const minLen = asset.kind === 'character'
      ? 60
      : asset.kind === 'scene'
        ? 55
        : 32
    if (prompt.length < minLen) {
      errors.push(
        `资产「${name}」（${asset.kind}）生图提示词过于简略（仅 ${prompt.length} 字 < ${minLen} 字下限），严禁偷懒只写标签，须补齐外观材质/空间陈设/光影细节`,
      )
      continue
    }
    const lazyHit = LAZY_SUMMARY_RE.exec(prompt)
    if (lazyHit) {
      errors.push(`资产「${name}」含偷懒省略词「${lazyHit[0]}」`)
    }
  }

  let declaredCount = 0
  if (opts?.scriptText?.trim()) {
    const declared = extractDeclaredScriptAssetNames(opts.scriptText)
    declaredCount = declared.length
    if (declared.length > 0) {
      const existingNorm = new Set(assets.map(a => normGateSceneKey(a.name)))
      const missing = declared.filter(d => !existingNorm.has(normGateSceneKey(d.name)))
      if (missing.length > 0) {
        const sample = missing.slice(0, 8).map(m => `${m.name}(${m.kind})`).join('、')
        errors.push(
          `剧本场头声明的出场资产有 ${missing.length} 项被漏提：${sample}${missing.length > 8 ? ' 等' : ''}（严禁偷懒删减出场资产）`,
        )
      }
    }
  }

  return { errors, declaredCount }
}

export function validateStage3AntiLazinessAndTailContinuity(
  episodes: readonly GateEpisodeLike[],
  opts?: {
    sceneAssetNames?: readonly string[]
    scriptByEpisode?: ReadonlyMap<number, string>
    enforceTailGate?: boolean
    gates?: FolderQaGatesConfig
  },
): { errors: string[]; totalShots: number; checkedDialogueLines: number } {
  const gates = opts?.gates ?? resolveFolderQaGatesConfig()
  const errors: string[] = []
  const knownScenesNorm = new Set((opts?.sceneAssetNames ?? []).map(normGateSceneKey))

  for (const ep of episodes) {
    for (const seg of ep.segments) {
      const line = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:场景|背景)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(seg.prompt || '')?.[1]
      if (line) {
        for (const m of line.matchAll(/@([^\s@，,。！？、；;：:（）()【】[\]「」]+)/gu)) {
          knownScenesNorm.add(normGateSceneKey(m[1]!))
        }
      }
    }
  }

  let totalShots = 0
  let checkedDialogueLines = 0
  const sortedEps = [...episodes].sort((a, b) => a.number - b.number)

  sortedEps.forEach((ep, epIdx) => {
    const epLabel = `第 ${ep.number} 集`
    const nextEp = epIdx + 1 < sortedEps.length && sortedEps[epIdx + 1]!.number === ep.number + 1
      ? sortedEps[epIdx + 1]
      : undefined
    const nextEpFirstPrompt = nextEp?.segments?.[0]?.prompt

    ep.segments.forEach((seg, idx) => {
      const segLabel = `${epLabel}第 ${idx + 1} 段（${seg.title}）`
      const prompt = (seg.prompt || '').trim()
      const dur = Number(seg.duration) || 15

      const minPromptChars = Math.max(120, Math.round(dur * 14))
      if (gates.antiLaziness && prompt.length < minPromptChars) {
        errors.push(
          `${segLabel} 时长 ${dur}s 但分镜正文仅 ${prompt.length} 字（低于防偷懒下限 ${minPromptChars} 字），必须写清景别运镜、人物具体动作微表情与光影音效`,
        )
      }
      const lazyHit = gates.antiLaziness ? LAZY_SUMMARY_RE.exec(prompt) : null
      if (lazyHit) {
        errors.push(`${segLabel} 含偷懒省略词「${lazyHit[0]}」`)
      }

      const shots = parseStoryboardShotSlices(prompt)
      totalShots += shots.length
      if (gates.antiLaziness && dur >= 8 && shots.length > 0) {
        const minShots = Math.max(2, Math.floor(dur / 6.5))
        if (shots.length < minShots) {
          errors.push(
            `${segLabel} 时长 ${dur}s 仅拆了 ${shots.length} 个镜头（防偷懒要求至少 ${minShots} 镜，平均单镜不超过 6.5s），禁止用超长水镜头敷衍`,
          )
        }
      }

      if (opts?.enforceTailGate !== false) {
        if (gates.spatialBlockingAnchor || gates.forbidVagueBlocking) {
          errors.push(...validateSegmentSpatialBlocking({
            segLabel,
            prompt,
            shots,
            checkSpatialAnchor: gates.spatialBlockingAnchor,
            checkVagueCliche: gates.forbidVagueBlocking,
          }))
        }
        if (gates.tailOneSecondContinuity) {
          const nextSeg = idx + 1 < ep.segments.length ? ep.segments[idx + 1] : undefined
          const tailErrors = validateSameSceneTailRuleBetweenSegments({
            curLabel: segLabel,
            curDuration: dur,
            curPrompt: prompt,
            nextLabel: nextSeg ? `${epLabel}第 ${idx + 2} 段` : (nextEp ? `第 ${nextEp.number} 集第 1 段` : undefined),
            nextPrompt: nextSeg ? nextSeg.prompt : nextEpFirstPrompt,
            knownScenesNorm,
          })
          errors.push(...tailErrors)
        }
      }
    })

    const epScript = (ep.script || '').trim() || opts?.scriptByEpisode?.get(ep.number) || ''
    if (gates.antiLaziness && epScript) {
      const deltaLines = extractScriptDeltaLines(epScript)
      if (deltaLines.length > 0) {
        checkedDialogueLines += deltaLines.length
        const allSegClean = stripCjkPunct(ep.segments.map(s => s.prompt || '').join('\n'))
        const missed = deltaLines.filter(d => !containsCorePhrase(allSegClean, d.core))
        const keptRatio = (deltaLines.length - missed.length) / deltaLines.length
        const requiredRatio = deltaLines.length <= 5 ? 1.0 : 0.85
        if (keptRatio + 1e-9 < requiredRatio) {
          errors.push(
            `${epLabel} 分镜偷删了剧本台词/OS：剧本共 ${deltaLines.length} 句 △ 台词/OS，分镜漏掉了 ${missed.length} 句（如：${missed.slice(0, 2).map(m => m.raw.slice(0, 32)).join('；')}）`,
          )
        }
      }
    }
  })

  return { errors, totalShots, checkedDialogueLines }
}
