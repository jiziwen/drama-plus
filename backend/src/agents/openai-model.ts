import type { OpenAIProvider } from '@ai-sdk/openai'

/** Official OpenAI agents use Responses, including tool results and reasoning items.
 * Compatible third-party endpoints retain Chat Completions support.
 */
export function selectAgentOpenAIModel(provider: OpenAIProvider, model: string, baseURL: string): ReturnType<OpenAIProvider['chat']> {
  let official = false
  try { official = new URL(baseURL).hostname === 'api.openai.com' } catch { /* compatible endpoint */ }
  return official ? provider.responses(model) : provider.chat(model)
}

/** The SDK omits `stream` for JSON generation and sets it explicitly for chat streaming. */
export function withExplicitOpenAIStream(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    if (typeof init?.body !== 'string') return base(input, init)
    const body = JSON.parse(init.body)
    if (body.stream !== undefined) return base(input, init)
    return base(input, { ...init, body: JSON.stringify({ ...body, stream: false }) })
  }
}

export function requires302JsonObject(model: string) {
  return /^(?:(?:deepseek[/:.])?deepseek-|gemini-3\.8-flash$)/iu.test(model)
}

/** These 302 routes can return JSON objects even when the json_schema parameter
 * fails or yields a service tool call. Callers still validate the original schema. */
export function adapt302JsonObjectFetch(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    if (typeof init?.body !== 'string') return base(input, init)
    const body = JSON.parse(init.body)
    const format = body.response_format
    if (format?.type !== 'json_schema' || !format.json_schema?.schema || !Array.isArray(body.messages))
      return base(input, init)
    const schemaInstruction = '输出必须是符合以下 JSON Schema 的单个 JSON 对象。不要输出代码块。\n' +
      JSON.stringify(format.json_schema.schema)
    const instructions = body.messages.find((message: { role: string; content?: unknown }) => (message.role === 'system' || message.role === 'developer') &&
      typeof message.content === 'string')
    if (instructions) instructions.content += '\n\n' + schemaInstruction
    else body.messages.unshift({ role: 'system', content: schemaInstruction })
    body.response_format = { type: 'json_object' }
    return base(input, { ...init, body: JSON.stringify(body) })
  }
}

/** Older SDK releases do not recognize GPT-6 reasoning capabilities yet. */
export function adaptOfficialOpenAIFetch(base: typeof fetch): typeof fetch {
  return async (input, init) => {
    if (typeof init?.body === 'string') {
      const body = JSON.parse(init.body)
      if (/^gpt-6(?:[.-]|$)/i.test(body.model || '')) {
        delete body.temperature
        delete body.top_p
        init = { ...init, body: JSON.stringify(body) }
      }
    }
    return base(input, init)
  }
}

export function isAicostHost(baseURL: string) {
  const host = URL.parse(baseURL)?.hostname
  return host === 'aicost.me' || host === 'www.aicost.me'
}

export function isHaiku55(model: unknown) {
  return typeof model === 'string' && /^(?:anthropic[./])?claude-haiku-5[.-]5$/i.test(model)
}
