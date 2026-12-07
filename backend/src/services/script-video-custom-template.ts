import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { runScriptVideoWholeModel } from './script-video-whole-model.js'
import { classifyScriptVideoModelError, isRetryableScriptVideoModelError } from './script-video-model-error.js'
import { scriptVideoCharacterBase, scriptVideoCharacterName } from './script-video-asset-identity.js'
import { scriptVideoSpokenText } from './script-video-spoken-text.js'
import { loadScriptVideoCombatGuidance } from './script-video-skill.js'
import {
  buildCustomBatchInstructions,
  customRollingBatchOutput,
  nextCustomBatchSizeAfterFailure,
  parseCustomBatchOutput,
  resolveCustomTemplateBatchSize,
} from './script-video-custom-template-batch.js'
import {
  getScriptVideoContentWarnings,
  resolveScriptVideoMentions,
  ScriptVideoAIError,
  sourceDialogue,
  type ScriptVideoCard,
  type ScriptVideoInput,
  type ScriptVideoIssue,
  type ScriptVideoProduction,
  type ScriptVideoShot,
} from './script-video-types.js'
import type {
  ScriptVideoModelRequest,
  ScriptVideoModelRunner,
  ScriptVideoStoryboardCheckpoint,
  ScriptVideoStoryboardOptions,
  ScriptVideoStoryboardProgress,
} from './script-video-ai.js'

export const MAX_CUSTOM_ROLLING_SEGMENTS = 30
const DEFAULT_STREAM_RETRY_DELAYS_MS = [2_000, 5_000, 10_000] as const

const nonEmptyText = z.string().trim().min(1)
const dialogueBoundarySchema = z.object({
  line: z.number().int().nonnegative(),
  endCue: z.string().trim().min(1).optional(),
})

export const customRollingSegmentOutput = z.object({
  title: nonEmptyText,
  duration: z.number().positive().max(30),
  prompt: nonEmptyText,
  summary: nonEmptyText,
  assetIds: z.array(z.string().trim().min(1)).optional(),
  combat: z.boolean().optional(),
  dialogueThrough: dialogueBoundarySchema.optional(),
  coveredUpTo: z.string().trim().max(300).optional(),
  episodeCompleted: z.boolean(),
})

export const customRevisionOutput = z.object({
  title: nonEmptyText.optional(),
  duration: z.number().positive().max(30),
  prompt: nonEmptyText,
  summary: nonEmptyText,
  assetIds: z.array(z.string().trim().min(1)).optional(),
  combat: z.boolean().optional(),
  changeSummary: nonEmptyText.optional(),
})

type CustomRollingSegment = z.infer<typeof customRollingSegmentOutput>

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000
}

function normalizeSecondsInput(value: unknown): unknown {
  if (typeof value === 'number') return roundSeconds(value)
  if (typeof value !== 'string') return value
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*$/iu.exec(value)
  return match ? roundSeconds(Number(match[1])) : value
}

function normalizeCustomDraft(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const data = value as Record<string, unknown>
  const out: Record<string, unknown> = { ...data }
  if ('duration' in data) out.duration = normalizeSecondsInput(data.duration)
  if (typeof data.episodeCompleted === 'string') {
    const lower = data.episodeCompleted.trim().toLowerCase()
    if (lower === 'true') out.episodeCompleted = true
    else if (lower === 'false') out.episodeCompleted = false
  }
  if (typeof data.combat === 'string') {
    const lower = data.combat.trim().toLowerCase()
    if (lower === 'true') out.combat = true
    else if (lower === 'false') out.combat = false
  }
  return out
}

function parseCustomSchema<T>(schema: z.ZodType<T>, raw: unknown): T {
  if (raw == null) {
    throw new ScriptVideoAIError('OUTPUT_FORMAT', '模型没有返回可读取的结构化分镜结果。')
  }
  const parsed = schema.safeParse(normalizeCustomDraft(raw))
  if (!parsed.success) {
    const issues = parsed.error.issues.map(issue => ({
      code: 'OUTPUT_FORMAT',
      message: `${issue.path.join('.') || 'root'} ${issue.message}`,
    }))
    throw new ScriptVideoAIError('OUTPUT_FORMAT', '模型输出的分镜结构不完整。', issues)
  }
  return parsed.data
}

function waitWithAbort(ms: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  if (ms <= 0) return Promise.resolve()
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

const EPISODE_PREFIX_SOURCE = '(?:第[ \\t]*[\\d零一二三四五六七八九十百千]+[ \\t]*[集章回话幕][ \\t]*[·•・\\-—–_／/、\\s]*)?'
const SEGMENT_TOKEN_SOURCE = '(?:(?:分镜|镜头|片段|分段|场段|视频编号|视频)[ \\t]*[\\d零一二三四五六七八九十百千]+|第[ \\t]*[\\d零一二三四五六七八九十百千]+[ \\t]*(?:段|场|镜|幕|片段|分镜)|段[ \\t]*[\\d零一二三四五六七八九十百千]+|分镜|片段)'
const GENERIC_HEADING_PREFIX_RE = new RegExp(`^(${EPISODE_PREFIX_SOURCE}${SEGMENT_TOKEN_SOURCE})`, 'u')
const GENERIC_ONLY_TITLE_RE = new RegExp(
  `^(?:${EPISODE_PREFIX_SOURCE}${SEGMENT_TOKEN_SOURCE})(?:[ \\t]*[（(][^）)]*(?:总时长|时长|尾段|首段|\\d+(?:\\.\\d+)?\\s*(?:秒|s))[^）)]*[）)])*$`,
  'iu',
)
const GENERIC_PREFIX_WITH_BODY_RE = new RegExp(
  `^(?:${EPISODE_PREFIX_SOURCE}${SEGMENT_TOKEN_SOURCE})[ \\t]*[：:｜|—–\\-·•・]+[ \\t]*(.+)$`,
  'u',
)
const GENERIC_PREFIX_WITH_PARENS_RE = new RegExp(
  `^(?:${EPISODE_PREFIX_SOURCE}${SEGMENT_TOKEN_SOURCE})[ \\t]*[（(]([^）)]+)[）)][ \\t]*$`,
  'u',
)
const NUMBER_ONLY_TITLE_RE = /^\d{1,3}$/u
const DURATION_META_PARENS_RE = /[ \t]*[（(][^）)]*(?:总时长|时长|尾段|首段|\d+(?:\.\d+)?\s*(?:秒|s))[^）)]*[）)]/giu
const ABSTRACT_PACING_RE = /^(?:由|从)?(?:静转急|急转静|缓转急|急转缓|慢转快|快转慢|松转紧|紧转松|稳转急|急转稳|柔转刚|刚转柔|轻转重|重转轻|快节奏|慢节奏|中速|利落收束|紧凑推进|平稳推进|平稳收尾|舒缓过渡|先抑后扬|先扬后抑|张弛有度|一气呵成|明快收束|克制收束|凝重铺垫|节奏紧凑|节奏舒缓|节奏明快|节奏沉稳|稳步推进|渐强|渐弱)$/u
const PLACEHOLDER_SUMMARY_RE = /^(?:[\w-]+|第[零一二三四五六七八九十\d]+段(?:完成|结束|已完)?|原摘要|摘要|简介|暂无|无|略)$/u
const STATE_RECAP_SENTENCE_RE = /(?:段尾|尾镜|当前场景|全员|仍只|依旧只|共[零一二三四五六七八九十\d]+人).*(?:在场|姿态稳固|位置不变|站位不变)|^[^，,]{0,16}(?:段尾|仍)?(?:共有?|只有)[零一二三四五六七八九十\d]+人在场$/u

function stripHeadingDecorations(text: string): string {
  return text
    .replace(/\r?\n+/g, ' ')
    .trim()
    .replace(/^#{1,6}\s+/u, '')
    .replace(/^\*{1,2}([^*]+)\*{1,2}$/u, '$1')
    .replace(/^【([^】]+)】$/u, '$1')
    .trim()
}

function cleanMentionsForTitle(text: string): string {
  return text
    .replace(/@([^\s，,。！？!?；;：:、（）()「」『』“”"']+)/gu, (_match, name: string) => name
      .replace(/_(?:[^_\s]{0,12}(?:造型|形态|本体|形象|版本|常服|战损|Q版|皮肤|立绘|声音)|(?:黑裙|白袍|青衣|红衣|白衣|黑衣|幼年|老年|少年|成年))$/u, '')
      .replace(/-(?:日|夜|昼|晚|晨|昏|黄昏|清晨|傍晚|午夜|阴|雨|雪|\d+)$/u, ''))
    .replace(/\s+/g, ' ')
    .replace(/(?<=[\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/gu, '')
    .replace(/(?<=[\u4e00-\u9fff])\s+(?=[，,。！？!?；;：:、])/gu, '')
    .replace(/(?<=[，,。！？!?；;：:、])\s+(?=[\u4e00-\u9fff])/gu, '')
    .trim()
}

function stripOuterTitlePunctuation(text: string): string {
  return text
    .replace(/^[，,、；;：:。.!！？?·•・\-—–|~～\s]+/u, '')
    .replace(/[，,、；;：:。.!！？?·•・\-—–|~～\s]+$/u, '')
    .trim()
}

function trimTitleToLength(text: string, maxLength = 18): string {
  const cleaned = stripOuterTitlePunctuation(text)
  if (!cleaned) return ''
  if (cleaned.length <= maxLength) return cleaned

  const clauses = cleaned.split(/[，,；;。！？!?]+/u).map(stripOuterTitlePunctuation).filter(Boolean)
  if (clauses.length > 1) {
    let combined = ''
    for (const clause of clauses) {
      const candidate = combined ? `${combined}，${clause}` : clause
      if (candidate.length <= maxLength) combined = candidate
      else break
    }
    if (combined.length >= 4) return combined
  }

  const head = clauses[0] || cleaned
  if (head.length <= maxLength) return head

  const subBreaks = [
    ...head.matchAll(/[、：:]/gu),
    ...head.matchAll(/(?:并|然后|随后|接着|同时|但|却)/gu),
  ]
    .map(match => match.index ?? -1)
    .filter(index => index >= 6 && index <= maxLength)
    .sort((a, b) => b - a)
  if (subBreaks.length > 0) {
    const cut = stripOuterTitlePunctuation(head.slice(0, subBreaks[0]))
    if (cut.length >= 4) return cut
  }

  return stripOuterTitlePunctuation(head.slice(0, maxLength))
    .replace(/[的地得与和及并将把向对在到转为着了]+$/u, '')
    .trim()
}

function extractDescriptorFromParens(content: string): string {
  const stripped = content
    .replace(/(?:总时长|时长)[：:]?\s*\d+(?:\.\d+)?\s*(?:秒|s)\s*[，,、；;：:\s]*/giu, '')
    .replace(/^(?:本段)?(?:节奏(?:变化)?|主线|剧情|内容|看点)[：:]?\s*/u, '')
    .replace(/^(?:由|从|为|偏|呈)(?=[\u4e00-\u9fff])/u, '')
    .trim()
  const cleaned = stripOuterTitlePunctuation(cleanMentionsForTitle(stripped))
  if (cleaned.length < 4 || ABSTRACT_PACING_RE.test(cleaned) || isGenericStoryboardTitle(cleaned)) {
    return ''
  }
  return trimTitleToLength(cleaned, 18)
}

function extractTitleFromHeadingLine(line: string): string {
  const cleanedLine = stripHeadingDecorations(line)
  if (!cleanedLine || !GENERIC_HEADING_PREFIX_RE.test(cleanedLine)) return ''

  const withBody = GENERIC_PREFIX_WITH_BODY_RE.exec(cleanedLine)
  if (withBody?.[1]) {
    const withoutLeadingDuration = withBody[1]
      .replace(DURATION_META_PARENS_RE, '')
      .replace(/^[ \t]*(?:总时长[：:]?[ \t]*)?\d+(?:\.\d+)?[ \t]*(?:秒|s)[ \t]*[｜|—–\-·•・：:]+[ \t]*/iu, '')
    const body = stripOuterTitlePunctuation(cleanMentionsForTitle(withoutLeadingDuration))
    if (body.length >= 2 && !isGenericStoryboardTitle(body) && !ABSTRACT_PACING_RE.test(body)) {
      return trimTitleToLength(body, 18)
    }
  }

  const withParens = GENERIC_PREFIX_WITH_PARENS_RE.exec(cleanedLine)
  if (withParens?.[1]) {
    const fromParens = extractDescriptorFromParens(withParens[1])
    if (fromParens) return fromParens
  }
  return ''
}

function extractTitleFromSummary(summary?: string): string {
  if (typeof summary !== 'string' || !summary.trim()) return ''
  const cleaned = cleanMentionsForTitle(summary)
  const sentences = cleaned
    .split(/[。！？!?\r\n]+/u)
    .map(stripOuterTitlePunctuation)
    .filter(Boolean)
  for (const sentence of sentences) {
    if (sentence.length < 4 || PLACEHOLDER_SUMMARY_RE.test(sentence) || STATE_RECAP_SENTENCE_RE.test(sentence)) {
      continue
    }
    let candidate = sentence
    const withoutLead = candidate
      .replace(/^本段(?:主要|核心)?(?:讲述|描写|呈现|展示|交代|围绕)?/u, '')
      .replace(/^(?:夜间|次日清晨|清晨|夜晚|此时|随后|接着)?\s*在[^，,]{1,16}(?:中|里|内)?[，,]?\s*/u, '')
      .trim()
    if (withoutLead.length >= 6) candidate = withoutLead
    const trimmed = trimTitleToLength(candidate, 18)
    if (trimmed.length >= 3 && !isGenericStoryboardTitle(trimmed) && !PLACEHOLDER_SUMMARY_RE.test(trimmed)) {
      return trimmed
    }
  }
  return ''
}

function extractTitleFromPromptAction(prompt?: string): string {
  if (typeof prompt !== 'string' || !prompt.trim()) return ''
  const match = /^[ \t]*(?:[-*+][ \t]+)?(?:\*{1,2})?(?:动作|画面与动作|【极速动势[^】]*】)(?:\*{1,2})?[：:][ \t]*(.+)$/mu.exec(prompt)
  if (!match?.[1]) return ''
  const candidate = trimTitleToLength(cleanMentionsForTitle(match[1]), 18)
  if (candidate.length < 3 || isGenericStoryboardTitle(candidate)) return ''
  return candidate
}

/** Detect generic numbered placeholder titles like "第1集·分镜3", "分镜1", or "第2段". */
export function isGenericStoryboardTitle(title: string): boolean {
  const cleaned = stripHeadingDecorations(title)
  if (!cleaned) return true
  return NUMBER_ONLY_TITLE_RE.test(cleaned) || GENERIC_ONLY_TITLE_RE.test(cleaned)
}

/** Resolve a human-readable plot title when the model returns a generic numbered
 * placeholder (e.g. "第1集·分镜3"), while preserving real titles intact. */
export function resolveCustomSegmentTitle(
  rawTitle: string,
  prompt?: string,
  summary?: string,
): string {
  const trimmed = rawTitle.replace(/\r?\n+/g, ' ').trim()
  if (!trimmed) return rawTitle

  const strippedHeading = stripHeadingDecorations(trimmed)
  const prefixedBody = GENERIC_PREFIX_WITH_BODY_RE.exec(strippedHeading)
  if (prefixedBody?.[1]) {
    const withoutLeadingDuration = prefixedBody[1]
      .replace(DURATION_META_PARENS_RE, '')
      .replace(/^[ \t]*(?:总时长[：:]?[ \t]*)?\d+(?:\.\d+)?[ \t]*(?:秒|s)[ \t]*[｜|—–\-·•・：:]+[ \t]*/iu, '')
    const body = stripOuterTitlePunctuation(cleanMentionsForTitle(withoutLeadingDuration))
    if (body.length >= 2 && !isGenericStoryboardTitle(body) && !ABSTRACT_PACING_RE.test(body)) {
      return trimTitleToLength(body, 24)
    }
  }

  const prefixedParens = GENERIC_PREFIX_WITH_PARENS_RE.exec(strippedHeading)
  if (prefixedParens?.[1]) {
    const fromOwnParens = extractDescriptorFromParens(prefixedParens[1])
    if (fromOwnParens) return fromOwnParens
  }

  if (!isGenericStoryboardTitle(trimmed)) return trimmed

  const firstPromptLine = typeof prompt === 'string'
    ? prompt.split(/\r?\n/u).map(line => line.trim()).find(Boolean) ?? ''
    : ''
  return (
    extractTitleFromHeadingLine(firstPromptLine)
    || extractTitleFromSummary(summary)
    || extractTitleFromPromptAction(prompt)
    || trimmed
  )
}

const TIMELINE_LINE_RE = /^[ \t]*(?:(?:#{1,6}[ \t]+)?(?:[【\[]镜头[ \t]*\d+[】\]]|镜头[ \t]*\d+)?[ \t]*[（(【\[]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[-–—~至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[）)】\]]|(?:#{1,6}[ \t]+)?(?:[【\[]镜头[ \t]*\d+[】\]]|镜头[ \t]*\d+)[ \t]+(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[-–—~至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)|(\d+(?:\.\d+)?)\s*(?:秒|s)\s*[-–—~至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s))[ \t]*(?:[^\r\n]*)$/gimu
const TRAILING_SEGMENT_FOOTER_RE = /\r?\n[ \t]*(?:\*{0,2}时间合计\*{0,2}[：:]|→承下[：:]|---+)[ \t]*[\s\S]*$/u

function parseShotBlock(block: string): Pick<ScriptVideoShot, 'camera' | 'action' | 'dialogue'> {
  const lines = block.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const cameraLines: string[] = []
  const actionLines: string[] = []
  const dialogueLines: string[] = []
  let bucket: 'camera' | 'action' | 'dialogue' | null = null

  for (const line of lines) {
    const cleanLine = line.replace(/^(?:[-*+][ \t]+)?(?:\*{1,2})?/u, '')
    if (/^(?:运镜|【复合运镜】|复合运镜|景别[／/]机位[／/]运动)(?:\*{1,2})?[：:]/u.test(cleanLine)) {
      bucket = 'camera'
      cameraLines.push(cleanLine.replace(/^(?:运镜|【复合运镜】|复合运镜|景别[／/]机位[／/]运动)(?:\*{1,2})?[：:][ \t]*/u, ''))
    } else if (/^(?:动作|画面与动作|情绪提示|【极速动势[^】]*】|【锚定特效[^】]*】|【受击反馈[^】]*】|【环境反馈】)(?:\*{1,2})?[：:]/u.test(cleanLine)) {
      bucket = 'action'
      actionLines.push(cleanLine.replace(/^(?:动作|画面与动作)(?:\*{1,2})?[：:][ \t]*/u, ''))
    } else if (/^(?:台词|对白(?:[／/]音效)?|声效|音效|信息音频|【配音指令】|【台词】|【信息音频】|【音效】|【声效】)(?:\*{1,2})?(?:[：:]|\s)/u.test(cleanLine)) {
      bucket = 'dialogue'
      dialogueLines.push(line)
    } else if (bucket === 'camera') {
      cameraLines.push(line)
    } else if (bucket === 'dialogue') {
      dialogueLines.push(line)
    } else {
      bucket = 'action'
      actionLines.push(line)
    }
  }

  return {
    camera: cameraLines.join('\n').trim() || '—',
    action: actionLines.join('\n').trim() || block.trim() || '—',
    dialogue: dialogueLines.join('\n').trim(),
  }
}

/** Extract lightweight shot metadata from a free-formatted custom prompt so the
 * workbench header, shot count, and duration checks stay accurate while keeping
 * `card.prompt` 100% verbatim. */
export function extractCustomTemplateShots(
  prompt: string,
  fallbackDuration: number,
  existingShots?: readonly ScriptVideoShot[],
): { duration: number; shots: ScriptVideoShot[] } {
  const normalizedFallback = roundSeconds(Math.min(30, Math.max(0.1, fallbackDuration)))
  const matches = [...prompt.matchAll(TIMELINE_LINE_RE)]
  const intervals: Array<{ start: number; end: number; headerEnd: number; blockStart: number }> = []
  for (const match of matches) {
    const start = Number(match[1] ?? match[3] ?? match[5])
    const end = Number(match[2] ?? match[4] ?? match[6])
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end > 30 + 1e-6) {
      intervals.length = 0
      break
    }
    const prevEnd = intervals.at(-1)?.end ?? 0
    if (Math.abs(start - prevEnd) > 0.05) {
      intervals.length = 0
      break
    }
    intervals.push({
      start,
      end,
      headerEnd: (match.index ?? 0) + match[0].length,
      blockStart: match.index ?? 0,
    })
  }

  if (intervals.length > 0) {
    const lastEnd = roundSeconds(intervals.at(-1)!.end)
    if (lastEnd > 0 && lastEnd <= 30) {
      const targetDuration = lastEnd
      const shots: ScriptVideoShot[] = []
      let sum = 0
      for (let i = 0; i < intervals.length; i++) {
        const current = intervals[i]!
        const next = intervals[i + 1]
        const rawSlice = prompt.slice(current.headerEnd, next ? next.blockStart : prompt.length)
        const block = (next ? rawSlice : rawSlice.replace(TRAILING_SEGMENT_FOOTER_RE, '')).trim()
        const isLast = i === intervals.length - 1
        const shotDuration = isLast
          ? roundSeconds(targetDuration - sum)
          : roundSeconds(current.end - current.start)
        if (shotDuration <= 0) {
          shots.length = 0
          break
        }
        sum = roundSeconds(sum + shotDuration)
        const parsed = parseShotBlock(block)
        shots.push({
          id: existingShots?.[i]?.id || randomUUID(),
          duration: shotDuration,
          ...parsed,
        })
      }
      if (shots.length === intervals.length) {
        return { duration: targetDuration, shots }
      }
    }
  }

  return {
    duration: normalizedFallback,
    shots: [{
      id: existingShots?.[0]?.id || randomUUID(),
      duration: normalizedFallback,
      camera: '—',
      action: prompt.trim(),
      dialogue: '',
    }],
  }
}

function collectCustomPromptAssetIds(
  prompt: string,
  modelAssetIds: readonly string[] | undefined,
  assets: ScriptVideoInput['assets'],
  episodeAssetIds?: readonly string[],
): string[] {
  const byId = new Set(assets.map(asset => asset.id))
  const allowed = episodeAssetIds ? new Set(episodeAssetIds) : undefined
  const fromMentions = resolveScriptVideoMentions(prompt, assets).mentions.map(hit => hit.id)
  const fromModel = (modelAssetIds ?? []).filter(id => byId.has(id) && (!allowed || allowed.has(id)))
  return [...new Set([...fromMentions, ...fromModel])]
}

function buildCustomTemplateProduction(
  input: ScriptVideoInput,
  templateName: string,
): ScriptVideoProduction {
  const characters = input.assets
    .filter(asset => asset.kind === 'character')
    .slice(0, 40)
    .map(asset => ({
      name: asset.name,
      appearance: asset.assetIdentity || asset.name,
      voice: asset.voiceAudio?.name ? `已绑定参考音频：${asset.voiceAudio.name}` : '沿用项目声音设定',
    }))
  return {
    coreRhythm: `使用自定义分镜模板「${templateName}」逐段滚动生成，按剧情自然落点定长。`,
    visualSpecs: `遵循自定义模板「${templateName}」输出规范，正文与 @资产名 原样保留。`,
    shotRhythm: '按模板规则自然组织镜头与时长（单段不超过 30 秒）。',
    dialogueRules: '按模板规则保留原文台词与发声标注。',
    interfaceRules: '无额外系统界面改写。',
    costumeRules: '按已导入项目资产原名引用。',
    sceneAndCamera: '按自定义模板的运镜、站位与连续性规则执行。',
    soundAndEditing: '按自定义模板的声效与衔接规则执行。',
    continuityReview: '逐段继承上一段完整正文、在场人数、固定站位、姿态与道具状态。',
    characters,
  }
}

function customTemplateFingerprint(
  mode: string,
  templateId: string,
  content: string,
  combatKey?: string,
): string {
  return createHash('sha256').update(JSON.stringify({
    schema: 'custom-rolling-v1',
    mode,
    templateId,
    content,
    ...(combatKey ? { combatKey } : {}),
  })).digest('hex')
}

function buildRollingInstructions(
  template: { name: string; content: string },
  segmentNumber: number,
  combatInstructions?: string,
): string {
  return [
    `【自定义分镜模板：${template.name}】`,
    template.content,
    '',
    '---',
    '【工作台自动化逐段执行桥接约定（仅定义交付包装，不覆盖上方模板的写作风格、节奏、运镜与正文排版）】',
    `1. 当前正在工作台中自动逐段生成整集分镜，本次直接生成第 ${segmentNumber} 段，无需等待用户回复“继续”或询问确认。`,
    '2. 跳过僵硬的前置大纲：请通读 confirmedScript、已有前段记录 previousSegments 与上一段完整正文 previousSegmentFullPrompt，按上方自定义模板的自然分段、合并、时长上限（0 < T ≤ 30 秒）与动作完成落点，写出当前这 1 个完整片段。',
    '3. 请严格返回一个 JSON 对象：',
    '   - title：本段自动剧情短标题（6–16字，用简明事件或冲突概括本段核心内容，如“一剑破云月下化形”“红尘客栈问闹鬼”；严禁只写“第N集·分镜X”“分镜X”“第X段”“片段X”等纯编号；prompt 正文首行仍按上方自定义模板原样保留）。',
    '   - duration：本段精确总秒数 T（0 < T ≤ 30，支持小数，与 prompt 中的时间区间终点一致）。',
    '   - prompt：完全按照上方自定义模板格式写出的本段完整分镜正文（原样保留模板规定的标题、人物/场景/道具栏、时间区间、运镜/动作/台词/声效/情绪提示、全行 @资产名、标点、换行与固定尾句；不要包含代码围栏、创作分析或等待确认的废话）。',
    '   - summary：1–3 句简明状态摘要，记录本段核心事件与段尾真实状态（地点、在场全部人数与站位、姿态、伤势、道具归属），供下一段严格承接。',
    '   - assetIds：本段实际用到的项目资产 ID 数组（从输入 assets 的 id 中选取）。',
    '   - combat：布尔值。仅当你判断本段确实包含打斗/交手对抗戏且启用了打斗提示词时填 true；文戏、对话、铺垫或无打斗冲突的段落填 false。',
    '   - dialogueThrough：若输入含 sourceSpokenLines，填写本段结束时已演完的最后一句原文台词行号 { line, endCue? }（整集截至本段仍未开口写 { line: 0 }；本段无新增台词时沿用上一段行号；整句说完省略 endCue，句中切段时 endCue 复制该句内唯一短语）。',
    '   - coveredUpTo：从原剧本逐字摘取 10–30 字，标明本段剧情正好演到原文哪一句结束。',
    '   - episodeCompleted：布尔值。只有当本集 confirmedScript 的全部核心剧情和全部原文台词都已由第 1 段至本段完整演完时才填 true；只要后面还有未演的剧本或台词，必须填 false。',
    '4. 资产对齐：当输入 assets 中存在对应资产时，正文中使用 @ 加资产的精确原名（name），不要擅自增删后缀，也不要给不在 assets 清单里的普通环境物件乱加 @。',
    '5. 若输入提供了 additionalInstructions（项目补充指令）或 characterAppearanceNotes（本集造型备注），作为本集用户要求优先遵守。',
    ...(combatInstructions ? ['', '---', combatInstructions] : []),
  ].join('\n')
}

function buildRevisionInstructions(
  template?: { name: string; content: string },
  combatInstructions?: string,
): string {
  return [
    ...(template ? [`【自定义分镜模板：${template.name}】`, template.content, '', '---'] : []),
    '【工作台单段修订桥接约定】',
    '1. 根据用户的调整意见（instruction），修订当前分镜片段（currentCard），同时保持与上一段（previousCard）的人数、站位、动作与道具连续性。',
    '2. 必须严格保留原自定义模板的正文格式、时间区间写法、换行结构、台词格式、声效尾句以及 @资产名 写法，不改写成其他格式。',
    '3. 直接返回 JSON 对象：',
    '   - title：修订后的本段剧情短标题（6–16字，概括本段核心事件；若原标题仅是“第N集·分镜X”“分镜X”等纯编号，请顺带改为有内容的简短剧情标题）。',
    '   - duration：修订后的本段总秒数（0 < duration ≤ 30，与 prompt 时码一致）。',
    '   - prompt：修订后的完整分镜正文（原样排版，不加代码围栏）。',
    '   - summary：更新后的段尾状态摘要。',
    '   - assetIds：修订后本段实际使用的资产 ID 数组。',
    '   - combat：可选布尔值，仅当修订后本段包含打斗/交手对抗戏时填 true，否则填 false。',
    '   - changeSummary：一句话说明本次修改了什么。',
    ...(combatInstructions ? ['', '---', combatInstructions] : []),
  ].join('\n')
}

function buildScopedAssetList(assets: ScriptVideoInput['assets']) {
  return assets.map(asset => {
    const entityName = asset.kind === 'character' ? scriptVideoCharacterName(asset) : asset.name
    const characterBase = asset.kind === 'character' ? scriptVideoCharacterBase(asset) : entityName
    return {
      id: asset.id,
      name: asset.name,
      kind: asset.kind,
      ...(asset.assetIdentity ? { assetIdentity: asset.assetIdentity } : {}),
      ...(asset.aliases?.length ? { aliases: asset.aliases } : {}),
      hasVoiceReference: Boolean(asset.voiceAudio?.url),
      ...(entityName !== asset.name ? { entityName } : {}),
      ...(characterBase !== entityName ? { characterBase } : {}),
    }
  })
}

const DIALOGUE_FIELD_HEADING_RE = /^(?:[-*+][ \t]+)?(?:\*{1,2})?(?:【(?:配音指令|台词|对白(?:[／/]音效)?|信息音频|画外音|旁白|心声|内心[ \t]*OS)】|配音指令|台词|对白(?:[／/]音效)?|信息音频|画外音|旁白|心声|内心[ \t]*OS)(?:\*{1,2})?(?:[：:]|[ \t]+|$)/iu
const NON_DIALOGUE_FIELD_HEADING_RE = /^(?:(?:#{1,6}[ \t]+)?第[零一二三四五六七八九十百\d]+集|(?:#{1,6}[ \t]+)?---|(?:[-*+][ \t]+)?(?:\*{1,2})?(?:运镜|景别(?:[／/]机位(?:[／/]运动)?)?|动作|画面(?:与动作)?|声效|音效|环境音|环境声|拟音|配乐|音乐|BGM|SFX|情绪提示|人物|出场人物|角色(?:设定)?|场景|道具|生物|群众|画面规格|声音设定|参考素材|特效基准|时间合计|承上|←承上|→承下|衔接|【复合运镜】|【极速动势[^】]*】|【锚定特效[^】]*】|【受击反馈[^】]*】|【环境反馈】|【音效】|【声效】|【系统界面[^】]*】)(?:\*{1,2})?[ \t]*[：:])/iu
const FALLBACK_SKIP_HEADING_RE = NON_DIALOGUE_FIELD_HEADING_RE
const SILENT_DIALOGUE_VALUE_RE = /^(?:无|无台词|无对白|无对话|无声|静默|沉默|[-—/]+)[。.]?$/u
const CONTINUATION_ONLY_VALUE_RE = /原声(?:延续|收尾)/u
const DIRECTION_OR_QUOTE_RE = /（[^）]*）|\([^)]*\)|【[^】]*】|\[[^\]]*\]|“([^”\r\n]+)”|「([^」\r\n]+)」|『([^』\r\n]+)』|"([^"\r\n]+)"/gu
const PIPE_BRACKETED_SPEECH_RE = /[｜|][ \t]*【([^】\r\n]+)】/gu
const STAGE_DIRECTION_RE = /（[^）]*）|\([^)]*\)|【[^】]*】|\[[^\]]*\]/gu
const SINGLE_LINE_TIMELINE_RE = /^[ \t]*(?:(?:#{1,6}[ \t]+)?(?:[【\[]镜头[ \t]*\d+[】\]]|镜头[ \t]*\d+)?[ \t]*[（(【\[]\s*\d+(?:\.\d+)?\s*(?:秒|s)?\s*[-–—~至到]\s*\d+(?:\.\d+)?\s*(?:秒|s)?\s*[）)】\]]|(?:#{1,6}[ \t]+)?(?:[【\[]镜头[ \t]*\d+[】\]]|镜头[ \t]*\d+)[ \t]+\d+(?:\.\d+)?\s*(?:秒|s)?\s*[-–—~至到]\s*\d+(?:\.\d+)?\s*(?:秒|s)|\d+(?:\.\d+)?\s*(?:秒|s)\s*[-–—~至到]\s*\d+(?:\.\d+)?\s*(?:秒|s))/iu

function extractSpokenFromDialogueLine(content: string): string {
  const trimmed = content.trim()
  if (!trimmed || SILENT_DIALOGUE_VALUE_RE.test(trimmed)) return ''
  const quoted: string[] = []
  for (const match of trimmed.matchAll(DIRECTION_OR_QUOTE_RE)) {
    const piece = match[1] ?? match[2] ?? match[3] ?? match[4]
    if (piece) quoted.push(piece)
  }
  if (quoted.length > 0) return quoted.join('')

  const bracketedSpeech: string[] = []
  for (const match of trimmed.matchAll(PIPE_BRACKETED_SPEECH_RE)) {
    if (match[1]) bracketedSpeech.push(match[1])
  }
  if (bracketedSpeech.length > 0) return bracketedSpeech.join('')

  const withoutDirections = trimmed.replace(STAGE_DIRECTION_RE, '').trim()
  if (!withoutDirections || SILENT_DIALOGUE_VALUE_RE.test(withoutDirections) || CONTINUATION_ONLY_VALUE_RE.test(withoutDirections)) return ''
  const strippedSpeaker = withoutDirections.replace(/^@?[^：:，。！？!?]{1,40}[：:][ \t]*/u, '').trim()
  if (strippedSpeaker !== withoutDirections) {
    return SILENT_DIALOGUE_VALUE_RE.test(strippedSpeaker) ? '' : strippedSpeaker
  }
  if (/[｜|]/u.test(withoutDirections)) {
    const tail = withoutDirections.split(/[｜|]/u).map(part => part.trim()).filter(Boolean).at(-1) ?? ''
    return SILENT_DIALOGUE_VALUE_RE.test(tail) ? '' : tail
  }
  return withoutDirections
}

/** Extract clean spoken dialogue text from a custom-template prompt, ignoring
 * camera/action/SFX prose and parenthesized stage directions (even when those
 * directions quote emphasis words such as （“悄悄”压低声）). */
export function extractCustomPromptSpokenText(prompt: string): {
  text: string
  hasExplicitDialogueFields: boolean
} {
  const explicitParts: string[] = []
  let hasExplicitDialogueFields = false
  let inDialogueBlock = false

  for (const rawLine of prompt.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line || SINGLE_LINE_TIMELINE_RE.test(line)) {
      inDialogueBlock = false
      continue
    }
    const dialogueHeading = DIALOGUE_FIELD_HEADING_RE.exec(line)
    if (dialogueHeading) {
      hasExplicitDialogueFields = true
      inDialogueBlock = true
      const spoken = extractSpokenFromDialogueLine(line.slice(dialogueHeading[0].length))
      if (spoken) explicitParts.push(spoken)
      continue
    }
    if (NON_DIALOGUE_FIELD_HEADING_RE.test(line)) {
      inDialogueBlock = false
      continue
    }
    if (inDialogueBlock) {
      const spoken = extractSpokenFromDialogueLine(line)
      if (spoken) explicitParts.push(spoken)
    }
  }

  if (hasExplicitDialogueFields) {
    return {
      text: scriptVideoSpokenText(explicitParts.join('')),
      hasExplicitDialogueFields: true,
    }
  }

  const fallbackQuotes: string[] = []
  for (const rawLine of prompt.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line || SINGLE_LINE_TIMELINE_RE.test(line) || FALLBACK_SKIP_HEADING_RE.test(line)) continue
    for (const match of line.matchAll(DIRECTION_OR_QUOTE_RE)) {
      const piece = match[1] ?? match[2] ?? match[3] ?? match[4]
      if (piece) fallbackQuotes.push(piece)
    }
  }
  return {
    text: scriptVideoSpokenText(fallbackQuotes.length > 0 ? fallbackQuotes.join('') : prompt),
    hasExplicitDialogueFields: false,
  }
}

function lcsLength(a: string, b: string): number {
  const m = a.length
  const n = b.length
  if (!m || !n) return 0
  let prev = new Uint16Array(n + 1)
  let curr = new Uint16Array(n + 1)
  for (let i = 1; i <= m; i++) {
    const ca = a.charCodeAt(i - 1)
    for (let j = 1; j <= n; j++) {
      if (ca === b.charCodeAt(j - 1)) {
        curr[j] = prev[j - 1]! + 1
      } else {
        curr[j] = prev[j]! >= curr[j - 1]! ? prev[j]! : curr[j - 1]!
      }
    }
    const tmp = prev
    prev = curr
    curr = tmp
    curr.fill(0)
  }
  return prev[n]!
}

function matchFuzzyWindowInStream(target: string, haystack: string, fromPos: number): number {
  if (target.length < 8 || target.length > 400 || fromPos >= haystack.length) return -1
  const anchorLen = 3
  const step = Math.max(1, Math.floor((target.length - anchorLen) / 6))
  const candidates: Array<{ hitIdx: number; anchorOffset: number }> = []
  for (let offset = 0; offset <= target.length - anchorLen && candidates.length < 12; offset += step) {
    const anchor = target.slice(offset, offset + anchorLen)
    let hit = haystack.indexOf(anchor, fromPos)
    let perAnchor = 0
    while (hit >= 0 && perAnchor < 3 && candidates.length < 12) {
      const estimatedStart = hit - offset
      if (!candidates.some(item => Math.abs((item.hitIdx - item.anchorOffset) - estimatedStart) < Math.max(4, Math.floor(target.length / 2)))) {
        candidates.push({ hitIdx: hit, anchorOffset: offset })
      }
      hit = haystack.indexOf(anchor, hit + 1)
      perAnchor++
    }
  }
  const margin = Math.ceil(target.length * 0.5) + 4
  const windowMaxLen = Math.ceil(target.length * 2.2) + 16
  for (const { hitIdx, anchorOffset } of candidates) {
    const winStart = Math.max(fromPos, hitIdx - anchorOffset - margin)
    const winEnd = Math.min(haystack.length, winStart + windowMaxLen)
    const score = lcsLength(target, haystack.slice(winStart, winEnd))
    if (score / target.length >= 0.8) {
      return Math.min(winEnd, Math.max(hitIdx + anchorLen, hitIdx - anchorOffset + target.length))
    }
  }
  return -1
}

function matchSpokenLineInStream(lineText: string, haystack: string, fromPos = 0): number {
  const full = scriptVideoSpokenText(lineText)
  if (!full) return fromPos
  const exactIdx = haystack.indexOf(full, fromPos)
  if (exactIdx >= 0) return exactIdx + full.length

  const sentenceClauses = lineText
    .split(/[。！？!?；;…\r\n]+/u)
    .map(part => scriptVideoSpokenText(part))
    .filter(Boolean)
  const clauses = sentenceClauses.length >= 2
    ? sentenceClauses
    : full.length >= 10
      ? lineText.split(/[，,、]+/u).map(part => scriptVideoSpokenText(part)).filter(Boolean)
      : sentenceClauses

  if (clauses.length >= 2) {
    const maxSpan = Math.max(full.length * 4 + 120, 300)
    let searchStart = fromPos
    for (let attempt = 0; attempt < 24; attempt++) {
      const firstEnd = clauses[0]!.length >= 8
        ? (haystack.indexOf(clauses[0]!, searchStart) >= 0
          ? haystack.indexOf(clauses[0]!, searchStart) + clauses[0]!.length
          : matchFuzzyWindowInStream(clauses[0]!, haystack, searchStart))
        : (haystack.indexOf(clauses[0]!, searchStart) >= 0
          ? haystack.indexOf(clauses[0]!, searchStart) + clauses[0]!.length
          : -1)
      if (firstEnd < 0) break
      const firstStart = Math.max(searchStart, firstEnd - clauses[0]!.length)
      let pos = firstEnd
      let allMatched = true
      for (let i = 1; i < clauses.length; i++) {
        const clause = clauses[i]!
        const idx = haystack.indexOf(clause, pos)
        const nextEnd = idx >= 0
          ? idx + clause.length
          : (clause.length >= 8 ? matchFuzzyWindowInStream(clause, haystack, pos) : -1)
        if (nextEnd < 0 || nextEnd - firstStart > maxSpan) {
          allMatched = false
          break
        }
        pos = nextEnd
      }
      if (allMatched) return pos
      searchStart = firstStart + 1
    }
  }

  return matchFuzzyWindowInStream(full, haystack, fromPos)
}

function findPriorAnchorPos(
  spokenLines: ReturnType<typeof sourceDialogue>,
  beforeIndex: number,
  combinedSpoken: string,
): number {
  for (let i = beforeIndex - 1; i >= Math.max(0, beforeIndex - 6); i--) {
    const text = scriptVideoSpokenText(spokenLines[i]!.text)
    if (text.length < 4) continue
    const lastIdx = combinedSpoken.lastIndexOf(text)
    if (lastIdx >= 0) return lastIdx + text.length
  }
  return 0
}

function bigramOverlapMetrics(a: string, b: string): { dice: number; containmentBInA: number } {
  if (!a || !b) return { dice: 0, containmentBInA: 0 }
  if (a === b) return { dice: 1, containmentBInA: 1 }
  if (a.length < 2 || b.length < 2) return { dice: 0, containmentBInA: 0 }
  const counts = new Map<string, number>()
  for (let i = 0; i < a.length - 1; i++) {
    const gram = a.slice(i, i + 2)
    counts.set(gram, (counts.get(gram) ?? 0) + 1)
  }
  let overlap = 0
  for (let i = 0; i < b.length - 1; i++) {
    const gram = b.slice(i, i + 2)
    const left = counts.get(gram) ?? 0
    if (left > 0) {
      overlap++
      counts.set(gram, left - 1)
    }
  }
  return {
    dice: (2 * overlap) / (a.length - 1 + b.length - 1),
    containmentBInA: overlap / (b.length - 1),
  }
}

function stripLeadingSegmentHeading(prompt: string): string {
  return prompt.replace(/^[ \t]*第[零一二三四五六七八九十百\d]+集[^\r\n]*\r?\n?/u, '').trim()
}

function isNearDuplicateSegment(
  lastCard: ScriptVideoCard,
  candidate: CustomRollingSegment,
  spokenLines: ReturnType<typeof sourceDialogue>,
): boolean {
  const lastTrimmed = lastCard.prompt.trim()
  const candTrimmed = candidate.prompt.trim()
  if (candTrimmed === lastTrimmed) return true

  const lastSpoken = extractCustomPromptSpokenText(lastTrimmed).text
  const candSpoken = extractCustomPromptSpokenText(candTrimmed).text
  if (lastSpoken.length >= 10 && candSpoken.length >= 10) {
    const { dice, containmentBInA } = bigramOverlapMetrics(lastSpoken, candSpoken)
    if (dice >= 0.85 || containmentBInA >= 0.88) {
      const scriptAllSpoken = spokenLines.map(line => scriptVideoSpokenText(line.text)).join('')
      const firstPos = scriptAllSpoken.indexOf(candSpoken)
      const repeatsInScript = firstPos >= 0 && scriptAllSpoken.indexOf(candSpoken, firstPos + candSpoken.length) >= 0
      if (!repeatsInScript) return true
    }
  }

  if (lastSpoken.length < 10 && candSpoken.length < 10) {
    const lastBody = scriptVideoSpokenText(stripLeadingSegmentHeading(lastTrimmed))
    const candBody = scriptVideoSpokenText(stripLeadingSegmentHeading(candTrimmed))
    if (lastBody.length >= 30 && candBody.length >= 30 && bigramOverlapMetrics(lastBody, candBody).dice >= 0.82) {
      return true
    }
  }

  return false
}

export function hasUncoveredTrailingDialogue(
  spokenLines: ReturnType<typeof sourceDialogue>,
  cards: readonly ScriptVideoCard[],
  current: CustomRollingSegment,
): { uncoveredCount: number; nextLine: number; preview: string[] } | undefined {
  if (!spokenLines.length) return undefined

  const currentSpoken = extractCustomPromptSpokenText(current.prompt).text
  const combinedSpoken = cards.map(card => extractCustomPromptSpokenText(card.prompt).text).join('') + currentSpoken

  const maxPriorLine = cards.reduce((max, item) => Math.max(max, item.dialogueThrough?.line ?? 0), 0)
  const rawReportedLine = current.dialogueThrough?.line
  const reportedLine = typeof rawReportedLine === 'number'
    ? Math.max(rawReportedLine, maxPriorLine)
    : undefined

  if (typeof reportedLine === 'number' && reportedLine < spokenLines.length) {
    let cursor = findPriorAnchorPos(spokenLines, reportedLine, combinedSpoken)
    let firstMissingIdx = -1
    for (let i = reportedLine; i < spokenLines.length; i++) {
      const lineText = spokenLines[i]!.text
      const cleanLen = scriptVideoSpokenText(lineText).length
      let matchedEnd = matchSpokenLineInStream(lineText, combinedSpoken, cursor)
      if (matchedEnd < 0 && cleanLen >= 8 && cursor > 0) {
        matchedEnd = matchSpokenLineInStream(lineText, currentSpoken, 0) >= 0
          ? combinedSpoken.length
          : matchSpokenLineInStream(lineText, combinedSpoken, 0)
      }
      if (matchedEnd < 0) {
        firstMissingIdx = i
        break
      }
      cursor = Math.max(cursor, matchedEnd)
    }
    if (firstMissingIdx >= 0) {
      const remaining = spokenLines.slice(firstMissingIdx)
      return {
        uncoveredCount: remaining.length,
        nextLine: firstMissingIdx + 1,
        preview: remaining.slice(0, 4).map((item, idx) => `#${firstMissingIdx + idx + 1} ${item.speaker}：「${item.text}」`),
      }
    }
    return undefined
  }

  const lastMeaningfulIndex = [...spokenLines].reverse().findIndex(line => scriptVideoSpokenText(line.text).length >= 4)
  if (lastMeaningfulIndex < 0) return undefined
  const actualIndex = spokenLines.length - 1 - lastMeaningfulIndex
  const tailLine = spokenLines[actualIndex]!
  const tailText = scriptVideoSpokenText(tailLine.text)

  const anchorPos = findPriorAnchorPos(spokenLines, actualIndex, combinedSpoken)
  const isCovered = (index: number, fromPos: number): boolean => {
    const text = spokenLines[index]!.text
    const cleanLen = scriptVideoSpokenText(text).length
    if (matchSpokenLineInStream(text, combinedSpoken, fromPos) >= 0) return true
    if (cleanLen >= 8) {
      if (matchSpokenLineInStream(text, currentSpoken, 0) >= 0) return true
      if (fromPos > 0 && matchSpokenLineInStream(text, combinedSpoken, 0) >= 0) return true
    }
    return false
  }

  if (isCovered(actualIndex, anchorPos)) return undefined

  let missingFrom = actualIndex
  while (missingFrom > 0) {
    const candidate = spokenLines[missingFrom - 1]!
    const candidateClean = scriptVideoSpokenText(candidate.text)
    if (candidateClean.length >= 4 && matchSpokenLineInStream(candidate.text, combinedSpoken, 0) < 0) {
      missingFrom--
    } else {
      break
    }
  }
  const remaining = spokenLines.slice(missingFrom)
  if (remaining.length < 2 && tailText.length < 8) return undefined
  return {
    uncoveredCount: remaining.length,
    nextLine: missingFrom + 1,
    preview: remaining.slice(0, 4).map((item, idx) => `#${missingFrom + idx + 1} ${item.speaker}：「${item.text}」`),
  }
}

async function callCustomModel(
  runner: ScriptVideoModelRunner | undefined,
  params: {
    step: string
    mode: 'custom_segment' | 'custom_segment_batch' | 'custom_revision'
    stage: 'storyboard' | 'revision'
    instructions: string
    message: string
    schema: z.ZodType
    signal?: AbortSignal
    configId?: number
    model?: string
    attempted: number
    issues: ScriptVideoIssue[]
    stream: boolean
  },
): Promise<unknown> {
  try {
    if (runner) {
      const req: ScriptVideoModelRequest = {
        stage: params.stage,
        mode: params.stage === 'storyboard' ? 'episode' : undefined,
        instructions: params.instructions,
        message: params.message,
        signal: params.signal,
        configId: params.configId,
        model: params.model,
        readSkill: async () => '',
        attempted: params.attempted,
        issues: params.issues,
        stream: params.stream,
      }
      return await runner(req)
    }
    return await runScriptVideoWholeModel({
      instructions: params.instructions,
      message: params.message,
      signal: params.signal,
      stream: params.stream,
      schema: params.schema,
      mode: params.mode,
      model: params.model,
      configId: params.configId,
    })
  } catch (error) {
    params.signal?.throwIfAborted()
    throw classifyScriptVideoModelError(params.step, error)
  }
}

export async function generateCustomTemplateCards(
  input: ScriptVideoInput,
  runner?: ScriptVideoModelRunner,
  options: ScriptVideoStoryboardOptions = {},
): Promise<{
  cards: ScriptVideoCard[]
  production: ScriptVideoProduction
  attempts: number
  skillReads: string[]
  warnings: ScriptVideoIssue[]
}> {
  const template = input.customTemplate
  if (!template || !template.content.trim()) {
    throw new ScriptVideoAIError('TEMPLATE_NOT_FOUND', '所选自定义分镜模板不存在或正文为空，请先在模板管理中配置。', [], 404)
  }
  const modeKey = input.storyboardMode ?? `custom:${template.id}`
  const combatGuidance = await loadScriptVideoCombatGuidance({
    stage: 'storyboard',
    scene: input.script + '\n' + (input.systemPrompt ?? ''),
    combatEnabled: input.combatEnabled,
    customCombatTemplate: input.customCombatTemplate,
    complete: true,
  })
  const combatKey = input.combatEnabled === false
    ? 'off'
    : combatGuidance?.instructions
      ? createHash('sha256').update(combatGuidance.instructions).digest('hex')
      : undefined
  const fingerprint = customTemplateFingerprint(modeKey, template.id, template.content, combatKey)
  const saved = options.checkpoint
  if (saved?.cards?.length && saved.skillFingerprint && saved.skillFingerprint !== fingerprint) {
    throw new ScriptVideoAIError('STORYBOARD_SKILL_CHANGED', '自定义分镜或打斗模板内容与已保存进度的版本不一致，请重新生成本集分镜。', [], 409)
  }

  const spokenLines = sourceDialogue(input.script, true)
  const scopedAssets = buildScopedAssetList(input.assets)
  const cards: ScriptVideoCard[] = [...(saved?.cards ?? [])]
  let attempts = saved?.attempts ?? 0
  let repairAttempts = saved?.repairAttempts ?? 0
  let segmentRepairAttempts = saved?.segmentRepairAttempts ?? 0
  let feedback: ScriptVideoIssue[] = saved?.repairFeedback ?? []
  let forcedContinuations = 0
  const streamRetryDelays = options.streamRetryDelaysMs ?? DEFAULT_STREAM_RETRY_DELAYS_MS
  const skillReads = [...new Set([`custom:${template.id}`, ...(combatGuidance?.reads ?? [])])]

  const buildCheckpoint = (): ScriptVideoStoryboardCheckpoint => ({
    cards: [...cards],
    skillFingerprint: fingerprint,
    attempts,
    repairAttempts,
    segmentRepairAttempts,
    repairFeedback: feedback,
    skillReads,
  })

  let activeBatchSize = resolveCustomTemplateBatchSize(input.configId)

  const report = async (phase: ScriptVideoStoryboardProgress['phase'], total = 0) => {
    input.signal?.throwIfAborted()
    await options.onProgress?.(
      {
        phase,
        completed: cards.length,
        total,
        batchSize: activeBatchSize,
        repairAttempts,
        segmentRepairAttempts,
      },
      buildCheckpoint(),
    )
    input.signal?.throwIfAborted()
  }

  await report('generating', 0)

  let continuationReminder = ''
  let forcedUncoveredLine: number | undefined
  while (cards.length < MAX_CUSTOM_ROLLING_SEGMENTS) {
    input.signal?.throwIfAborted()
    const segmentNumber = cards.length + 1
    const remainingSlots = MAX_CUSTOM_ROLLING_SEGMENTS - cards.length
    let streamInterruptedRetries = 0
    let acceptedSegments: CustomRollingSegment[] = []
    let batchCompleted = false
    let stopWithoutAppending = false

    while (acceptedSegments.length === 0) {
      input.signal?.throwIfAborted()
      const targetBatchSize = activeBatchSize > 1 ? Math.min(activeBatchSize, remainingSlots) : 1
      const useBatchMode = targetBatchSize > 1
      const lastCard = cards.at(-1)
      const maxCoveredLine = cards.reduce((max, item) => Math.max(max, item.dialogueThrough?.line ?? 0), 0)
      const coveredLine = forcedUncoveredLine !== undefined
        ? Math.min(maxCoveredLine, Math.max(0, forcedUncoveredLine - 1))
        : maxCoveredLine
      const remainingSpoken = spokenLines.length > 0 && coveredLine < spokenLines.length
        ? {
            coveredLines: coveredLine,
            totalLines: spokenLines.length,
            remainingCount: spokenLines.length - coveredLine,
            nextLines: spokenLines.slice(coveredLine, coveredLine + (useBatchMode ? 16 : 6)).map((item, idx) => ({
              line: coveredLine + idx + 1,
              speaker: item.speaker,
              ...(item.voiceMode ? { voiceMode: item.voiceMode } : {}),
              text: item.text,
            })),
          }
        : undefined

      const payload = {
        projectTitle: input.projectTitle,
        episodeNumber: input.episodeNumber,
        ...(useBatchMode
          ? { startSegmentNumber: segmentNumber, targetBatchSize }
          : { segmentNumber }),
        confirmedScript: input.script,
        ...(spokenLines.length > 0 && {
          sourceSpokenLines: spokenLines.map((item, idx) => ({
            line: idx + 1,
            speaker: item.speaker,
            ...(item.voiceMode ? { voiceMode: item.voiceMode } : {}),
            text: item.text,
          })),
        }),
        assets: scopedAssets,
        ...(input.systemPrompt?.trim() && { additionalInstructions: input.systemPrompt.trim() }),
        ...(input.characterAppearanceNotes?.trim() && { characterAppearanceNotes: input.characterAppearanceNotes.trim() }),
        previousSegments: cards.map((card, idx) => ({
          segmentNumber: idx + 1,
          title: card.title,
          duration: card.duration,
          summary: card.summary,
          ...(card.dialogueThrough ? { dialogueThrough: card.dialogueThrough } : {}),
        })),
        ...(lastCard && { previousSegmentFullPrompt: lastCard.prompt }),
        ...(remainingSpoken && { remainingSpokenLines: remainingSpoken }),
        ...(continuationReminder && { continuationNote: continuationReminder }),
        ...(feedback.length > 0 && { repairFeedback: feedback.map(issue => issue.message) }),
      }

      try {
        attempts++
        const raw = await callCustomModel(runner, {
          step: useBatchMode ? `第${segmentNumber}–${segmentNumber + targetBatchSize - 1}段分镜` : `第${segmentNumber}段分镜`,
          mode: useBatchMode ? 'custom_segment_batch' : 'custom_segment',
          stage: 'storyboard',
          instructions: useBatchMode
            ? buildCustomBatchInstructions(template, segmentNumber, targetBatchSize, combatGuidance?.instructions)
            : buildRollingInstructions(template, segmentNumber, combatGuidance?.instructions),
          message: JSON.stringify(payload),
          schema: useBatchMode ? customRollingBatchOutput : customRollingSegmentOutput,
          signal: input.signal,
          configId: input.configId,
          model: input.model,
          attempted: attempts,
          issues: feedback,
          stream: true,
        })
        streamInterruptedRetries = 0
        if (useBatchMode) {
          const parsedBatch = parseCustomBatchOutput(raw, remainingSlots)
          const validPrefix: CustomRollingSegment[] = []
          let prevCheck: Pick<ScriptVideoCard, 'prompt'> | undefined = lastCard
          let trimmedByDuplicate = false
          for (let i = 0; i < parsedBatch.segments.length; i++) {
            const candidate = parsedBatch.segments[i]!
            if (prevCheck && isNearDuplicateSegment(prevCheck as ScriptVideoCard, candidate, spokenLines)) {
              if (i === 0) {
                if (forcedUncoveredLine !== undefined && segmentRepairAttempts >= 1) {
                  stopWithoutAppending = true
                  feedback = []
                  continuationReminder = ''
                  forcedUncoveredLine = undefined
                  segmentRepairAttempts = 0
                  break
                }
                throw new ScriptVideoAIError(
                  'DUPLICATE_SEGMENT',
                  `第 ${segmentNumber} 段与上一段剧情或对白高度重复，请直接承接上一段结尾推进后续未演剧情，切勿重写上一段。`,
                )
              }
              trimmedByDuplicate = true
              break
            }
            validPrefix.push(candidate)
            prevCheck = { prompt: candidate.prompt }
          }
          if (stopWithoutAppending) break
          acceptedSegments = validPrefix
          batchCompleted = trimmedByDuplicate ? false : parsedBatch.episodeCompleted
        } else {
          const parsed = parseCustomSchema(customRollingSegmentOutput, raw)
          const trimmedPrompt = parsed.prompt.trim()
          if (lastCard && isNearDuplicateSegment(lastCard, { ...parsed, prompt: trimmedPrompt }, spokenLines)) {
            if (forcedUncoveredLine !== undefined && segmentRepairAttempts >= 1) {
              stopWithoutAppending = true
              feedback = []
              continuationReminder = ''
              forcedUncoveredLine = undefined
              segmentRepairAttempts = 0
              break
            }
            throw new ScriptVideoAIError(
              'DUPLICATE_SEGMENT',
              `第 ${segmentNumber} 段与上一段剧情或对白高度重复，请直接承接上一段结尾推进后续未演剧情，切勿重写上一段。`,
            )
          }
          acceptedSegments = [{ ...parsed, prompt: trimmedPrompt }]
          batchCompleted = parsed.episodeCompleted
        }
        feedback = []
        continuationReminder = ''
        forcedUncoveredLine = undefined
        segmentRepairAttempts = 0
      } catch (error) {
        if (!(error instanceof ScriptVideoAIError)) throw error
        const reducedBatch = nextCustomBatchSizeAfterFailure(targetBatchSize, error.code)
        if (reducedBatch !== undefined) {
          activeBatchSize = reducedBatch
          streamInterruptedRetries = 0
          await report('generating', 0)
          continue
        }
        if (isRetryableScriptVideoModelError(error) && streamInterruptedRetries < streamRetryDelays.length) {
          const delayMs = streamRetryDelays[streamInterruptedRetries]!
          streamInterruptedRetries++
          await waitWithAbort(delayMs, input.signal)
          continue
        }
        const recoverable = error.code === 'OUTPUT_FORMAT'
          || error.code === 'DUPLICATE_SEGMENT'
          || error.code === 'USER_INPUT_REQUIRED'
        if (!recoverable) throw error
        if (segmentRepairAttempts >= 3) {
          if (forcedUncoveredLine !== undefined && error.code === 'DUPLICATE_SEGMENT') {
            stopWithoutAppending = true
            feedback = []
            continuationReminder = ''
            forcedUncoveredLine = undefined
            segmentRepairAttempts = 0
            break
          }
          throw new ScriptVideoAIError(
            'STORYBOARD_REPAIRS_EXHAUSTED',
            `第${segmentNumber}段已用完 3 次自动修复。${error.message}`,
            error.issues.length ? error.issues : [{ code: error.code, message: error.message }],
          )
        }
        repairAttempts++
        segmentRepairAttempts++
        const guidance = error.code === 'USER_INPUT_REQUIRED'
          ? (useBatchMode
              ? '工作台正在自动批量生成整集，请勿询问或等待用户回复“继续”，直接返回本批 segments JSON。'
              : '工作台正在自动逐段生成整集，请勿询问或等待用户回复“继续”，直接返回当前分段 JSON。')
          : error.message
        feedback = [{ code: error.code, message: guidance }]
        await report('repairing', 0)
      }
    }

    if (stopWithoutAppending || acceptedSegments.length === 0) break

    for (const accepted of acceptedSegments) {
      const { duration, shots } = extractCustomTemplateShots(accepted.prompt, accepted.duration)
      const assetIds = collectCustomPromptAssetIds(accepted.prompt, accepted.assetIds, input.assets, input.episodeAssetIds)
      const maxPriorLine = cards.reduce((max, item) => Math.max(max, item.dialogueThrough?.line ?? 0), 0)
      const normalizedDialogueThrough = accepted.dialogueThrough
        ? (accepted.dialogueThrough.line === 0 && maxPriorLine > 0 && !extractCustomPromptSpokenText(accepted.prompt).text
          ? cards.at(-1)?.dialogueThrough ?? accepted.dialogueThrough
          : accepted.dialogueThrough)
        : undefined
      const card: ScriptVideoCard = {
        id: randomUUID(),
        title: resolveCustomSegmentTitle(accepted.title, accepted.prompt, accepted.summary),
        duration,
        summary: accepted.summary,
        assetIds,
        combat: Boolean(input.combatEnabled !== false && accepted.combat),
        shots,
        prompt: accepted.prompt,
        preservePromptFormat: true,
        storyboardTemplateId: template.id,
        ...(normalizedDialogueThrough ? { dialogueThrough: normalizedDialogueThrough } : {}),
        status: 'draft',
        version: 1,
      }
      cards.push(card)
    }

    const lastAccepted = acceptedSegments[acceptedSegments.length - 1]!
    let completed = batchCompleted
    if (completed && forcedContinuations < 3) {
      const uncovered = hasUncoveredTrailingDialogue(spokenLines, cards.slice(0, -1), lastAccepted)
      if (uncovered) {
        forcedContinuations++
        completed = false
        forcedUncoveredLine = uncovered.nextLine
        continuationReminder = `上一段标记了完结，但原剧本仍有 ${uncovered.uncoveredCount} 句台词尚未演完（从第 ${uncovered.nextLine} 句起：${uncovered.preview.join(' / ')}）。请直接承接上一段结尾继续生成后续片段，严禁重复上一段已经演过的台词与动作，全部演完后再将 episodeCompleted 设为 true。`
      }
    }

    if (completed) break
    await report('generating', 0)
  }

  await report('validating', cards.length)
  const production = buildCustomTemplateProduction(input, template.name)
  const warnings = getScriptVideoContentWarnings({ ...input, cards, production })
  if (cards.length >= MAX_CUSTOM_ROLLING_SEGMENTS) {
    warnings.push({
      code: 'ROLLING_SEGMENT_LIMIT',
      message: `本集已达到单次逐段生成上限（${MAX_CUSTOM_ROLLING_SEGMENTS} 段），请核对尾段是否已覆盖完整剧情。`,
    })
  }
  return {
    cards,
    production,
    attempts,
    skillReads,
    warnings,
  }
}

export async function reviseCustomTemplateCard(
  input: ScriptVideoInput & {
    card: ScriptVideoCard
    instruction: string
    previousCard?: ScriptVideoCard
  },
  runner?: ScriptVideoModelRunner,
  options: { streamRetryDelaysMs?: readonly number[] } = {},
): Promise<{
  card: ScriptVideoCard
  summary: string
  attempts: number
  skillReads: string[]
  warnings: ScriptVideoIssue[]
}> {
  const template = input.customTemplate
  const combatGuidance = await loadScriptVideoCombatGuidance({
    stage: 'revision',
    scene: [input.card.title, input.card.summary, input.card.prompt, input.instruction, input.systemPrompt].filter(Boolean).join('\n'),
    combatEnabled: input.combatEnabled,
    hasCombat: input.card.combat,
    customCombatTemplate: input.customCombatTemplate,
    complete: true,
  })
  const scopedAssets = buildScopedAssetList(input.assets)
  const streamRetryDelays = options.streamRetryDelaysMs ?? DEFAULT_STREAM_RETRY_DELAYS_MS
  let attempts = 0
  let transientRetries = 0
  let feedback: ScriptVideoIssue[] = []

  for (;;) {
    input.signal?.throwIfAborted()
    const payload = {
      projectTitle: input.projectTitle,
      episodeNumber: input.episodeNumber,
      confirmedScript: input.script,
      assets: scopedAssets,
      currentCard: {
        id: input.card.id,
        title: input.card.title,
        duration: input.card.duration,
        summary: input.card.summary,
        prompt: input.card.prompt,
      },
      ...(input.previousCard && {
        previousCard: {
          title: input.previousCard.title,
          duration: input.previousCard.duration,
          summary: input.previousCard.summary,
          prompt: input.previousCard.prompt,
        },
      }),
      instruction: input.instruction.trim(),
      ...(input.systemPrompt?.trim() && { additionalInstructions: input.systemPrompt.trim() }),
      ...(input.characterAppearanceNotes?.trim() && { characterAppearanceNotes: input.characterAppearanceNotes.trim() }),
      ...(feedback.length > 0 && { repairFeedback: feedback.map(issue => issue.message) }),
    }
    try {
      attempts++
      const raw = await callCustomModel(runner, {
        step: '修订分镜',
        mode: 'custom_revision',
        stage: 'revision',
        instructions: buildRevisionInstructions(template, combatGuidance?.instructions),
        message: JSON.stringify(payload),
        schema: customRevisionOutput,
        signal: input.signal,
        configId: input.configId,
        model: input.model,
        attempted: attempts,
        issues: feedback,
        stream: false,
      })
      transientRetries = 0
      const parsed = parseCustomSchema(customRevisionOutput, raw)
      const trimmedPrompt = parsed.prompt.trim()
      const { duration, shots } = extractCustomTemplateShots(trimmedPrompt, parsed.duration, input.card.shots)
      const excluded = new Set(input.card.excludedAssetIds ?? [])
      const manualAssetIds = input.card.manualAssetIds?.filter(id => !excluded.has(id) && input.assets.some(asset => asset.id === id)) ?? []
      const manualReferenceAssetIds = input.card.manualReferenceAssetIds?.filter(id => !excluded.has(id) && input.assets.some(asset => asset.id === id)) ?? []
      const assetIds = [...new Set([
        ...collectCustomPromptAssetIds(trimmedPrompt, parsed.assetIds, input.assets, input.episodeAssetIds),
        ...manualAssetIds,
      ])].filter(id => !excluded.has(id))
      const card: ScriptVideoCard = {
        ...input.card,
        title: resolveCustomSegmentTitle(parsed.title?.trim() || input.card.title, trimmedPrompt, parsed.summary),
        duration,
        summary: parsed.summary,
        prompt: trimmedPrompt,
        shots,
        assetIds,
        combat: input.combatEnabled === false ? false : (parsed.combat ?? input.card.combat),
        preservePromptFormat: true,
        ...(template?.id ? { storyboardTemplateId: template.id } : input.card.storyboardTemplateId ? { storyboardTemplateId: input.card.storyboardTemplateId } : {}),
        ...(manualAssetIds.length ? { manualAssetIds } : {}),
        ...(manualReferenceAssetIds.length ? { manualReferenceAssetIds } : {}),
        finalPromptEdit: undefined,
        promptNeedsSync: false,
      }
      return {
        card,
        summary: parsed.changeSummary || '已按要求修订本段分镜。',
        attempts,
        skillReads: [...new Set([...(template ? [`custom:${template.id}`] : []), ...(combatGuidance?.reads ?? [])])],
        warnings: getScriptVideoContentWarnings({ ...input, cards: [card], scope: 'card' }),
      }
    } catch (error) {
      if (isRetryableScriptVideoModelError(error) && transientRetries < streamRetryDelays.length) {
        const delayMs = streamRetryDelays[transientRetries]!
        transientRetries++
        attempts--
        await waitWithAbort(delayMs, input.signal)
        continue
      }
      if (!(error instanceof ScriptVideoAIError) || (error.code !== 'OUTPUT_FORMAT' && error.code !== 'USER_INPUT_REQUIRED') || attempts >= 3) {
        throw error
      }
      feedback = [{ code: error.code, message: error.message }]
    }
  }
}
