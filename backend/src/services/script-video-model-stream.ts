import { ScriptVideoAIError } from './script-video-types.js'

type Model = Awaited<ReturnType<typeof import('../agents/index.js').resolveScriptVideoTextModel>>['model']
type CallOptions = Parameters<Model['doStream']>[0]
type ModelReply = Pick<Awaited<ReturnType<Model['doGenerate']>>, 'finishReason' | 'usage' | 'content'>
type ToolCall = Extract<ModelReply['content'][number], { type: 'tool-call' }>
type DraftPart = Extract<ModelReply['content'][number], { type: 'text' | 'tool-call' }>
const connectionInterrupted = '文字模型连接在交付完成前中断。'

export class ScriptVideoInterruptedStreamError extends ScriptVideoAIError {
  declare readonly partialResponse?: DraftPart[]

  constructor(message: string, cause?: unknown, partialResponse?: DraftPart[]) {
    super('MODEL_STREAM_INTERRUPTED', message, [], 502)
    if (cause !== undefined) this.cause = cause
    // Drafts contain source material and should not appear in serialized errors.
    if (partialResponse?.length) Object.defineProperty(this, 'partialResponse', { value: partialResponse })
  }
}

export function interruptedScriptVideoModelStream(cause?: unknown, message = connectionInterrupted, partialResponse?: DraftPart[]) {
  return new ScriptVideoInterruptedStreamError(message, cause, partialResponse)
}

function rawReasoningCharacters(value: unknown) {
  const data = value as { choices?: ({ delta?: { reasoning_content?: unknown } } | null)[] } | null
  if (!Array.isArray(data?.choices)) return 0
  let characters = 0
  for (const choice of data.choices) {
    const reasoning = choice?.delta?.reasoning_content
    if (typeof reasoning === 'string') characters += [...reasoning].length
  }
  return characters
}

export async function receiveScriptVideoModelStream(model: Pick<Model, 'doStream'>, options: CallOptions): Promise<ModelReply> {
  const { stream } = await model.doStream({ ...options, includeRawChunks: true })
  const reader = stream.getReader()
  const text: string[] = []
  const tools = new Map<string, ToolCall>()
  let providerReasoningCharacters = 0
  let nativeReasoningCharacters = 0
  let finish: Pick<ModelReply, 'finishReason' | 'usage'> | undefined
  const outputCounts = () => {
    const textCharacters = [...text.join('')].length
    let toolCharacters = 0
    for (const tool of tools.values()) toolCharacters += [...tool.input].length
    // A provider may emit the same reasoning as both a raw and a normalized chunk.
    const reasoningCharacters = Math.max(providerReasoningCharacters, nativeReasoningCharacters)
    const noDraft = textCharacters || toolCharacters ? ''
      : reasoningCharacters ? '仅收到推理过程，未获得正文或工具参数。' : '未获得正文或工具参数。'
    return `${noDraft}正文 ${textCharacters} 字，工具参数 ${toolCharacters} 字，推理过程 ${reasoningCharacters} 字。`
  }
  const collectedDraft = (): DraftPart[] => {
    const draft: DraftPart[] = text.length ? [{ type: 'text', text: text.join('') }] : []
    for (const { toolCallId, toolName, input } of tools.values()) {
      if (input) draft.push({ type: 'tool-call', toolCallId, toolName, input })
    }
    return draft
  }
  try {
    for (;;) {
      const { done, value: part } = await reader.read()
      if (done) break
      switch (part.type) {
        case 'raw':
          providerReasoningCharacters += rawReasoningCharacters(part.rawValue)
          break
        case 'reasoning-delta':
          nativeReasoningCharacters += [...part.delta].length
          break
        case 'text-delta':
          if (part.delta) text.push(part.delta)
          break
        case 'tool-input-start':
          tools.set(part.id, { type: 'tool-call', toolCallId: part.id, toolName: part.toolName, input: '' })
          break
        case 'tool-input-delta': {
          // A length-limited stream may never emit the assembled tool-call.
          const tool = tools.get(part.id)
          if (tool) tool.input += part.delta
          break
        }
        case 'tool-call':
          tools.set(part.toolCallId, part)
          break
        case 'error': {
          const error = part.error
          if (error instanceof Error) throw error
          const message = error && typeof error === 'object' && 'message' in error ? error.message : error
          throw new Error(typeof message === 'string' && message.trim() ? message : '文字模型服务返回了流式错误。', { cause: error })
        }
        case 'finish':
          finish = { finishReason: part.finishReason, usage: part.usage }
          break
      }
    }
  } catch (error) {
    options.abortSignal?.throwIfAborted()
    // Once the provider starts generating, even an in-stream 429 is not a pre-send rejection.
    if (providerReasoningCharacters || nativeReasoningCharacters || text.length || tools.size) {
      throw interruptedScriptVideoModelStream(error, connectionInterrupted + outputCounts(), collectedDraft())
    }
    throw error
  } finally {
    reader.releaseLock()
  }
  options.abortSignal?.throwIfAborted()
  // Some SDKs emit a synthetic 'other' finish on clean EOF without a vendor finish reason.
  if (!finish || finish.finishReason.unified === 'other' || finish.finishReason.unified === 'error') {
    throw interruptedScriptVideoModelStream(undefined, '文字模型流已结束，但未返回可确认的完成状态。' + outputCounts(), collectedDraft())
  }
  return { ...finish, content: [{ type: 'text', text: text.join('') }, ...tools.values()] }
}
