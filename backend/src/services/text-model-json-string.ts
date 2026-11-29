const stringPrefix = /^(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))+/u
const whitespace = '[ \\t\\r\\n]*'
const openingFence = `(?:\\x60{3}(?:[Jj][Ss][Oo][Nn])?${whitespace})?`

/** Emit only the first property’s string value and retain the complete JSON for final validation. */
export class TextModelJsonStringStream {
  private readonly fieldPrefix: RegExp
  private readonly chunks: string[] = []
  private pending = ''
  private started = false
  private closed = false
  private highSurrogate = ''

  constructor(field: string) {
    const property = JSON.stringify(field).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
    this.fieldPrefix = new RegExp(`^${whitespace}${openingFence}\\{${whitespace}${property}${whitespace}:${whitespace}"`, 'u')
  }

  append(fragment: string): string {
    this.chunks.push(fragment)
    if (this.closed) return ''
    this.pending += fragment
    if (!this.started) {
      const prefix = this.fieldPrefix.exec(this.pending)
      if (!prefix) return ''
      this.pending = this.pending.slice(prefix[0].length)
      this.started = true
    }

    const encoded = stringPrefix.exec(this.pending)?.[0] ?? ''
    this.pending = this.pending.slice(encoded.length)
    this.closed = this.pending.startsWith('"')
    const decoded: string = encoded ? JSON.parse(`"${encoded}"`) : ''
    let text = this.highSurrogate + decoded
    this.highSurrogate = ''
    if (!this.closed && /[\ud800-\udbff]$/u.test(text)) {
      this.highSurrogate = text.slice(-1)
      text = text.slice(0, -1)
    }
    if (this.closed) this.pending = ''
    return text
  }

  get json(): string {
    return this.chunks.join('')
  }
}
