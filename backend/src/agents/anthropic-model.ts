import { createAnthropic } from '@ai-sdk/anthropic'
import { claudeMessagesBaseUrl, claudeMessagesHeaders, claudeMessagesMaxTokens } from '../services/claude-messages.js'

type Model = ReturnType<ReturnType<typeof createAnthropic>>
type CallOptions = Parameters<Model['doGenerate']>[0]
type StreamResult = Awaited<ReturnType<Model['doStream']>>
type StreamPart = StreamResult['stream'] extends ReadableStream<infer Part> ? Part : never

function isCompleteJson(text: string) {
  try {
    JSON.parse(text)
    return true
  } catch {
    return false
  }
}

function withNativeTermination(result: StreamResult, options: CallOptions): StreamResult {
  let messageStopped = false
  let hasText = false
  let hasTool = false
  const jsonDeltas: string[] = []
  const expectJson = options.responseFormat?.type === 'json'
  return {
    ...result,
    stream: result.stream.pipeThrough(new TransformStream<StreamPart, StreamPart>({
      transform(part, controller) {
        if (part.type === 'raw') {
          const event = part.rawValue
          if (event && typeof event === 'object' && 'type' in event) {
            if (event.type === 'message_start' && messageStopped) {
              messageStopped = false
              hasText = false
              hasTool = false
              jsonDeltas.length = 0
            } else if (event.type === 'message_stop') messageStopped = true
          }
          if (options.includeRawChunks) controller.enqueue(part)
          return
        }
        if (part.type === 'text-delta') {
          hasText ||= part.delta.trim().length > 0
          if (expectJson) jsonDeltas.push(part.delta)
        }
        if (part.type === 'tool-call') hasTool ||= isCompleteJson(part.input)
        if (part.type === 'finish') {
          let finishReason = part.finishReason
          // The SDK can emit a finish on EOF, after a stop_reason but before
          // the final Messages event. Keep that case resumable.
          if (!messageStopped && finishReason.unified !== 'error') {
            finishReason = { ...finishReason, unified: 'other' }
          } else if (messageStopped && finishReason.unified === 'other' && !finishReason.raw) {
            // Some gateways only send message_stop. A complete delivery is
            // still usable in that case.
            if (hasTool) finishReason = { ...finishReason, unified: 'tool-calls' }
            else if (hasText && (!expectJson || isCompleteJson(jsonDeltas.join('')))) {
              finishReason = { ...finishReason, unified: 'stop' }
            }
          }
          controller.enqueue({ ...part, finishReason })
        } else controller.enqueue(part)
      },
    })),
  }
}

export function createClaudeMessagesModel(options: {
  model: string
  baseUrl: string
  apiKey: string
  providerMaxOutputTokens?: number
  fetch?: typeof fetch
}): Model {
  const baseURL = claudeMessagesBaseUrl(options.baseUrl)
  const auth = 'x-api-key' in claudeMessagesHeaders(baseURL, options.apiKey)
    ? { apiKey: options.apiKey }
    : { authToken: options.apiKey }
  const model = createAnthropic({ baseURL, ...auth, fetch: options.fetch })(options.model)
  const maxTokens = Math.min(claudeMessagesMaxTokens(options.model), options.providerMaxOutputTokens ?? Infinity)
  const nativeOptions = (call: CallOptions): CallOptions => {
    const { temperature, topP, topK, frequencyPenalty, presencePenalty, seed, ...rest } = call
    return {
      ...rest,
      maxOutputTokens: Math.min(call.maxOutputTokens ?? maxTokens, maxTokens),
      providerOptions: {
        ...call.providerOptions,
        anthropic: { ...call.providerOptions?.anthropic, structuredOutputMode: 'outputFormat' },
      },
    }
  }
  return {
    specificationVersion: model.specificationVersion,
    provider: model.provider,
    modelId: model.modelId,
    supportedUrls: model.supportedUrls,
    doGenerate: call => model.doGenerate(nativeOptions(call)),
    async doStream(call) {
      const result = await model.doStream({ ...nativeOptions(call), includeRawChunks: true })
      return withNativeTermination(result, call)
    },
  }
}
