import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { DramaClient } from './client.js'
import { collectFrames, composeContactSheet, MIN_STYLE_FRAME_SEC, pickEvenly, type MeasuredFrame } from './contact-sheet.js'
import type { ContactSheetCandidate, ContactSheetResult } from './types.js'

/** A locked second must be one of the timestamps the auditor actually saw. */
export const FRAME_MATCH_TOLERANCE_SEC = 0.05
const MAX_SHEET_TILES = 6

export type FrameSheetManifest = ContactSheetResult & {
  sourceCardId?: string
  sourceEpisodeId?: string
  sourceVideoUrl?: string
  manifestPath?: string
}

export function readFrameManifest(file: string): FrameSheetManifest {
  const manifest = JSON.parse(readFileSync(file, 'utf8')) as FrameSheetManifest
  if (!Array.isArray(manifest?.candidates)) throw new Error(`接触表清单无效: ${file}`)
  return manifest
}

/**
 * Rejects a frame choice that was not offered on the contact sheet, and any
 * style reference taken from a clip's opening frame.
 */
export function assertFrameChoice(
  kind: 'tail' | 'style', sourceCardId: string, seconds: number, manifest?: FrameSheetManifest,
): ContactSheetCandidate | undefined {
  const label = kind === 'tail' ? '尾帧' : '风格参考'
  if (!Number.isFinite(seconds) || seconds < 0) throw new Error(`${label}秒数无效: ${seconds}`)
  if (kind === 'style' && seconds < MIN_STYLE_FRAME_SEC) {
    throw new Error(`${label}禁止使用成片开头 ${MIN_STYLE_FRAME_SEC}s 内的帧（收到 ${seconds}s），请从接触表候选中选择`)
  }
  if (!manifest) return undefined
  const match = manifest.candidates.find(candidate =>
    (candidate.sourceCardId ?? manifest.sourceCardId) === sourceCardId &&
    Math.abs(candidate.seconds - seconds) <= FRAME_MATCH_TOLERANCE_SEC)
  if (!match) {
    const offered = manifest.candidates
      .map(candidate => `#${candidate.index} ${candidate.sourceCardId ?? manifest.sourceCardId ?? '?'}@${candidate.seconds}s`)
      .join(', ')
    throw new Error(`${label} ${sourceCardId}@${seconds}s 不在接触表候选内（候选: ${offered}）`)
  }
  return match
}

/** Spreads tiles across sources so every same-scene segment is represented. */
function pickAcrossSources<T>(groups: T[][], total: number): T[] {
  const perSource = groups.map(group => pickEvenly(group, Math.min(group.length, Math.ceil(total / Math.max(1, groups.length)))))
  const picked: T[] = []
  for (let round = 0; picked.length < total; round++) {
    let added = false
    for (const group of perSource) {
      if (round < group.length && picked.length < total) {
        picked.push(group[round]!)
        added = true
      }
    }
    if (!added) break
  }
  return picked
}

/** Builds one style-reference sheet whose candidates come from several finished same-scene segments. */
export async function cmdMultiSourceStyleSheet(
  client: DramaClient,
  opts: { projectId: string; episodeId: string; cardIds: string[]; outDir: string; forCardId?: string },
): Promise<FrameSheetManifest> {
  const ep = await client.getEpisode(opts.projectId, opts.episodeId)
  const sources = opts.cardIds.map(cardId => {
    const index = ep.episode.cards.findIndex(card => card.id === cardId)
    const card = ep.episode.cards[index]
    if (!card?.videoUrl) throw new Error(`分段 ${cardId} 尚未产出成片 videoUrl`)
    return { cardId, videoUrl: card.videoUrl, label: `第${index + 1}段` }
  })
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'drama-style-sheet-'))
  try {
    let skippedBlackFrames = 0
    let durationSec = 0
    const groups: Array<Array<MeasuredFrame & { cardId: string; label: string }>> = []
    for (const [i, source] of sources.entries()) {
      const localVideo = path.join(opts.outDir, `${source.cardId}.mp4`)
      await client.downloadFile(source.videoUrl, localVideo)
      const collected = await collectFrames({ videoPath: localVideo, tmpDir, mode: 'style', prefix: `s${i}` })
      skippedBlackFrames += collected.skippedBlackFrames
      durationSec = Math.max(durationSec, collected.durationSec)
      groups.push(collected.frames.map(frame => ({ ...frame, cardId: source.cardId, label: source.label })))
    }
    const chosen = pickAcrossSources(groups, MAX_SHEET_TILES)
    if (!chosen.length) throw new Error(`未能从同场成片中提取到有效帧: ${opts.cardIds.join(',')}`)
    const candidates: ContactSheetCandidate[] = chosen.map((item, i) => ({
      index: i + 1, seconds: item.seconds, meanLuma: item.meanLuma,
      label: `#${i + 1} ${item.label} ${item.seconds.toFixed(2)}s`, sourceCardId: item.cardId, sourceLabel: item.label,
    }))
    const baseName = `${opts.forCardId || opts.cardIds[0]}-style-multi-sheet`
    const sheetPath = path.join(opts.outDir, `${baseName}.jpg`)
    await composeContactSheet(chosen.map((item, i) => ({ file: item.file, label: candidates[i]!.label })), sheetPath)
    const manifestPath = path.join(opts.outDir, `${baseName}.json`)
    const manifest: FrameSheetManifest = {
      videoPath: sources.map(source => source.videoUrl).join(','), sheetPath, mode: 'style',
      durationSec: Number(durationSec.toFixed(3)), skippedBlackFrames, candidates,
      sourceEpisodeId: opts.episodeId, manifestPath,
    }
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2))
    return manifest
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}
