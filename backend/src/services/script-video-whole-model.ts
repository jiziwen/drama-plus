import { z } from 'zod'
import { ScriptVideoAIError } from './script-video-types.js'
import { isScriptVideoTimingQuestion } from './script-video-speech-planning.js'
import { AGY_CLI_PROVIDER, isAgyCliConfigId } from './agy-cli-access.js'
import { interruptedScriptVideoModelStream, receiveScriptVideoModelStream, ScriptVideoInterruptedStreamError } from './script-video-model-stream.js'
import { AGY_CLI_TEXT_TIMEOUT_MS, SCRIPT_VIDEO_TEXT_TIMEOUT_MS } from './script-video-text-timeout.js'
import { textModelJsonOptions } from './text-model-structured-output.js'

type ResolvedModel = Awaited<ReturnType<typeof import('../agents/index.js').resolveScriptVideoTextModel>>
type Model = Pick<ResolvedModel['model'], 'doGenerate' | 'doStream'> & Partial<Pick<ResolvedModel['model'], 'provider'>>
type CallOptions = Parameters<Model['doGenerate']>[0]
type ModelContent = Awaited<ReturnType<Model['doGenerate']>>['content']
type ResolveModel = (model?: string, configId?: number) => Promise<Pick<ResolvedModel, 'preferNonStreaming'> & { model: Model }>

const draftDescriptions = {
  outline: '一次交付本次分段时间表 cards。',
  episode: '一次交付本次要求的完整内容。时间表调整时先写 timingPlan，然后写本次需要的 production 和 cards。',
  repair: '一次提交本轮定点修复。用 patches 填写指定片段的变更，制作规格有误时同时提交 production。',
  continuity_review: '一次提交整集衔接复核，填写 passed、continuityReview 和 issues。',
  revision: '一次交付调整后的 card 和 summary。',
  custom_segment: '一次交付当前这 1 个分镜片段的完整 JSON 字段（title、duration、prompt、summary、assetIds、episodeCompleted 等），prompt 内严格保持用户自定义模板排版。',
  custom_segment_batch: '一次连续交付本批 1 至多段分镜片段 JSON（顶层为 segments 数组与 episodeCompleted 布尔值），每段含 title、duration、prompt、summary、assetIds、dialogueThrough 等，每段 prompt 严格保持用户自定义模板排版。',
  custom_revision: '一次交付修订后的分镜片段 JSON（title、duration、prompt、summary、assetIds 等），prompt 内保持原有自定义模板排版。',
}

export type ScriptVideoWholeModelRequest = {
  instructions: string
  message: string
  signal?: AbortSignal
  stream?: boolean
  schema: z.ZodType
  claudeSchema?: z.ZodType
  mode?: keyof typeof draftDescriptions
  model?: string
  configId?: number
  stylePrefix?: string
  onTimingPlan?: (timingPlan: unknown) => void | Promise<void>
  onProduction?: (production: unknown) => void | Promise<void>
  onCard?: (card: unknown, index: number) => void | Promise<void>
}

const resolveWholeModel: ResolveModel = async (model, configId) => {
  const { resolveScriptVideoTextModel } = await import('../agents/index.js')
  return resolveScriptVideoTextModel(model, configId, true)
}

function parseJson(source: string): unknown {
  try {
    return JSON.parse(source)
  } catch {
    return undefined
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// A truncated draft can still contain complete objects. Save only closed
// objects that JSON.parse accepts, in their original position.
class DraftCheckpoints {
  private depth = 0
  private quoted = false
  private escaped = false
  private rootKey = ''
  private inCards = false
  private pending?: { type: 'timingPlan' | 'production' | 'card'; depth: number; text: string }
  private cardIndex = 0

  constructor(private callbacks: Pick<ScriptVideoWholeModelRequest, 'onTimingPlan' | 'onProduction' | 'onCard' | 'signal'>) {}

  async write(delta: string) {
    if (!this.callbacks.onTimingPlan && !this.callbacks.onCard && !this.callbacks.onProduction) return
    for (const char of delta) {
      if (this.pending) this.pending.text += char
      if (this.quoted) {
        if (this.escaped) this.escaped = false
        else if (char === '\\') this.escaped = true
        else if (char === '"') this.quoted = false
        else if (this.depth === 1 && this.rootKey.length < 16) this.rootKey += char
        continue
      }
      if (char === '"') {
        this.quoted = true
        if (this.depth === 1) this.rootKey = ''
      } else if (char === '[' || char === '{') {
        if (this.depth === 1) {
          this.inCards = this.rootKey === 'cards' && char === '['
          if (this.inCards) this.cardIndex = 0
        }
        const top = this.depth === 1 && (this.rootKey === 'production' || this.rootKey === 'timingPlan') ? this.rootKey : undefined
        const isCard = this.depth === 2 && this.inCards
        this.depth++
        if (char === '{' && (isCard || top)) {
          this.pending = { type: top || 'card', depth: this.depth, text: char }
        }
      } else if (char === '}' || char === ']') {
        if (this.pending?.depth === this.depth) {
          this.callbacks.signal?.throwIfAborted()
          const { type, text } = this.pending
          this.pending = undefined
          const value = parseJson(text)
          if (type === 'timingPlan' && value !== undefined) await this.callbacks.onTimingPlan?.(value)
          if (type === 'production' && value !== undefined) await this.callbacks.onProduction?.(value)
          if (type === 'card' && value !== undefined) await this.callbacks.onCard?.(value, this.cardIndex)
        }
        this.depth--
        if (this.depth < 2) this.inCards = false
      } else if (char === ',' && this.depth === 2 && this.inCards) this.cardIndex++
    }
  }
}

const clarification = z.strictObject({ question: z.string().trim().min(1).max(1200) })
const clarificationDescription = '仅用于影响理解且原文无法解决的剧情事实或身份缺失。角色造型、对白时长、动作裁剪、跨段与增时均由编排完成。'

function responseText(content: ModelContent) {
  return content.flatMap(part => part.type === 'text' ? [part.text] : []).join('').trim()
    .replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, '')
}

function compatibleToolDelivery(content: ModelContent) {
  for (const part of content) {
    if (part.type !== 'tool-call') continue
    if (part.toolName === 'submit_draft') {
      const draft = parseJson(part.input)
      // Leave stage-specific validation and repair to the same path as JSON text.
      if (isObject(draft) && Object.keys(draft).length) return draft
    } else if (part.toolName === 'request_clarification') {
      const parsed = clarification.safeParse(parseJson(part.input))
      if (parsed.success) return parsed.data
    }
  }
}

function receivedDraftText(content: ModelContent) {
  return responseText(content) || content.flatMap(part =>
    part.type === 'tool-call' && part.toolName === 'submit_draft' && part.input ? [part.input] : [],
  )[0] || ''
}

async function saveInterruptedDraft(request: ScriptVideoWholeModelRequest, signal: AbortSignal, content: ModelContent) {
  const onTimingPlan = request.onTimingPlan
  const checkpoints = new DraftCheckpoints({
    ...request, signal,
    onTimingPlan: onTimingPlan && (async (plan) => {
      try {
        await onTimingPlan(plan)
      } catch (error) {
        // A bad timing hint cannot turn an interrupted stream into a new
        // paid timing-repair request. The other finished objects can still be checked.
        if (!(error instanceof ScriptVideoAIError) || error.code !== 'TIMING_PLAN_INVALID') throw error
      }
    }),
  })
  await checkpoints.write(receivedDraftText(content))
}

function rejectsResponseSchema(error: unknown) {
  return isObject(error) && (error.statusCode === 400 || error.statusCode === 422) &&
    typeof error.message === 'string' && /response[_\s]?(?:format|schema)|json[_\s]?schema|structured\s+output/iu.test(error.message)
}

export async function runScriptVideoWholeModel(
  request: ScriptVideoWholeModelRequest,
  resolveModel: ResolveModel = resolveWholeModel,
): Promise<unknown> {
  request.signal?.throwIfAborted()
  let resolved
  try {
    resolved = await resolveModel(request.model, request.configId)
  } catch {
    request.signal?.throwIfAborted()
    throw new ScriptVideoAIError('TEXT_MODEL_UNAVAILABLE', '所选文字模型配置不可用，请核对模型与服务配置。', [], 400)
  }
  const isAgyCli = resolved.model.provider === AGY_CLI_PROVIDER || isAgyCliConfigId(request.configId)
  const deadline = AbortSignal.timeout(isAgyCli ? AGY_CLI_TEXT_TIMEOUT_MS : SCRIPT_VIDEO_TEXT_TIMEOUT_MS)
  const controller = new AbortController()
  const signal = AbortSignal.any([deadline, controller.signal, ...(request.signal ? [request.signal] : [])])
  try {
    signal.throwIfAborted()
    const draftDescription = draftDescriptions[request.mode ?? 'episode']
    const { model } = resolved
    const draft = (model.provider === 'anthropic.messages' ? request.claudeSchema : undefined) ?? request.schema
    const useObjectRoot = (model.provider === 'openai.chat' || model.provider === 'openai.responses') && draft instanceof z.ZodObject
    // OpenAI-compatible endpoints expect an object root. Keep the stage fields at
    // that level so streaming checkpoints and local validation share the same shape.
    const responseSchema = useObjectRoot
      ? draft.partial().extend({ question: clarification.shape.question.optional() })
      : z.union([draft, clarification])
    const clarify = useObjectRoot ? '无需澄清时提交该阶段所需的完整字段，省略 question。' : ''
    const instructions = `${request.instructions}\n\n本次直接交付单个 JSON 对象，不调用工具，不加代码围栏。${draftDescription}${clarify}需要澄清时直接返回 {"question":"问题正文"}。${clarificationDescription}`
    const options: CallOptions = {
      prompt: [
        { role: 'system', content: instructions },
        { role: 'user', content: [{ type: 'text', text: request.message }] },
        ...(request.stylePrefix ? [{
          role: 'user' as const, content: [{ type: 'text' as const, text: request.stylePrefix }],
        }] : []),
      ],
      abortSignal: signal,
      ...textModelJsonOptions(responseSchema, 'storyboard'),
    }
    const result = request.stream && !resolved.preferNonStreaming && !isAgyCli
      ? await receiveScriptVideoModelStream(model, options)
      : await model.doGenerate(options)
    signal.throwIfAborted()
    const finish = result.finishReason.unified
    const answer = responseText(result.content)
    if (finish === 'length') {
      await new DraftCheckpoints({ ...request, signal }).write(answer || receivedDraftText(result.content))
      const { total: outputTokens, reasoning: reasoningTokens } = result.usage.outputTokens
      const details = ['文字模型服务因长度限制停止了本次输出。']
      if (outputTokens !== undefined) details.push(`供应商报告已使用 ${outputTokens} 个输出 token。`)
      if (reasoningTokens !== undefined) details.push(`其中推理使用了 ${reasoningTokens} 个 token。`)
      throw new ScriptVideoAIError('OUTPUT_TRUNCATED', details.join(''))
    }
    if (finish === 'content-filter')
      throw new ScriptVideoAIError('MODEL_CONTENT_FILTER', '文字模型服务中断了本次输出，请检查剧本或模型设置。')
    if (finish !== 'stop' && finish !== 'tool-calls') throw interruptedScriptVideoModelStream()
    const compatibleDelivery = !answer || finish === 'tool-calls' ? compatibleToolDelivery(result.content) : undefined
    if (!answer && finish === 'stop' && !compatibleDelivery) {
      const usage = result.usage.outputTokens.total === 0 ? '供应商报告输出 0 个 token。' : ''
      throw new ScriptVideoAIError('MODEL_FAILED', `文字模型服务已结束响应，但没有返回可读取的 JSON Schema 正文。${usage}`, [], 502)
    }
    if ((!answer || finish === 'tool-calls') && !compatibleDelivery)
      throw new ScriptVideoAIError('MODEL_FAILED', '所选文字模型未返回可读取的 JSON Schema 交付数据。', [], 502)
    const parsed = answer ? parseJson(answer) : compatibleDelivery
    const structuredQuestion = clarification.safeParse(parsed)
    if (structuredQuestion.success) {
      const { question } = structuredQuestion.data
      throw new ScriptVideoAIError('USER_INPUT_REQUIRED', question, [{ code: 'USER_INPUT_REQUIRED', message: question }])
    }
    // Some endpoints answer a timing question as prose. Let the existing
    // automatic timing recovery handle it instead of treating it as a draft.
    if (parsed === undefined && request.onTimingPlan && isScriptVideoTimingQuestion(answer))
      throw new ScriptVideoAIError('USER_INPUT_REQUIRED', answer.slice(0, 1200))
    if (isObject(parsed)) {
      if (isObject(parsed.timingPlan)) await request.onTimingPlan?.(parsed.timingPlan)
      signal.throwIfAborted()
      if (isObject(parsed.production)) await request.onProduction?.(parsed.production)
      if (request.onCard && Array.isArray(parsed.cards)) {
        for (const [index, card] of parsed.cards.entries()) {
          signal.throwIfAborted()
          if (isObject(card)) await request.onCard(card, index)
        }
      }
    } else if (parsed === undefined) {
      await new DraftCheckpoints(request).write(answer)
    }
    signal.throwIfAborted()
    return parsed ?? null
  } catch (error) {
    try {
      signal.throwIfAborted()
      if (error instanceof ScriptVideoInterruptedStreamError && error.partialResponse) {
        await saveInterruptedDraft(request, signal, error.partialResponse)
        signal.throwIfAborted()
      }
      if (rejectsResponseSchema(error))
        throw new ScriptVideoAIError('MODEL_FAILED', '所选文字模型服务拒绝了分镜 JSON Schema，请检查模型与渠道是否支持结构化输出。', [], 502)
      throw error
    } finally {
      controller.abort()
    }
  }
}
