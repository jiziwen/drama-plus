import type {
  LanguageModelV3,
  LanguageModelV3CallOptions,
  LanguageModelV3FinishReason,
  LanguageModelV3GenerateResult,
  LanguageModelV3StreamPart,
  LanguageModelV3StreamResult,
  LanguageModelV3Usage,
} from '@ai-sdk/provider'
import { AGY_CLI_PROVIDER } from '../services/agy-cli-access.js'
import { runAgyCliStream, type AgyCliUsage } from '../services/agy-cli.js'
import { AGY_CLI_TEXT_TIMEOUT_MS } from '../services/script-video-text-timeout.js'

const MAX_INLINE_SCHEMA_CHARS = 18_000

function extractTextFromPromptPart(part: unknown): string {
  if (!part || typeof part !== 'object') return ''
  const record = part as Record<string, unknown>
  if (record.type === 'text' && typeof record.text === 'string') return record.text
  return ''
}

export function formatAgyCliPrompt(options: LanguageModelV3CallOptions): string {
  const systemParts: string[] = []
  const conversationParts: string[] = []

  for (const message of options.prompt) {
    if (message.role === 'system') {
      if (typeof message.content === 'string' && message.content.trim()) {
        systemParts.push(message.content.trim())
      }
      continue
    }
    if (message.role === 'user' || message.role === 'assistant') {
      const content = Array.isArray(message.content)
        ? message.content.map(extractTextFromPromptPart).filter(Boolean).join('\n')
        : ''
      if (!content.trim()) continue
      conversationParts.push(
        message.role === 'user'
          ? content.trim()
          : `【上文助手回复】\n${content.trim()}`,
      )
    }
  }

  const sections: string[] = [
    '【运行约束】你正在执行纯文本/结构化内容创作任务。严禁调用任何工具、严禁读取或修改本地文件、严禁执行命令或联网检索；不要输出过程说明或开场白，直接输出最终结果正文。',
  ]

  if (systemParts.length > 0) {
    sections.push(`【任务规范】\n${systemParts.join('\n\n')}`)
  }

  if (options.responseFormat?.type === 'json') {
    const schema = options.responseFormat.schema
    const schemaText = schema ? JSON.stringify(schema) : ''
    if (schemaText && schemaText.length <= MAX_INLINE_SCHEMA_CHARS) {
      sections.push(`【输出格式】只输出一个严格符合以下 JSON Schema 的有效 JSON 对象，不要包含 Markdown 代码围栏或任何额外说明文字。\n${schemaText}`)
    } else {
      sections.push('【输出格式】只输出一个严格有效的 JSON 对象，不要包含 Markdown 代码围栏或任何额外说明文字。')
    }
  }

  if (conversationParts.length > 0) {
    sections.push(`【输入数据】\n${conversationParts.join('\n\n')}`)
  }

  return sections.join('\n\n')
}

function toLanguageModelUsage(usage: AgyCliUsage): LanguageModelV3Usage {
  const inputTotal = usage.inputTokens
  const cacheRead = usage.cacheReadTokens
  const noCache = inputTotal !== undefined && cacheRead !== undefined
    ? Math.max(0, inputTotal - cacheRead)
    : inputTotal
  const outputTotal = usage.outputTokens
  const reasoning = usage.thinkingTokens
  const textTokens = outputTotal !== undefined && reasoning !== undefined
    ? Math.max(0, outputTotal - reasoning)
    : outputTotal
  return {
    inputTokens: {
      total: inputTotal,
      noCache,
      cacheRead,
      cacheWrite: undefined,
    },
    outputTokens: {
      total: outputTotal,
      text: textTokens,
      reasoning,
    },
  }
}

function toFinishReason(finishedReason?: string): LanguageModelV3FinishReason {
  const raw = finishedReason || 'stop'
  const normalized = raw.toLowerCase()
  if (normalized.includes('length') || normalized.includes('max_token')) {
    return { unified: 'length', raw }
  }
  if (normalized.includes('safety') || normalized.includes('filter')) {
    return { unified: 'content-filter', raw }
  }
  if (normalized.includes('error')) {
    return { unified: 'error', raw }
  }
  return { unified: 'stop', raw }
}

export function createAgyCliLanguageModel(modelId: string): LanguageModelV3 {
  return {
    specificationVersion: 'v3',
    provider: AGY_CLI_PROVIDER,
    modelId,
    supportedUrls: {},

    async doGenerate(options: LanguageModelV3CallOptions): Promise<LanguageModelV3GenerateResult> {
      const prompt = formatAgyCliPrompt(options)
      const result = await runAgyCliStream({
        model: modelId,
        prompt,
        signal: options.abortSignal,
        timeoutMs: AGY_CLI_TEXT_TIMEOUT_MS,
      })
      return {
        content: [{ type: 'text', text: result.text }],
        finishReason: toFinishReason(result.finishedReason),
        usage: toLanguageModelUsage(result.usage),
        warnings: [],
      }
    },

    async doStream(options: LanguageModelV3CallOptions): Promise<LanguageModelV3StreamResult> {
      const prompt = formatAgyCliPrompt(options)
      const textId = 'agy-text-0'
      const abortController = new AbortController()
      const linkedSignal = options.abortSignal
        ? AbortSignal.any([options.abortSignal, abortController.signal])
        : abortController.signal
      // Structured JSON outputs cannot roll back already-emitted deltas when agy
      // retries internally after a mid-stream EOF; emit the authoritative final text once ready.
      const deferStructuredJson = options.responseFormat?.type === 'json' && options.responseFormat.name !== 'chat_answer'

      const stream = new ReadableStream<LanguageModelV3StreamPart>({
        start(controller) {
          let started = false
          void runAgyCliStream({
            model: modelId,
            prompt,
            signal: linkedSignal,
            timeoutMs: AGY_CLI_TEXT_TIMEOUT_MS,
            ...(deferStructuredJson ? {} : {
              onDelta(delta) {
                if (!started) {
                  started = true
                  controller.enqueue({ type: 'text-start', id: textId })
                }
                controller.enqueue({ type: 'text-delta', id: textId, delta })
              },
            }),
          }).then((result) => {
            if (!started && result.text) {
              started = true
              controller.enqueue({ type: 'text-start', id: textId })
              controller.enqueue({ type: 'text-delta', id: textId, delta: result.text })
            }
            if (started) {
              controller.enqueue({ type: 'text-end', id: textId })
            }
            controller.enqueue({
              type: 'finish',
              finishReason: toFinishReason(result.finishedReason),
              usage: toLanguageModelUsage(result.usage),
            })
            controller.close()
          }).catch((error) => {
            controller.enqueue({ type: 'error', error })
            controller.close()
          })
        },
        cancel() {
          abortController.abort()
        },
      })

      return { stream }
    },
  }
}
