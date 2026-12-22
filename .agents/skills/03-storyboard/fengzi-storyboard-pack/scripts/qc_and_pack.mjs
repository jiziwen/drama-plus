#!/usr/bin/env node
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const candidates = [
  path.resolve(process.cwd(), 'drama-bridge.mjs'),
  path.resolve(__dirname, '../../../drama-plus-bridge/runtime/drama-bridge.mjs'),
  path.resolve(__dirname, '../../../drama-plus-bridge/dist/drama-bridge.mjs'),
]
const bridge = candidates.find(p => fs.existsSync(p))
if (!bridge) {
  console.error('[ERROR] 未找到 drama-bridge.mjs，请先运行 sync 或 build-standalone')
  process.exit(1)
}
const res = spawnSync(process.execPath, [bridge, 'qc-storyboard', '--profile', 'fengzi', ...process.argv.slice(2)], { stdio: 'inherit' })
process.exit(res.status ?? 1)
