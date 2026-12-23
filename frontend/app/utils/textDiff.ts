export interface DiffSpan {
  text: string
  changed: boolean
}

export interface SideBySideDiffRow {
  key: string
  oldLineNo: number | null
  newLineNo: number | null
  oldKind: 'equal' | 'remove' | 'empty'
  newKind: 'equal' | 'add' | 'empty'
  oldSpans: DiffSpan[]
  newSpans: DiffSpan[]
}

export interface UnifiedDiffRow {
  key: string
  kind: 'equal' | 'remove' | 'add'
  oldLineNo: number | null
  newLineNo: number | null
  spans: DiffSpan[]
}

export interface DiffRenderBlock {
  id: string
  type: 'lines' | 'collapsed'
  collapsedCount: number
  sideRows: SideBySideDiffRow[]
  unifiedRows: UnifiedDiffRow[]
}

export interface DocumentDiffResult {
  identical: boolean
  addedCount: number
  removedCount: number
  blocks: DiffRenderBlock[]
}

type RawOp =
  | { type: 'equal'; oldLine: string; newLine: string; oldNo: number; newNo: number }
  | { type: 'remove'; oldLine: string; oldNo: number }
  | { type: 'add'; newLine: string; newNo: number }

function splitLinesNormalized(text: string): string[] {
  if (!text) return []
  return text.replace(/\r\n/gu, '\n').replace(/\n$/u, '').split('\n')
}

export function computeInlineSpans(oldStr: string, newStr: string): {
  oldSpans: DiffSpan[]
  newSpans: DiffSpan[]
} {
  if (oldStr === newStr) {
    return {
      oldSpans: [{ text: oldStr, changed: false }],
      newSpans: [{ text: newStr, changed: false }],
    }
  }
  const a = Array.from(oldStr)
  const b = Array.from(newStr)
  let prefix = 0
  while (prefix < a.length && prefix < b.length && a[prefix] === b[prefix]) {
    prefix++
  }
  let suffix = 0
  while (
    suffix < a.length - prefix
    && suffix < b.length - prefix
    && a[a.length - 1 - suffix] === b[b.length - 1 - suffix]
  ) {
    suffix++
  }

  const build = (chars: string[]): DiffSpan[] => {
    const pre = chars.slice(0, prefix).join('')
    const mid = chars.slice(prefix, chars.length - suffix).join('')
    const suf = suffix > 0 ? chars.slice(chars.length - suffix).join('') : ''
    const out: DiffSpan[] = []
    if (pre) out.push({ text: pre, changed: false })
    if (mid) out.push({ text: mid, changed: true })
    if (suf) out.push({ text: suf, changed: false })
    return out.length ? out : [{ text: '', changed: false }]
  }

  return { oldSpans: build(a), newSpans: build(b) }
}

function diffLineArrays(oldLines: string[], newLines: string[]): RawOp[] {
  let start = 0
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++
  }
  let oldEnd = oldLines.length - 1
  let newEnd = newLines.length - 1
  while (oldEnd >= start && newEnd >= start && oldLines[oldEnd] === newLines[newEnd]) {
    oldEnd--
    newEnd--
  }

  const ops: RawOp[] = []
  for (let i = 0; i < start; i++) {
    ops.push({ type: 'equal', oldLine: oldLines[i]!, newLine: newLines[i]!, oldNo: i + 1, newNo: i + 1 })
  }

  const midOld = oldLines.slice(start, oldEnd + 1)
  const midNew = newLines.slice(start, newEnd + 1)
  const m = midOld.length
  const n = midNew.length

  if (m > 0 || n > 0) {
    if (m * n <= 240_000) {
      const dp = new Uint16Array((m + 1) * (n + 1))
      const stride = n + 1
      for (let i = m - 1; i >= 0; i--) {
        for (let j = n - 1; j >= 0; j--) {
          dp[i * stride + j] = midOld[i] === midNew[j]
            ? (dp[(i + 1) * stride + j + 1]! + 1)
            : Math.max(dp[(i + 1) * stride + j]!, dp[i * stride + j + 1]!)
        }
      }
      let i = 0
      let j = 0
      while (i < m && j < n) {
        if (midOld[i] === midNew[j]) {
          ops.push({
            type: 'equal',
            oldLine: midOld[i]!,
            newLine: midNew[j]!,
            oldNo: start + i + 1,
            newNo: start + j + 1,
          })
          i++
          j++
        } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + j + 1]!) {
          ops.push({ type: 'remove', oldLine: midOld[i]!, oldNo: start + i + 1 })
          i++
        } else {
          ops.push({ type: 'add', newLine: midNew[j]!, newNo: start + j + 1 })
          j++
        }
      }
      while (i < m) {
        ops.push({ type: 'remove', oldLine: midOld[i]!, oldNo: start + i + 1 })
        i++
      }
      while (j < n) {
        ops.push({ type: 'add', newLine: midNew[j]!, newNo: start + j + 1 })
        j++
      }
    } else {
      for (let i = 0; i < m; i++) ops.push({ type: 'remove', oldLine: midOld[i]!, oldNo: start + i + 1 })
      for (let j = 0; j < n; j++) ops.push({ type: 'add', newLine: midNew[j]!, newNo: start + j + 1 })
    }
  }

  const tailCount = oldLines.length - 1 - oldEnd
  for (let k = 1; k <= tailCount; k++) {
    const oi = oldEnd + k
    const ni = newEnd + k
    ops.push({ type: 'equal', oldLine: oldLines[oi]!, newLine: newLines[ni]!, oldNo: oi + 1, newNo: ni + 1 })
  }
  return ops
}

export function buildDocumentDiff(
  oldText: string,
  newText: string,
  options?: { contextLines?: number; expandAll?: boolean },
): DocumentDiffResult {
  const contextLines = options?.contextLines ?? 3
  const expandAll = Boolean(options?.expandAll)
  const oldLines = splitLinesNormalized(oldText)
  const newLines = splitLinesNormalized(newText)
  const ops = diffLineArrays(oldLines, newLines)

  let addedCount = 0
  let removedCount = 0
  for (const op of ops) {
    if (op.type === 'add') addedCount++
    else if (op.type === 'remove') removedCount++
  }
  if (addedCount === 0 && removedCount === 0) {
    return { identical: true, addedCount: 0, removedCount: 0, blocks: [] }
  }

  // Group into equal runs and change hunks
  const sideAll: Array<{ changed: boolean; side: SideBySideDiffRow; unified: UnifiedDiffRow[] }> = []
  let idx = 0
  while (idx < ops.length) {
    const cur = ops[idx]!
    if (cur.type === 'equal') {
      const span: DiffSpan[] = [{ text: cur.oldLine, changed: false }]
      sideAll.push({
        changed: false,
        side: {
          key: `eq-${cur.oldNo}-${cur.newNo}`,
          oldLineNo: cur.oldNo,
          newLineNo: cur.newNo,
          oldKind: 'equal',
          newKind: 'equal',
          oldSpans: span,
          newSpans: span,
        },
        unified: [{ key: `ueq-${cur.oldNo}-${cur.newNo}`, kind: 'equal', oldLineNo: cur.oldNo, newLineNo: cur.newNo, spans: span }],
      })
      idx++
      continue
    }

    const removes: Array<{ oldLine: string; oldNo: number }> = []
    const adds: Array<{ newLine: string; newNo: number }> = []
    while (idx < ops.length && ops[idx]!.type !== 'equal') {
      const item = ops[idx]!
      if (item.type === 'remove') removes.push(item)
      else if (item.type === 'add') adds.push(item)
      idx++
    }

    const maxLen = Math.max(removes.length, adds.length)
    for (let k = 0; k < maxLen; k++) {
      const rem = removes[k]
      const add = adds[k]
      if (rem && add) {
        const inline = computeInlineSpans(rem.oldLine, add.newLine)
        sideAll.push({
          changed: true,
          side: {
            key: `chg-${rem.oldNo}-${add.newNo}`,
            oldLineNo: rem.oldNo,
            newLineNo: add.newNo,
            oldKind: 'remove',
            newKind: 'add',
            oldSpans: inline.oldSpans,
            newSpans: inline.newSpans,
          },
          unified: [
            { key: `urem-${rem.oldNo}`, kind: 'remove', oldLineNo: rem.oldNo, newLineNo: null, spans: inline.oldSpans },
            { key: `uadd-${add.newNo}`, kind: 'add', oldLineNo: null, newLineNo: add.newNo, spans: inline.newSpans },
          ],
        })
      } else if (rem) {
        const sp: DiffSpan[] = [{ text: rem.oldLine, changed: true }]
        sideAll.push({
          changed: true,
          side: {
            key: `rem-${rem.oldNo}`,
            oldLineNo: rem.oldNo,
            newLineNo: null,
            oldKind: 'remove',
            newKind: 'empty',
            oldSpans: sp,
            newSpans: [],
          },
          unified: [{ key: `urem-${rem.oldNo}`, kind: 'remove', oldLineNo: rem.oldNo, newLineNo: null, spans: sp }],
        })
      } else if (add) {
        const sp: DiffSpan[] = [{ text: add.newLine, changed: true }]
        sideAll.push({
          changed: true,
          side: {
            key: `add-${add.newNo}`,
            oldLineNo: null,
            newLineNo: add.newNo,
            oldKind: 'empty',
            newKind: 'add',
            oldSpans: [],
            newSpans: sp,
          },
          unified: [{ key: `uadd-${add.newNo}`, kind: 'add', oldLineNo: null, newLineNo: add.newNo, spans: sp }],
        })
      }
    }
  }

  const keep = new Uint8Array(sideAll.length)
  if (expandAll) {
    keep.fill(1)
  } else {
    for (let i = 0; i < sideAll.length; i++) {
      if (!sideAll[i]!.changed) continue
      const lo = Math.max(0, i - contextLines)
      const hi = Math.min(sideAll.length - 1, i + contextLines)
      for (let c = lo; c <= hi; c++) keep[c] = 1
    }
  }

  const blocks: DiffRenderBlock[] = []
  let cursor = 0
  while (cursor < sideAll.length) {
    if (keep[cursor]) {
      const sideRows: SideBySideDiffRow[] = []
      const unifiedRows: UnifiedDiffRow[] = []
      const startIdx = cursor
      while (cursor < sideAll.length && keep[cursor]) {
        sideRows.push(sideAll[cursor]!.side)
        unifiedRows.push(...sideAll[cursor]!.unified)
        cursor++
      }
      blocks.push({ id: `lines-${startIdx}`, type: 'lines', collapsedCount: 0, sideRows, unifiedRows })
    } else {
      const startIdx = cursor
      const sideRows: SideBySideDiffRow[] = []
      const unifiedRows: UnifiedDiffRow[] = []
      while (cursor < sideAll.length && !keep[cursor]) {
        sideRows.push(sideAll[cursor]!.side)
        unifiedRows.push(...sideAll[cursor]!.unified)
        cursor++
      }
      if (sideRows.length <= 2) {
        blocks.push({ id: `lines-gap-${startIdx}`, type: 'lines', collapsedCount: 0, sideRows, unifiedRows })
      } else {
        blocks.push({
          id: `fold-${startIdx}`,
          type: 'collapsed',
          collapsedCount: sideRows.length,
          sideRows,
          unifiedRows,
        })
      }
    }
  }

  return { identical: false, addedCount, removedCount, blocks }
}
