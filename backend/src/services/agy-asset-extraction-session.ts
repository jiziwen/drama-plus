import type { LanguageModelV3CallOptions } from '@ai-sdk/provider'
import { formatAgyCliPrompt } from '../agents/agy-cli-model.js'
import { runAgyCliStream } from './agy-cli.js'
import { AGY_MAX_CONTEXT_RATIO } from './agy-workflow-runner.js'
import { AGY_CLI_TEXT_TIMEOUT_MS } from './script-video-text-timeout.js'
import { logTaskProgress } from '../utils/task-logger.js'

export interface AgyAssetExtractionRunnerInput {
  instructions: string
  message: string
  signal: AbortSignal
  responseFormat?: LanguageModelV3CallOptions['responseFormat']
}

export interface AgyWarmAssetRunnerHooks {
  onChunkStart?: (info: { chunkIndex: number; conversationId?: string; isWarmReuse: boolean }) => void
  onLiveUpdate?: (info: {
    conversationId?: string
    usage?: {
      inputTokens?: number
      outputTokens?: number
      thinkingTokens?: number
      cacheReadTokens?: number
      totalTokens?: number
      contextTokens?: number
      contextRatio?: number
    }
  }) => void
  onChunkDone?: (info: {
    chunkIndex: number
    conversationId?: string
    durationSeconds?: number
    usage: {
      inputTokens?: number
      outputTokens?: number
      thinkingTokens?: number
      cacheReadTokens?: number
      totalTokens?: number
      contextTokens?: number
      contextRatio?: number
    }
  }) => void
  onRotate?: (info: { prevConversationId: string; contextPct: number; reason: string }) => void
}

/**
 * Warm-session runner for local Antigravity CLI asset extraction:
 * - Reuses a single `--conversation` across chunks so large extraction templates
 *   and schema instructions hit Prompt Cache instead of being re-sent every chunk.
 * - Automatically rotates to a fresh conversation whenever context occupancy reaches >= 60%.
 */
export function createAgyWarmAssetExtractionRunner(modelId: string, hooks?: AgyWarmAssetRunnerHooks) {
  let activeConversationId: string | undefined
  let lastInstructions = ''
  let lastContextRatio = 0
  let chunkIndex = 0

  return async ({ instructions, message, signal, responseFormat }: AgyAssetExtractionRunnerInput): Promise<string> => {
    const timeout = AbortSignal.timeout(AGY_CLI_TEXT_TIMEOUT_MS)
    const controller = new AbortController()
    const deadline = AbortSignal.any([signal, timeout, controller.signal])
    chunkIndex++

    try {
      // Rotate if context reached 60% cap or if system instructions changed
      if (activeConversationId && (lastContextRatio >= AGY_MAX_CONTEXT_RATIO || instructions !== lastInstructions)) {
        const reason = instructions !== lastInstructions ? 'instructions-changed' : 'context-60pct-cap'
        const contextPct = Math.round(lastContextRatio * 100)
        logTaskProgress('AgyCLI', 'asset-extraction-rotate', {
          model: modelId,
          prevConversationId: activeConversationId.slice(0, 8),
          contextPct,
          reason,
        })
        hooks?.onRotate?.({ prevConversationId: activeConversationId, contextPct, reason })
        activeConversationId = undefined
        lastContextRatio = 0
      }

      const isWarmReuse = Boolean(activeConversationId)
      const chunkStartMs = Date.now()
      hooks?.onChunkStart?.({ chunkIndex, conversationId: activeConversationId, isWarmReuse })
      const prompt = isWarmReuse
        ? [
            '【续接增量提取】沿用本会话已加载的资产提取规范、自定义模板与输出 JSON Schema。',
            '严禁调用任何工具、严禁输出 Markdown 代码围栏或任何解释文字，只返回单个严格有效的 JSON 对象。',
            '',
            '【新增输入数据】',
            message.trim(),
          ].join('\n')
        : formatAgyCliPrompt({
            prompt: [
              { role: 'system', content: instructions },
              { role: 'user', content: [{ type: 'text', text: message }] },
            ],
            ...(responseFormat ? { responseFormat } : {}),
          })

      let result
      try {
        result = await runAgyCliStream({
          model: modelId,
          prompt,
          conversationId: activeConversationId,
          signal: deadline,
          timeoutMs: AGY_CLI_TEXT_TIMEOUT_MS,
          onInit(cid) {
            activeConversationId = cid
            hooks?.onLiveUpdate?.({ conversationId: cid })
          },
          onUsage(usage) {
            if (typeof usage.contextRatio === 'number') lastContextRatio = usage.contextRatio
            hooks?.onLiveUpdate?.({ conversationId: activeConversationId, usage })
          },
        })
      } catch (err) {
        // If warm resume failed unexpectedly (not aborted), fall back once to a fresh conversation
        if (isWarmReuse && !signal.aborted && !timeout.aborted) {
          activeConversationId = undefined
          lastContextRatio = 0
          const freshPrompt = formatAgyCliPrompt({
            prompt: [
              { role: 'system', content: instructions },
              { role: 'user', content: [{ type: 'text', text: message }] },
            ],
            ...(responseFormat ? { responseFormat } : {}),
          })
          result = await runAgyCliStream({
            model: modelId,
            prompt: freshPrompt,
            signal: deadline,
            timeoutMs: AGY_CLI_TEXT_TIMEOUT_MS,
          })
        } else {
          throw err
        }
      }

      deadline.throwIfAborted()
      const finish = (result.finishedReason || 'stop').toLowerCase()
      if (finish.includes('length') || finish.includes('max_token')) {
        throw new Error('文字模型的输出空间不足，未取得完整的资产清单。')
      }
      if (finish.includes('safety') || finish.includes('filter')) {
        throw new Error('文字模型服务中断了资产清单的输出，请检查剧本或模型设置。')
      }
      if (!result.text.trim()) {
        throw new Error('文字模型未返回资产清单正文。')
      }

      activeConversationId = result.conversationId || activeConversationId
      lastInstructions = instructions
      if (typeof result.usage.contextRatio === 'number') {
        lastContextRatio = result.usage.contextRatio
      }
      hooks?.onChunkDone?.({
        chunkIndex,
        conversationId: activeConversationId,
        durationSeconds: (Date.now() - chunkStartMs) / 1000,
        usage: result.usage,
      })
      return result.text
    } catch (error) {
      controller.abort()
      signal.throwIfAborted()
      timeout.throwIfAborted()
      throw error
    }
  }
}
