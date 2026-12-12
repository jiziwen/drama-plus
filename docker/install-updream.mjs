// Updream 0.2.0 将跨平台的 Node.js 入口打包成单文件程序。
// 只安装原样的 CommonJS 入口，不执行发行包中的 Windows 二进制。
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'

const [target, archive] = process.argv.slice(2)
if (!target) throw new Error('用法：node install-updream.mjs <安装路径> [本地发行包]')
const release = 'https://boss.hdslb.com/updream/cli/0.2.0'
// 发行包校验值取自同目录下的 SHA256SUMS，脚本独立校验，更新时需要同时复核。
const archiveHash = 'dea79bcefd31355c1f3b5a092feae9a315e13050b46ef6604aa82e30ef520832'
const scriptHash = '3efb4fdab65f46639d3ce3586d79e6b050852bed99738bba6719456fdf6fb1c0'
const sha256 = data => createHash('sha256').update(data).digest('hex')

async function download() {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await fetch(`${release}/updream-windows-amd64.exe`, { signal: AbortSignal.timeout(180_000) })
      if (!response.ok) throw new Error(`Updream 下载失败，HTTP ${response.status}`)
      return Buffer.from(await response.arrayBuffer())
    } catch (error) {
      if (attempt === 3) throw error
      await wait(2_000 * attempt)
    }
  }
}

const bundle = archive ? await readFile(archive) : await download()
if (sha256(bundle) !== archiveHash) throw new Error('Updream 发行包校验失败')
// 该版 Node 单文件归档的主脚本前是 64 位小端字节长度。
const start = bundle.lastIndexOf('#!/usr/bin/env node\n')
if (start < 8) throw new Error('Updream 发行包缺少 Node.js 入口')
const size = Number(bundle.readBigUInt64LE(start - 8))
const script = bundle.subarray(start, start + size)
if (script.length !== size || sha256(script) !== scriptHash) throw new Error('Updream 入口脚本校验失败')
await writeFile(target, script, { flag: 'wx', mode: 0o755 })
