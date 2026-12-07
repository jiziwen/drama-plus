import { z } from 'zod'
import { isAgyCliConfigId } from './agy-cli-access.js'
import { ScriptVideoAIError } from './script-video-types.js'

export const AGY_CLI_CUSTOM_STORYBOARD_BATCH_SIZE = 2
const MIN_AGY_CUSTOM_STORYBOARD_BATCH_SIZE = 1
const MAX_AGY_CUSTOM_STORYBOARD_BATCH_SIZE = 4

const nonEmptyText = z.string().trim().min(1)
const dialogueBoundarySchema = z.object({
  line: z.number().int().nonnegative(),
  endCue: z.string().trim().min(1).optional(),
})

export const customBatchSegmentSchema = z.object({
  title: nonEmptyText,
  duration: z.number().positive().max(30),
  prompt: nonEmptyText,
  summary: nonEmptyText,
  assetIds: z.array(z.string().trim().min(1)).optional(),
  combat: z.boolean().optional(),
  dialogueThrough: dialogueBoundarySchema.optional(),
  coveredUpTo: z.string().trim().max(300).optional(),
  episodeCompleted: z.boolean().optional(),
})

export const customRollingBatchOutput = z.object({
  segments: z.array(customBatchSegmentSchema).min(1),
  episodeCompleted: z.boolean(),
})

export type CustomBatchSegmentItem = z.infer<typeof customBatchSegmentSchema> & {
  episodeCompleted: boolean
}

export type CustomRollingBatchResult = {
  segments: CustomBatchSegmentItem[]
  episodeCompleted: boolean
}

export function resolveCustomTemplateBatchSize(configId?: number): number {
  if (!isAgyCliConfigId(configId)) return 1
  const raw = process.env.AGY_STORYBOARD_BATCH_SIZE?.trim()
  if (!raw) return AGY_CLI_CUSTOM_STORYBOARD_BATCH_SIZE
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return AGY_CLI_CUSTOM_STORYBOARD_BATCH_SIZE
  return Math.min(MAX_AGY_CUSTOM_STORYBOARD_BATCH_SIZE, Math.max(MIN_AGY_CUSTOM_STORYBOARD_BATCH_SIZE, parsed))
}

export function nextCustomBatchSizeAfterFailure(
  currentBatchSize: number,
  errorCode: string,
): number | undefined {
  if (currentBatchSize <= 1) return undefined
  if (
    errorCode !== 'MODEL_TIMEOUT'
    && errorCode !== 'MODEL_STREAM_INTERRUPTED'
    && errorCode !== 'MODEL_CONNECTION_CLOSED'
  ) {
    return undefined
  }
  return Math.max(1, Math.floor(currentBatchSize / 2))
}

function roundSeconds(value: number): number {
  return Math.round(value * 1000) / 1000
}

function normalizeSecondsInput(value: unknown): unknown {
  if (typeof value === 'number') return roundSeconds(value)
  if (typeof value !== 'string') return value
  const match = /^\s*(\d+(?:\.\d+)?)\s*(?:秒|s)?\s*$/iu.exec(value)
  return match ? roundSeconds(Number(match[1])) : value
}

function normalizeBooleanInput(value: unknown): unknown {
  if (typeof value !== 'string') return value
  const lower = value.trim().toLowerCase()
  if (lower === 'true') return true
  if (lower === 'false') return false
  return value
}

function normalizeSegmentObject(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const data = value as Record<string, unknown>
  const out: Record<string, unknown> = { ...data }
  if ('duration' in data) out.duration = normalizeSecondsInput(data.duration)
  if ('combat' in data) out.combat = normalizeBooleanInput(data.combat)
  if ('episodeCompleted' in data) out.episodeCompleted = normalizeBooleanInput(data.episodeCompleted)
  return out
}

function normalizeBatchDraft(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const data = raw as Record<string, unknown>
  // Tolerate a single-segment object fallback (e.g. when only 1 tail segment remains).
  if (!('segments' in data) && typeof data.prompt === 'string') {
    const single = normalizeSegmentObject(data) as Record<string, unknown>
    return {
      segments: [single],
      episodeCompleted: normalizeBooleanInput(single.episodeCompleted),
    }
  }
  const normalizedSegments = Array.isArray(data.segments)
    ? data.segments.map(normalizeSegmentObject)
    : data.segments
  let episodeCompleted = normalizeBooleanInput(data.episodeCompleted)
  if (episodeCompleted === undefined && Array.isArray(normalizedSegments) && normalizedSegments.length > 0) {
    const last = normalizedSegments[normalizedSegments.length - 1]
    if (last && typeof last === 'object' && 'episodeCompleted' in last) {
      episodeCompleted = normalizeBooleanInput((last as Record<string, unknown>).episodeCompleted)
    }
  }
  return {
    ...data,
    segments: normalizedSegments,
    episodeCompleted,
  }
}

export function parseCustomBatchOutput(raw: unknown, maxSegments: number): CustomRollingBatchResult {
  if (raw == null) {
    throw new ScriptVideoAIError('OUTPUT_FORMAT', '模型没有返回可读取的批量分镜结果。')
  }
  const parsed = customRollingBatchOutput.safeParse(normalizeBatchDraft(raw))
  if (!parsed.success) {
    const issues = parsed.error.issues.map(issue => ({
      code: 'OUTPUT_FORMAT',
      message: `${issue.path.join('.') || 'root'} ${issue.message}`,
    }))
    throw new ScriptVideoAIError('OUTPUT_FORMAT', '模型输出的批量分镜结构不完整。', issues)
  }
  const limit = Math.max(1, maxSegments)
  const truncated = parsed.data.segments.length > limit
  const kept = parsed.data.segments.slice(0, limit)
  const episodeCompleted = truncated ? false : parsed.data.episodeCompleted
  const segments: CustomBatchSegmentItem[] = kept.map((item, idx) => ({
    ...item,
    prompt: item.prompt.trim(),
    episodeCompleted: idx === kept.length - 1 ? episodeCompleted : false,
  }))
  return { segments, episodeCompleted }
}

export function buildCustomBatchInstructions(
  template: { name: string; content: string },
  startSegmentNumber: number,
  targetBatchSize: number,
  combatInstructions?: string,
): string {
  const endSegmentNumber = startSegmentNumber + targetBatchSize - 1
  return [
    `【自定义分镜模板：${template.name}】`,
    template.content,
    '',
    '---',
    '【工作台自动化批量执行桥接约定（仅定义交付包装，不覆盖上方模板的写作风格、节奏、运镜与正文排版）】',
    `1. 当前正在工作台中自动批量生成整集分镜，本次请连续生成从第 ${startSegmentNumber} 段起最多 ${targetBatchSize} 个连续片段（第 ${startSegmentNumber}–${endSegmentNumber} 段），无需等待用户回复“继续”或询问确认。按紧凑节奏自然推进，严禁为了凑满 ${targetBatchSize} 段或凑满单段时长而注水拉长；若剩余剧本不足 ${targetBatchSize} 段即可完整演完本集，只输出实际需要的剩余段数并将 episodeCompleted 设为 true。`,
    '2. 连续性与完整度硬约束：请通读 confirmedScript、已有前段记录 previousSegments 与上一段完整正文 previousSegmentFullPrompt。本批第 1 段严格承接上一段结尾，本批内部相邻两段之间同样严格承接在场人数、固定站位、动作落点、伤势与道具状态；按上方自定义模板的自然分段、时长上限（0 < T ≤ 30 秒）与完整台词保留规则写作，严禁因为批量输出而偷懒压缩细节、跳过中间动作或删减原文台词，也严禁重复前段已演过的台词与剧情。',
    '3. 请严格返回一个 JSON 对象：{"segments":[...],"episodeCompleted":false}：',
    '   - segments：按播放顺序排列的片段数组，每项包含：',
    '     - title：本段自动剧情短标题（6–16字，用简明事件或冲突概括本段核心内容；严禁只写“第N集·分镜X”“分镜X”“第X段”“片段X”等纯编号；prompt 正文首行仍按上方自定义模板原样保留）。',
    '     - duration：本段精确总秒数 T（0 < T ≤ 30，支持小数，与 prompt 中的时间区间终点一致）。',
    '     - prompt：完全按照上方自定义模板格式写出的本段完整分镜正文（原样保留模板规定的标题、人物/场景/道具栏、时间区间、运镜/动作/台词/声效/情绪提示、全行 @资产名、标点、换行与固定尾句；不要包含代码围栏、创作分析或等待确认的废话）。',
    '     - summary：1–3 句简明状态摘要，记录本段核心事件与段尾真实状态（地点、在场全部人数与站位、姿态、伤势、道具归属），供下一段严格承接。',
    '     - assetIds：本段实际用到的项目资产 ID 数组（从输入 assets 的 id 中选取）。',
    '     - combat：布尔值。仅当你判断本段确实包含打斗/交手对抗戏且启用了打斗提示词时填 true；文戏、对话、铺垫或无打斗冲突的段落填 false。',
    '     - dialogueThrough：若输入含 sourceSpokenLines，填写该段结束时已演完的最后一句原文台词行号 { line, endCue? }（整集截至本段仍未开口写 { line: 0 }；本段无新增台词时沿用上一段行号；整句说完省略 endCue，句中切段时 endCue 复制该句内唯一短语；批内各段 line 必须单调递增或不降）。',
    '     - coveredUpTo：从原剧本逐字摘取 10–30 字，标明该段剧情正好演到原文哪一句结束。',
    '   - episodeCompleted：顶层布尔值。只有当本集 confirmedScript 的全部核心剧情和全部原文台词都已由第 1 段至本批最后一段完整演完时才填 true；只要后面还有未演的剧本或台词，必须填 false。',
    '4. 资产对齐：当输入 assets 中存在对应资产时，正文中使用 @ 加资产的精确原名（name），不要擅自增删后缀，也不要给不在 assets 清单里的普通环境物件乱加 @。',
    '5. 若输入提供了 additionalInstructions（项目补充指令）或 characterAppearanceNotes（本集造型备注），作为本集用户要求优先遵守。',
    ...(combatInstructions ? ['', '---', combatInstructions] : []),
  ].join('\n')
}
