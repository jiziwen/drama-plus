import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import type { ContactSheetCandidate, ContactSheetResult } from './types.js'

const execFileAsync = promisify(execFile)
const THIS_DIR = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(THIS_DIR, '../../../../..')
const backendRequire = createRequire(path.join(REPO_ROOT, 'backend', 'package.json'))

type SharpFn = (input?: Buffer | string | { create: { width: number; height: number; channels: 4; background: { r: number; g: number; b: number; alpha: number } } }) => {
  stats: () => Promise<{ channels: Array<{ mean: number }> }>
  resize: (w: number, h: number, opts?: { fit?: string }) => ReturnType<SharpFn>
  composite: (layers: Array<{ input: Buffer; left?: number; top?: number }>) => ReturnType<SharpFn>
  jpeg: (opts?: { quality?: number }) => ReturnType<SharpFn>
  png: () => ReturnType<SharpFn>
  toBuffer: () => Promise<Buffer>
  toFile: (dest: string) => Promise<unknown>
}

function loadBinaryTools(): { ffmpegPath: string; ffprobePath: string; sharp: SharpFn } {
  const ffmpegPath = backendRequire('ffmpeg-static') as string
  const ffprobeObj = backendRequire('ffprobe-static') as { path: string }
  const sharp = backendRequire('sharp') as SharpFn
  return { ffmpegPath, ffprobePath: ffprobeObj.path, sharp }
}

export async function probeVideoDuration(videoPath: string): Promise<number> {
  const { ffprobePath } = loadBinaryTools()
  const { stdout } = await execFileAsync(ffprobePath, [
    '-v', 'error',
    '-show_entries', 'format=duration',
    '-of', 'default=noprint_wrappers=1:nokey=1',
    videoPath,
  ])
  const duration = Number(stdout.trim())
  if (!Number.isFinite(duration) || duration <= 0) {
    throw new Error(`无法解析视频时长: ${videoPath}`)
  }
  return duration
}

async function extractFramePng(ffmpegPath: string, videoPath: string, seconds: number, outFile: string): Promise<void> {
  await execFileAsync(ffmpegPath, [
    '-y',
    '-ss', seconds.toFixed(3),
    '-i', videoPath,
    '-frames:v', '1',
    '-q:v', '2',
    outFile,
  ])
}

function buildSampleTimestamps(durationSec: number, mode: 'tail' | 'style', sampleCount = 12): number[] {
  const safeEnd = Math.max(0.1, durationSec - 0.08)
  const start = mode === 'tail'
    ? Math.max(0.1, durationSec - Math.min(3.0, Math.max(1.6, durationSec * 0.12)))
    : Math.min(safeEnd * 0.08, 1.0)
  const end = mode === 'tail' ? safeEnd : Math.max(start + 0.2, durationSec * 0.90)
  const step = sampleCount > 1 ? (end - start) / (sampleCount - 1) : 0
  const points: number[] = []
  for (let i = 0; i < sampleCount; i++) {
    points.push(Number(Math.min(safeEnd, start + step * i).toFixed(3)))
  }
  return points
}

function pickEvenly<T>(items: T[], count: number): T[] {
  if (items.length <= count) return items
  const picked: T[] = []
  for (let i = 0; i < count; i++) {
    const idx = Math.round((i * (items.length - 1)) / (count - 1))
    picked.push(items[idx]!)
  }
  return picked
}

function makeBadgeSvg(label: string, width: number, height: number): Buffer {
  const safe = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect x="8" y="8" width="188" height="34" rx="6" fill="rgba(0,0,0,0.78)" stroke="#38bdf8" stroke-width="1.5"/>
    <text x="18" y="31" font-family="Menlo, Monaco, Consolas, monospace" font-size="18" font-weight="700" fill="#f8fafc">${safe}</text>
  </svg>`
  return Buffer.from(svg)
}

/**
 * Generates a brightness-filtered 2x3 labeled candidate contact sheet for 1-image Neon High frame auditing.
 */
export async function generateContactSheet(params: {
  videoPath: string
  outSheetPath: string
  mode?: 'tail' | 'style'
  blackLumaThreshold?: number
  customTimestamps?: number[]
}): Promise<ContactSheetResult> {
  const { ffmpegPath, sharp } = loadBinaryTools()
  const mode = params.mode ?? 'tail'
  const threshold = params.blackLumaThreshold ?? 14
  const durationSec = await probeVideoDuration(params.videoPath)
  const rawTimestamps = params.customTimestamps?.length
    ? params.customTimestamps
    : buildSampleTimestamps(durationSec, mode, 12)

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'drama-sheet-'))
  try {
    const measured: Array<{ seconds: number; file: string; meanLuma: number }> = []
    for (let i = 0; i < rawTimestamps.length; i++) {
      const sec = rawTimestamps[i]!
      const framePath = path.join(tmpDir, `f_${i}.png`)
      try {
        await extractFramePng(ffmpegPath, params.videoPath, sec, framePath)
        const stats = await sharp(framePath).stats()
        const r = stats.channels[0]?.mean ?? 0
        const g = stats.channels[1]?.mean ?? r
        const b = stats.channels[2]?.mean ?? r
        const meanLuma = Number((0.299 * r + 0.587 * g + 0.114 * b).toFixed(1))
        measured.push({ seconds: sec, file: framePath, meanLuma })
      } catch {
        // Ignore single-frame seek misses near EOF.
      }
    }

    const bright = measured.filter(m => m.meanLuma >= threshold)
    const skippedBlackFrames = measured.length - bright.length
    const chosen = bright.length >= 6
      ? pickEvenly(bright, 6)
      : pickEvenly(bright.length > 0 ? bright : measured, Math.min(6, (bright.length > 0 ? bright : measured).length))

    if (!chosen.length) {
      throw new Error(`未能从视频中提取到有效帧: ${params.videoPath}`)
    }

    const tileW = 426
    const tileH = 240
    const gap = 8
    const cols = 3
    const rows = 2
    const canvasW = cols * tileW + (cols + 1) * gap
    const canvasH = rows * tileH + (rows + 1) * gap

    const composites: Array<{ input: Buffer; left: number; top: number }> = []
    const candidates: ContactSheetCandidate[] = []

    for (let i = 0; i < chosen.length; i++) {
      const item = chosen[i]!
      const idx = i + 1
      const label = `#${idx}  ${item.seconds.toFixed(2)}s`
      const col = i % cols
      const row = Math.floor(i / cols)
      const left = gap + col * (tileW + gap)
      const top = gap + row * (tileH + gap)
      const tileBuf = await sharp(item.file)
        .resize(tileW, tileH, { fit: 'cover' })
        .composite([{ input: makeBadgeSvg(label, tileW, tileH), left: 0, top: 0 }])
        .png()
        .toBuffer()
      composites.push({ input: tileBuf, left, top })
      candidates.push({ index: idx, seconds: item.seconds, meanLuma: item.meanLuma, label })
    }

    mkdirSync(path.dirname(params.outSheetPath), { recursive: true })
    const outBuf = await sharp({
      create: { width: canvasW, height: canvasH, channels: 4, background: { r: 15, g: 23, b: 42, alpha: 1 } },
    })
      .composite(composites)
      .jpeg({ quality: 88 })
      .toBuffer()
    writeFileSync(params.outSheetPath, outBuf)

    return {
      videoPath: params.videoPath,
      sheetPath: params.outSheetPath,
      mode,
      durationSec: Number(durationSec.toFixed(3)),
      skippedBlackFrames,
      candidates,
    }
  } finally {
    rmSync(tmpDir, { recursive: true, force: true })
  }
}
