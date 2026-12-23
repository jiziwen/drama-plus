import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { DramaSkillError, type DramaSkillBackupPayload } from './drama-skill-tuning.js'

const HISTORY_FILE = '.history.json'
const LEGACY_BACKUP_FILE = '.backup.json'
const BATCH_MERGE_WINDOW_MS = 1800

export interface DramaSkillHistoryState {
  baselineAt: string
  baselineFiles: Record<string, string>
  lastObservedAt: string
  lastObservedFiles: Record<string, string>
  previousAt: string | null
  previousFiles: Record<string, string | null>
}

export interface DramaSkillHistorySummary {
  revisionHash: string
  lastModifiedAt: string | null
  recentChangedFiles: string[]
  baselineChangedFiles: string[]
  hasUndo: boolean
  hasBaselineDiff: boolean
}

export interface DramaSkillSubfileWithHistory {
  path: string
  content: string
  previousContent: string
  baselineContent: string
  hasRecentDiff: boolean
  hasBaselineDiff: boolean
  lastModifiedAt: string | null
}

function sortRelFiles(files: Iterable<string>): string[] {
  return [...files].sort((a, b) => {
    if (a === 'TUNING.md') return -1
    if (b === 'TUNING.md') return 1
    if (a === 'SKILL.md') return -1
    if (b === 'SKILL.md') return 1
    return a.localeCompare(b)
  })
}

function computeRevisionHash(filesMap: Record<string, string>): string {
  const hash = crypto.createHash('sha256')
  for (const rel of Object.keys(filesMap).sort()) {
    hash.update(rel)
    hash.update('\0')
    hash.update(filesMap[rel]!)
    hash.update('\0')
  }
  return hash.digest('hex').slice(0, 16)
}

async function readCurrentFilesMap(
  skillDir: string,
  editableFiles: readonly string[],
): Promise<Record<string, string>> {
  const map: Record<string, string> = {}
  for (const rel of editableFiles) {
    const text = await fs.readFile(path.join(skillDir, rel), 'utf8').catch(() => null)
    if (text !== null) map[rel] = text
  }
  return map
}

async function readHistoryState(skillDir: string): Promise<DramaSkillHistoryState | null> {
  const raw = await fs.readFile(path.join(skillDir, HISTORY_FILE), 'utf8').catch(() => null)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as DramaSkillHistoryState
    if (parsed && typeof parsed === 'object' && parsed.baselineFiles && parsed.lastObservedFiles) {
      return {
        baselineAt: parsed.baselineAt || new Date().toISOString(),
        baselineFiles: parsed.baselineFiles || {},
        lastObservedAt: parsed.lastObservedAt || new Date().toISOString(),
        lastObservedFiles: parsed.lastObservedFiles || {},
        previousAt: parsed.previousAt || null,
        previousFiles: parsed.previousFiles || {},
      }
    }
  } catch {
    // rebuild below
  }
  return null
}

async function writeHistoryState(skillDir: string, state: DramaSkillHistoryState): Promise<void> {
  await fs.writeFile(path.join(skillDir, HISTORY_FILE), `${JSON.stringify(state, null, 2)}\n`, 'utf8')
}

async function readLegacyBackup(skillDir: string): Promise<DramaSkillBackupPayload | null> {
  const raw = await fs.readFile(path.join(skillDir, LEGACY_BACKUP_FILE), 'utf8').catch(() => null)
  if (!raw) return null
  try {
    return JSON.parse(raw) as DramaSkillBackupPayload
  } catch {
    return null
  }
}

export async function syncAndInspectSkillHistory(
  skillDir: string,
  editableFiles: readonly string[],
): Promise<DramaSkillHistorySummary> {
  const currentFiles = await readCurrentFilesMap(skillDir, editableFiles)
  const revisionHash = computeRevisionHash(currentFiles)
  const nowIso = new Date().toISOString()

  let state = await readHistoryState(skillDir)
  const legacyBackup = await readLegacyBackup(skillDir)

  if (!state) {
    const baselineFiles: Record<string, string> = { ...currentFiles }
    let previousAt: string | null = null
    let previousFiles: Record<string, string | null> = {}

    if (legacyBackup?.files && Object.keys(legacyBackup.files).length > 0) {
      previousAt = legacyBackup.savedAt || nowIso
      previousFiles = { ...legacyBackup.files }
      for (const [rel, val] of Object.entries(legacyBackup.files)) {
        if (val === null) delete baselineFiles[rel]
        else baselineFiles[rel] = val
      }
    }

    state = {
      baselineAt: nowIso,
      baselineFiles,
      lastObservedAt: nowIso,
      lastObservedFiles: { ...currentFiles },
      previousAt,
      previousFiles,
    }
    await writeHistoryState(skillDir, state)
  } else {
    const allKeys = new Set([...Object.keys(currentFiles), ...Object.keys(state.lastObservedFiles)])
    const diffRels: string[] = []
    for (const rel of allKeys) {
      if ((currentFiles[rel] ?? null) !== (state.lastObservedFiles[rel] ?? null)) {
        diffRels.push(rel)
      }
    }

    if (diffRels.length > 0) {
      const nowMs = Date.now()
      const prevMs = state.previousAt ? Date.parse(state.previousAt) : 0
      const mergeIntoCurrentBatch = prevMs > 0 && nowMs - prevMs <= BATCH_MERGE_WINDOW_MS

      const nextPrevious: Record<string, string | null> = mergeIntoCurrentBatch
        ? { ...state.previousFiles }
        : {}

      for (const rel of diffRels) {
        if (!Object.prototype.hasOwnProperty.call(nextPrevious, rel)) {
          nextPrevious[rel] = state.lastObservedFiles[rel] ?? null
        }
        if ((currentFiles[rel] ?? null) === (nextPrevious[rel] ?? null)) {
          delete nextPrevious[rel]
        }
      }

      const hasRemainingPrev = Object.keys(nextPrevious).length > 0
      state = {
        ...state,
        lastObservedAt: new Date(nowMs).toISOString(),
        lastObservedFiles: { ...currentFiles },
        previousAt: hasRemainingPrev ? new Date(nowMs).toISOString() : null,
        previousFiles: nextPrevious,
      }
      await writeHistoryState(skillDir, state)
    } else if (legacyBackup?.files && Object.keys(state.previousFiles).length === 0) {
      state = {
        ...state,
        previousAt: legacyBackup.savedAt || nowIso,
        previousFiles: { ...legacyBackup.files },
      }
      await writeHistoryState(skillDir, state)
    }
  }

  const recentChangedFiles = sortRelFiles(
    Object.keys(state.previousFiles).filter(
      rel => (currentFiles[rel] ?? null) !== (state!.previousFiles[rel] ?? null),
    ),
  )

  const baselineKeys = new Set([...Object.keys(currentFiles), ...Object.keys(state.baselineFiles)])
  const baselineChangedFiles = sortRelFiles(
    [...baselineKeys].filter(
      rel => (currentFiles[rel] ?? null) !== (state!.baselineFiles[rel] ?? null),
    ),
  )

  return {
    revisionHash,
    lastModifiedAt: state.previousAt,
    recentChangedFiles,
    baselineChangedFiles,
    hasUndo: recentChangedFiles.length > 0 || Boolean(legacyBackup),
    hasBaselineDiff: baselineChangedFiles.length > 0,
  }
}

export async function seedCopiedSkillBaseline(
  srcDir: string,
  destDir: string,
  srcEditableFiles: readonly string[],
  destEditableFiles: readonly string[],
): Promise<void> {
  const srcState = await readHistoryState(srcDir)
  const baselineFiles = srcState?.baselineFiles ?? await readCurrentFilesMap(srcDir, srcEditableFiles)
  const destFiles = await readCurrentFilesMap(destDir, destEditableFiles)
  const nowIso = new Date().toISOString()
  await writeHistoryState(destDir, {
    baselineAt: nowIso,
    baselineFiles: { ...baselineFiles },
    lastObservedAt: nowIso,
    lastObservedFiles: destFiles,
    previousAt: null,
    previousFiles: {},
  })
}

export async function readSkillSubfileHistoryDetail(
  skillDir: string,
  editableFiles: readonly string[],
  normalizedPath: string,
  currentContent: string,
): Promise<DramaSkillSubfileWithHistory> {
  await syncAndInspectSkillHistory(skillDir, editableFiles)
  const state = await readHistoryState(skillDir)
  const hasPrevKey = Boolean(state && Object.prototype.hasOwnProperty.call(state.previousFiles, normalizedPath))
  const previousContent = hasPrevKey ? (state!.previousFiles[normalizedPath] ?? '') : currentContent
  const baselineContent = state?.baselineFiles?.[normalizedPath] ?? ''
  return {
    path: normalizedPath,
    content: currentContent,
    previousContent,
    baselineContent,
    hasRecentDiff: hasPrevKey && previousContent !== currentContent,
    hasBaselineDiff: baselineContent !== currentContent,
    lastModifiedAt: state?.previousAt ?? null,
  }
}

export async function undoSkillRecentChanges(
  skillDir: string,
  editableFiles: readonly string[],
): Promise<void> {
  await syncAndInspectSkillHistory(skillDir, editableFiles)
  const state = await readHistoryState(skillDir)
  const entries = Object.entries(state?.previousFiles ?? {})
  if (!entries.length) {
    throw new DramaSkillError('当前没有可撤回的上次改动', 400)
  }

  const nextObserved = { ...(state?.lastObservedFiles ?? {}) }
  for (const [rel, prevVal] of entries) {
    const safeRel = path.posix.normalize(rel.replace(/\\/gu, '/'))
    if (!safeRel || safeRel.startsWith('..') || path.posix.isAbsolute(safeRel)) continue
    const abs = path.join(skillDir, safeRel)
    if (prevVal === null) {
      await fs.rm(abs, { force: true })
      delete nextObserved[safeRel]
    } else {
      await fs.mkdir(path.dirname(abs), { recursive: true })
      await fs.writeFile(abs, prevVal, 'utf8')
      nextObserved[safeRel] = prevVal
    }
  }

  await fs.rm(path.join(skillDir, LEGACY_BACKUP_FILE), { force: true })
  if (state) {
    await writeHistoryState(skillDir, {
      ...state,
      lastObservedAt: new Date().toISOString(),
      lastObservedFiles: nextObserved,
      previousAt: null,
      previousFiles: {},
    })
  }
}

export async function resetSkillToBaseline(
  skillDir: string,
  editableFiles: readonly string[],
): Promise<void> {
  await syncAndInspectSkillHistory(skillDir, editableFiles)
  const state = await readHistoryState(skillDir)
  if (!state) return

  const baselineSet = new Set(Object.keys(state.baselineFiles))
  for (const rel of editableFiles) {
    if (!baselineSet.has(rel)) {
      await fs.rm(path.join(skillDir, rel), { force: true })
    }
  }
  for (const [rel, baseContent] of Object.entries(state.baselineFiles)) {
    const safeRel = path.posix.normalize(rel.replace(/\\/gu, '/'))
    if (!safeRel || safeRel.startsWith('..') || path.posix.isAbsolute(safeRel)) continue
    const abs = path.join(skillDir, safeRel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, baseContent, 'utf8')
  }

  await fs.rm(path.join(skillDir, LEGACY_BACKUP_FILE), { force: true })
  const nowIso = new Date().toISOString()
  await writeHistoryState(skillDir, {
    baselineAt: state.baselineAt,
    baselineFiles: { ...state.baselineFiles },
    lastObservedAt: nowIso,
    lastObservedFiles: { ...state.baselineFiles },
    previousAt: null,
    previousFiles: {},
  })
}
