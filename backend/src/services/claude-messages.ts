export function isClaudeModel(model?: string) {
  return typeof model === 'string' && /^(?:anthropic[./:])?claude-/iu.test(model.trim())
}

export function claudeMessagesBaseUrl(baseUrl: string) {
  const url = new URL(baseUrl)
  const basePath = url.pathname.replace(/\/+$/u, '').replace(/\/(?:messages|chat\/completions|responses)$/u, '')
  url.pathname = basePath.endsWith('/v1') ? basePath : basePath + '/v1'
  url.search = ''
  url.hash = ''
  return url.toString()
}

export function claudeMessagesHeaders(baseUrl: string, apiKey?: string): Record<string, string> {
  const headers: Record<string, string> = { 'anthropic-version': '2023-06-01' }
  if (apiKey) {
    if (new URL(baseUrl).hostname === 'api.anthropic.com') headers['x-api-key'] = apiKey
    else headers.Authorization = `Bearer ${apiKey}`
  }
  return headers
}

export function claudeMessagesMaxTokens(model: string) {
  const name = model.trim().toLowerCase().replace(/^anthropic[./:]/u, '').replaceAll('.', '-')
  if (/^claude-haiku-5-5(?:-|$)/u.test(name)) return 125_000
  if (/^claude-3-(?:opus|sonnet|haiku)(?:-|$)/u.test(name)) return 4_096
  if (/^claude-3-5-/u.test(name)) return 8_192
  if (/^claude-opus-4(?:-1)?(?:$|-(?:\d{8}|latest|thinking)(?:-|$))/u.test(name)) return 32_000
  return 32_768
}
