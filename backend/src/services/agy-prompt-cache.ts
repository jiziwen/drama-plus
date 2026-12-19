import fs from 'node:fs'
import path from 'node:path'
import { classifySkillReferences } from './agy-workflow-script-utils.js'
import type { AgyWorkflowSkill } from './agy-workflow-skills.js'

export interface StaticPrefixDoc {
  title: string
  filePath: string
  maxBytes?: number
}

export interface BuiltSharedPrefix {
  text: string
  inlinedFiles: string[]
  deferredPaths: string[]
  onDemandRefs: string[]
  totalBytes: number
}

const DEFAULT_MAX_PREFIX_BYTES = 160_000

/**
 * Build a byte-identical static cache prefix shared by every concurrent / rotated sub-agent.
 * Placing invariant skill specs + references + project registries at the very top of the prompt
 * enables cross-session implicit prefix caching and eliminates redundant initial read_file turns.
 */
export function buildSharedSkillPrefix(options: {
  headerLines: string[]
  skill: AgyWorkflowSkill
  extraDocs?: StaticPrefixDoc[]
  maxTotalBytes?: number
}): BuiltSharedPrefix {
  const maxTotalBytes = options.maxTotalBytes ?? DEFAULT_MAX_PREFIX_BYTES
  const { coreRefs, onDemandRefs } = classifySkillReferences(options.skill)

  const sections: string[] = [options.headerLines.join('\n').trim()]
  let usedBytes = Buffer.byteLength(sections[0]!, 'utf8')
  const inlinedFiles: string[] = []
  const deferredPaths: string[] = []

  const candidates: StaticPrefixDoc[] = [
    { title: `项目 Skill（${path.basename(options.skill.skillMdPath)}）`, filePath: options.skill.skillMdPath },
    ...coreRefs
      .slice()
      .sort((a, b) => a.localeCompare(b))
      .map(filePath => ({
        title: `核心参考规范（${path.basename(filePath)}）`,
        filePath,
      })),
    ...(options.extraDocs ?? []),
  ]

  for (const doc of candidates) {
    if (!doc.filePath || !fs.existsSync(doc.filePath)) continue
    try {
      const content = fs.readFileSync(doc.filePath, 'utf8').trim()
      if (!content) continue
      const block = `\n\n=== ${doc.title} ===\n${content}`
      const blockBytes = Buffer.byteLength(block, 'utf8')
      const docLimit = doc.maxBytes ?? maxTotalBytes
      if (blockBytes <= docLimit && usedBytes + blockBytes <= maxTotalBytes) {
        sections.push(block)
        usedBytes += blockBytes
        inlinedFiles.push(path.basename(doc.filePath))
      } else {
        deferredPaths.push(doc.filePath)
      }
    } catch {
      deferredPaths.push(doc.filePath)
    }
  }

  if (deferredPaths.length > 0 || onDemandRefs.length > 0) {
    const tail: string[] = ['\n\n=== 补充文件索引（未内联，仅在需要时按需查阅）===']
    for (const p of deferredPaths) tail.push(`- 必读补充文件：\`${p}\``)
    for (const p of onDemandRefs) tail.push(`- 超长参考手册（仅遇疑难边界按需检索，勿全文通读）：\`${p}\``)
    const tailBlock = tail.join('\n')
    sections.push(tailBlock)
    usedBytes += Buffer.byteLength(tailBlock, 'utf8')
  }

  sections.push('\n\n=== 以上为全剧公共只读规范与资料（已完整内联，无需再调用 read_file 重读上述内联文档）===')
  const text = sections.join('')
  return {
    text,
    inlinedFiles,
    deferredPaths,
    onDemandRefs,
    totalBytes: Buffer.byteLength(text, 'utf8'),
  }
}

export interface CacheWarmupGate {
  waitForWarmup: (workerIndex: number) => Promise<void>
  markWarm: () => void
}

/**
 * Stagger concurrent cold-start sub-agents so worker #0 writes the shared static prefix
 * into the model's cross-session implicit prompt cache before workers #1..N fire.
 */
export function createCacheWarmupGate(signal?: AbortSignal, fallbackMs = 8_000): CacheWarmupGate {
  let warmed = false
  const waiters: Array<() => void> = []

  const markWarm = () => {
    if (warmed) return
    warmed = true
    while (waiters.length > 0) {
      waiters.shift()?.()
    }
  }

  const waitForWarmup = (workerIndex: number): Promise<void> => {
    if (workerIndex <= 0 || warmed) return Promise.resolve()
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(new Error('任务已取消'))
      let settled = false
      const done = (err?: Error) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        if (err) reject(err)
        else resolve()
      }
      const onAbort = () => done(new Error('任务已取消'))
      const timer = setTimeout(() => done(), fallbackMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      waiters.push(() => done())
    })
  }

  return { waitForWarmup, markWarm }
}

/**
 * Partition items into balanced worker slots based on concurrency rather than tiny fixed chunks,
 * maximizing warm-session reuse up to the 60% context rotation threshold.
 */
export function partitionByWorkerSlots<T>(items: T[], maxConcurrency: number, minItemsPerWorker = 6): T[][] {
  if (items.length <= 3 || maxConcurrency <= 1) return items.length ? [items] : []
  const slotCount = Math.max(1, Math.min(maxConcurrency, Math.ceil(items.length / minItemsPerWorker)))
  if (slotCount === 1) return [items]
  const baseSize = Math.floor(items.length / slotCount)
  const remainder = items.length % slotCount
  const result: T[][] = []
  let offset = 0
  for (let i = 0; i < slotCount; i++) {
    const size = baseSize + (i < remainder ? 1 : 0)
    if (size > 0) {
      result.push(items.slice(offset, offset + size))
      offset += size
    }
  }
  return result
}
