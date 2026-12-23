export interface ReadableDocMeta {
  name?: string
  title?: string
  summary?: string
  category?: string
  description?: string
}

export type ReadableDocSection =
  | { type: 'heading'; level: 1 | 2 | 3; text: string }
  | { type: 'callout'; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; items: string[] }
  | { type: 'paragraph'; text: string }

export function parseReadableMarkdownDoc(raw: string): {
  frontmatter: string
  meta: ReadableDocMeta
  sections: ReadableDocSection[]
} {
  const normalized = (raw || '').replace(/\r\n/gu, '\n')
  const meta: ReadableDocMeta = {}
  let frontmatter = ''
  let body = normalized

  const fm = normalized.match(/^---[ \t]*\n([\s\S]*?)\n---[ \t]*(?:\n|$)/u)
  if (fm) {
    frontmatter = fm[0].trimEnd()
    const fmText = fm[1]!
    body = normalized.slice(fm[0].length)
    const pick = (key: string) => {
      const multi = fmText.match(new RegExp(`^${key}:\\s*>-?\\s*\\n((?:[ \\t]+.+\\n?)+)`, 'mu'))
      if (multi) {
        return multi[1]!.split('\n').map(s => s.trim()).filter(Boolean).join(' ')
      }
      const single = fmText.match(new RegExp(`^${key}:\\s*(.+)$`, 'mu'))
      if (!single) return undefined
      return single[1]!.trim().replace(/^['"]|['"]$/gu, '')
    }
    meta.name = pick('name')
    meta.title = pick('title')
    meta.summary = pick('summary')
    meta.category = pick('category')
    meta.description = pick('description')
  }

  const lines = body.split('\n')
  const sections: ReadableDocSection[] = []
  let i = 0

  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()
    if (!trimmed) {
      i++
      continue
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim()
      const buf: string[] = []
      i++
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        buf.push(lines[i]!)
        i++
      }
      if (i < lines.length) i++
      sections.push({ type: 'code', lang, code: buf.join('\n') })
      continue
    }

    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/u)
    if (hMatch) {
      const level = Math.min(3, hMatch[1]!.length) as 1 | 2 | 3
      sections.push({ type: 'heading', level, text: hMatch[2]!.trim() })
      i++
      continue
    }

    if (trimmed.startsWith('>')) {
      const buf: string[] = []
      while (i < lines.length && lines[i]!.trim().startsWith('>')) {
        buf.push(lines[i]!.trim().replace(/^>\s?/u, ''))
        i++
      }
      sections.push({ type: 'callout', text: buf.join('\n') })
      continue
    }

    if (/^(?:[-*+]|\d+\.)\s+/u.test(trimmed)) {
      const items: string[] = []
      while (i < lines.length && /^(?:[-*+]|\d+\.)\s+/u.test(lines[i]!.trim())) {
        items.push(lines[i]!.trim().replace(/^(?:[-*+]|\d+\.)\s+/u, ''))
        i++
      }
      sections.push({ type: 'list', items })
      continue
    }

    const pBuf: string[] = []
    while (
      i < lines.length
      && lines[i]!.trim()
      && !lines[i]!.trim().startsWith('```')
      && !lines[i]!.trim().startsWith('#')
      && !lines[i]!.trim().startsWith('>')
      && !/^(?:[-*+]|\d+\.)\s+/u.test(lines[i]!.trim())
    ) {
      pBuf.push(lines[i]!.trim())
      i++
    }
    if (pBuf.length) {
      sections.push({ type: 'paragraph', text: pBuf.join('\n') })
    } else {
      i++
    }
  }

  return { frontmatter, meta, sections }
}
