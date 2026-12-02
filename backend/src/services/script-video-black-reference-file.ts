import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { STORAGE_ROOT } from '../utils/paths.js'
import { SCRIPT_VIDEO_BLACK_REFERENCE_BYTES, SCRIPT_VIDEO_BLACK_REFERENCE_SHA256 } from './script-video-black-reference-data.js'
import { SCRIPT_VIDEO_BLACK_REFERENCE_RELATIVE_PATH, SCRIPT_VIDEO_BLACK_REFERENCE_URL } from './script-video-black-reference.js'

const inflight = new Map<string, Promise<string>>()

async function materializeBlackReferenceFile(target: string): Promise<string> {
  const existing = await fs.readFile(target).catch(() => null)
  if (existing && existing.length === SCRIPT_VIDEO_BLACK_REFERENCE_BYTES.length &&
      createHash('sha256').update(existing).digest('hex') === SCRIPT_VIDEO_BLACK_REFERENCE_SHA256) {
    return SCRIPT_VIDEO_BLACK_REFERENCE_URL
  }
  await fs.mkdir(path.dirname(target), { recursive: true })
  const temp = `${target}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temp, SCRIPT_VIDEO_BLACK_REFERENCE_BYTES)
    await fs.rename(temp, target)
    return SCRIPT_VIDEO_BLACK_REFERENCE_URL
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {})
  }
}

/** Ensure the bundled 2s black MP4 exists inside STORAGE_ROOT and return its /static/ URL. */
export function ensureScriptVideoBlackReferenceFile(storageRoot = STORAGE_ROOT): Promise<string> {
  const target = path.join(storageRoot, SCRIPT_VIDEO_BLACK_REFERENCE_RELATIVE_PATH)
  let pending = inflight.get(target)
  if (!pending) {
    pending = materializeBlackReferenceFile(target).finally(() => {
      if (inflight.get(target) === pending) inflight.delete(target)
    })
    inflight.set(target, pending)
  }
  return pending
}
