import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import { runScriptVideoWholeModel } from './script-video-whole-model.js'
import { scriptVideoCharacterBase, scriptVideoCharacterName } from './script-video-asset-identity.js'
import { scriptVideoSpokenText } from './script-video-spoken-text.js'
import { loadScriptVideoCombatGuidance } from './script-video-skill.js'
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

const TIMELINE_LINE_RE = /^[ \t]*(?:(?:镜头[ \t]*\d+[ \t]*)?[（(【\[]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[-–—~至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*[）)】\]]|(?:镜头[ \t]*\d+[ \t]*)?(\d+(?:\.\d+)?)\s*(?:秒|s)\s*[-–—~至到]\s*(\d+(?:\.\d+)?)\s*(?:秒|s))[ \t]*(?:[^\r\n]*)$/gimu

function parseShotBlock(block: string): Pick<ScriptVideoShot, 'camera' | 'action' | 'dialogue'> {
  const lines = block.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  const cameraLines: string[] = []
  const actionLines: string[] = []
  const dialogueLines: string[] = []
  let bucket: 'camera' | 'action' | 'dialogue' | null = null

  for (const line of lines) {
    if (/^(?:运镜|景别[／/]机位[／/]运动)[：:]/u.test(line)) {
      bucket = 'camera'
      cameraLines.push(line.replace(/^(?:运镜|景别[／/]机位[／/]运动)[：:][ \t]*/u, ''))
    } else if (/^(?:动作|画面与动作|情绪提示)[：:]/u.test(line)) {
      bucket = 'action'
      actionLines.push(line.replace(/^(?:动作|画面与动作)[：:][ \t]*/u, ''))
    } else if (/^(?:台词|对白(?:[／/]音效)?|声效|音效|【配音指令】)(?:[：:]|\s)/u.test(line)) {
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
    const start = Number(match[1] ?? match[3])
    const end = Number(match[2] ?? match[4])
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
        const block = prompt.slice(current.headerEnd, next ? next.blockStart : prompt.length).trim()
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
    '   - title：本段标题（如“第N集·分镜X”或简短场段名）。',
    '   - duration：本段精确总秒数 T（0 < T ≤ 30，支持小数，与 prompt 中的时间区间终点一致）。',
    '   - prompt：完全按照上方自定义模板格式写出的本段完整分镜正文（原样保留模板规定的标题、人物/场景/道具栏、时间区间、运镜/动作/台词/声效/情绪提示、全行 @资产名、标点、换行与固定尾句；不要包含代码围栏、创作分析或等待确认的废话）。',
    '   - summary：1–3 句简明状态摘要，记录本段核心事件与段尾真实状态（地点、在场全部人数与站位、姿态、伤势、道具归属），供下一段严格承接。',
    '   - assetIds：本段实际用到的项目资产 ID 数组（从输入 assets 的 id 中选取）。',
    '   - combat：布尔值。仅当你判断本段确实包含打斗/交手对抗戏且启用了打斗提示词时填 true；文戏、对话、铺垫或无打斗冲突的段落填 false。',
    '   - dialogueThrough：若输入含 sourceSpokenLines，填写本段结束时已演完的最后一句原文台词行号 { line, endCue? }（未开口写 { line: 0 }；整句说完省略 endCue，句中切段时 endCue 复制该句内唯一短语）。',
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
    '   - title：修订后的本段标题（可沿用原标题）。',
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

function hasUncoveredTrailingDialogue(
  spokenLines: ReturnType<typeof sourceDialogue>,
  cards: readonly ScriptVideoCard[],
  current: CustomRollingSegment,
): { uncoveredCount: number; nextLine: number; preview: string[] } | undefined {
  if (!spokenLines.length) return undefined
  const reportedLine = current.dialogueThrough?.line
  if (typeof reportedLine === 'number' && reportedLine < spokenLines.length) {
    const remaining = spokenLines.slice(reportedLine)
    return {
      uncoveredCount: remaining.length,
      nextLine: reportedLine + 1,
      preview: remaining.slice(0, 4).map((item, idx) => `#${reportedLine + idx + 1} ${item.speaker}：「${item.text}」`),
    }
  }
  const combinedWords = scriptVideoSpokenText([...cards.map(card => card.prompt), current.prompt].join('\n'))
  const lastMeaningfulIndex = [...spokenLines].reverse().findIndex(line => scriptVideoSpokenText(line.text).length >= 4)
  if (lastMeaningfulIndex < 0) return undefined
  const actualIndex = spokenLines.length - 1 - lastMeaningfulIndex
  const tailText = scriptVideoSpokenText(spokenLines[actualIndex]!.text)
  if (combinedWords.includes(tailText)) return undefined
  // Check the last 2 meaningful lines so a tiny wording adaptation on the final line won't false-trigger.
  let missingFrom = actualIndex
  while (missingFrom > 0) {
    const candidate = scriptVideoSpokenText(spokenLines[missingFrom - 1]!.text)
    if (candidate.length >= 4 && !combinedWords.includes(candidate)) missingFrom--
    else break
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
    mode: 'custom_segment' | 'custom_revision'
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
    return runner(req)
  }
  return runScriptVideoWholeModel({
    instructions: params.instructions,
    message: params.message,
    signal: params.signal,
    stream: params.stream,
    schema: params.schema,
    mode: params.mode,
    model: params.model,
    configId: params.configId,
  })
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

  const report = async (phase: ScriptVideoStoryboardProgress['phase'], total = 0) => {
    input.signal?.throwIfAborted()
    await options.onProgress?.(
      {
        phase,
        completed: cards.length,
        total,
        batchSize: 1,
        repairAttempts,
        segmentRepairAttempts,
      },
      buildCheckpoint(),
    )
    input.signal?.throwIfAborted()
  }

  await report('generating', 0)

  let continuationReminder = ''
  while (cards.length < MAX_CUSTOM_ROLLING_SEGMENTS) {
    input.signal?.throwIfAborted()
    const segmentNumber = cards.length + 1
    let streamInterruptedRetries = 0
    let accepted: CustomRollingSegment | undefined

    while (!accepted) {
      input.signal?.throwIfAborted()
      const lastCard = cards.at(-1)
      const coveredLine = lastCard?.dialogueThrough?.line ?? 0
      const remainingSpoken = spokenLines.length > 0 && coveredLine < spokenLines.length
        ? {
            coveredLines: coveredLine,
            totalLines: spokenLines.length,
            remainingCount: spokenLines.length - coveredLine,
            nextLines: spokenLines.slice(coveredLine, coveredLine + 6).map((item, idx) => ({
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
        segmentNumber,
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
          mode: 'custom_segment',
          stage: 'storyboard',
          instructions: buildRollingInstructions(template, segmentNumber, combatGuidance?.instructions),
          message: JSON.stringify(payload),
          schema: customRollingSegmentOutput,
          signal: input.signal,
          configId: input.configId,
          model: input.model,
          attempted: attempts,
          issues: feedback,
          stream: true,
        })
        streamInterruptedRetries = 0
        const parsed = parseCustomSchema(customRollingSegmentOutput, raw)
        const trimmedPrompt = parsed.prompt.trim()
        if (lastCard && trimmedPrompt === lastCard.prompt.trim()) {
          throw new ScriptVideoAIError('DUPLICATE_SEGMENT', `第 ${segmentNumber} 段正文与上一段完全重复，请承接上一段推进后续剧情。`)
        }
        accepted = { ...parsed, prompt: trimmedPrompt }
        feedback = []
        continuationReminder = ''
        segmentRepairAttempts = 0
      } catch (error) {
        if (!(error instanceof ScriptVideoAIError)) throw error
        if (error.code === 'MODEL_STREAM_INTERRUPTED' && streamInterruptedRetries < streamRetryDelays.length) {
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
          throw new ScriptVideoAIError(
            'STORYBOARD_REPAIRS_EXHAUSTED',
            `第${segmentNumber}段已用完 3 次自动修复。${error.message}`,
            error.issues.length ? error.issues : [{ code: error.code, message: error.message }],
          )
        }
        repairAttempts++
        segmentRepairAttempts++
        const guidance = error.code === 'USER_INPUT_REQUIRED'
          ? '工作台正在自动逐段生成整集，请勿询问或等待用户回复“继续”，直接返回当前分段 JSON。'
          : error.message
        feedback = [{ code: error.code, message: guidance }]
        await report('repairing', 0)
      }
    }

    const { duration, shots } = extractCustomTemplateShots(accepted.prompt, accepted.duration)
    const assetIds = collectCustomPromptAssetIds(accepted.prompt, accepted.assetIds, input.assets, input.episodeAssetIds)
    const card: ScriptVideoCard = {
      id: randomUUID(),
      title: accepted.title,
      duration,
      summary: accepted.summary,
      assetIds,
      combat: Boolean(input.combatEnabled !== false && accepted.combat),
      shots,
      prompt: accepted.prompt,
      preservePromptFormat: true,
      storyboardTemplateId: template.id,
      ...(accepted.dialogueThrough ? { dialogueThrough: accepted.dialogueThrough } : {}),
      status: 'draft',
      version: 1,
    }
    cards.push(card)

    let completed = accepted.episodeCompleted
    if (completed && forcedContinuations < 3) {
      const uncovered = hasUncoveredTrailingDialogue(spokenLines, cards.slice(0, -1), accepted)
      if (uncovered) {
        forcedContinuations++
        completed = false
        continuationReminder = `上一段标记了完结，但原剧本仍有 ${uncovered.uncoveredCount} 句台词尚未演完（从第 ${uncovered.nextLine} 句起：${uncovered.preview.join(' / ')}）。请承接上一段继续生成后续片段，全部演完后再将 episodeCompleted 设为 true。`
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
  let attempts = 0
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
        title: parsed.title?.trim() || input.card.title,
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
      if (!(error instanceof ScriptVideoAIError) || (error.code !== 'OUTPUT_FORMAT' && error.code !== 'USER_INPUT_REQUIRED') || attempts >= 3) {
        throw error
      }
      feedback = [{ code: error.code, message: error.message }]
    }
  }
}
