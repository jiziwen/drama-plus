import type { Agent, AgentExecutionOptionsBase } from '@mastra/core/agent'
import type { FullOutput } from '@mastra/core/stream'
import { z } from 'zod'

const answerSchema = z.object({ answer: z.string() })
type Answer = z.infer<typeof answerSchema>

function hasSaveReceipt(result: FullOutput<Answer>) {
  return result.toolResults?.some(({ payload }) => {
    const receipt = payload.result
    if (payload.isError || !receipt || typeof receipt !== 'object' || 'error' in receipt) return false
    if ('saved' in receipt) return receipt.saved === true
    if (payload.toolName === 'save_script') return 'word_count' in receipt && Number(receipt.word_count) > 0
    if (payload.toolName === 'save_storyboards') return 'count' in receipt && Number(receipt.count) > 0
    return payload.toolName.startsWith('save_dedup_') && 'created' in receipt && typeof receipt.created === 'number'
  })
}

export async function generateStructuredAgent(
  agent: Pick<Agent, 'generate'>,
  messages: Parameters<Agent['generate']>[0],
  options: AgentExecutionOptionsBase<Answer>,
): Promise<FullOutput<Answer>> {
  const result = await agent.generate<Answer>(messages, {
    ...options,
    system: '按本轮要求执行必要的工具操作，最后用 JSON 对象的 answer 字段交付原本应返回的文字。',
    providerOptions: { ...options.providerOptions, openai: { ...options.providerOptions?.openai, strictJsonSchema: false } },
    structuredOutput: { schema: answerSchema, jsonPromptInjection: false, errorStrategy: 'strict' },
  }).catch((error: unknown) => {
    if (error instanceof Error && 'id' in error && error.id === 'STRUCTURED_OUTPUT_TRUNCATED') {
      throw new Error('文字模型的结构化回复被截断，请重试。', { cause: error })
    }
    throw error
  })
  options.abortSignal?.throwIfAborted()
  if (result.finishReason === 'length') {
    throw new Error('文字模型的结构化回复被截断，请重试。', { cause: result.error })
  }
  if (result.error) throw result.error
  const output = answerSchema.safeParse(result.object)
  if (result.finishReason !== 'stop' || !output.success) {
    throw new Error('文字模型未返回完整的结构化回复，请重试。')
  }
  const text = output.data.answer.trim() ? output.data.answer : hasSaveReceipt(result) ? '已保存。' : ''
  if (!text) throw new Error('文字模型未返回完整的结构化回复，请重试。')
  return { ...result, text }
}
