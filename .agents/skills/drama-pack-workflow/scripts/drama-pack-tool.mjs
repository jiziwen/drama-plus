#!/usr/bin/env node
/**
 * drama-pack-tool.mjs — Drama Pack v1 本地自检与零依赖 ZIP 打包器
 *
 * 用法:
 *   node drama-pack-tool.mjs validate <drama-pack.json>
 *   node drama-pack-tool.mjs pack <drama-pack.json> <output.zip>
 */
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'

const VALID_KINDS = new Set(['character', 'scene', 'prop', 'creature'])
const VOICE_KINDS = new Set(['character', 'creature'])
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp'])
const AUDIO_EXTS = new Set(['.mp3', '.wav'])

const DECLARED_DURATION_RE = /总时长[：:]\s*(\d+(?:\.\d+)?)\s*[秒s]/u
const SHOT_LINE_RE = /^[ \t]*镜头[ \t]*0*(\d+)[ \t]*[（(][ \t]*(\d+(?:\.\d+)?)\s*(?:s|秒)?[ \t]*[-–—~至][ \t]*(\d+(?:\.\d+)?)\s*(?:s|秒)?[ \t]*[）)]/gmu
const DUBBING_SPEAKER_RE = /^[ \t]*【配音指令】[：:][ \t]*@([^\s｜|：:（(【\[，,。！？!?]+)/gmu

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function extractAtTokens(prompt, knownNames) {
  const sorted = [...knownNames].sort((a, b) => b.length - a.length)
  const found = []
  const unknown = []
  let i = 0
  while (i < prompt.length) {
    const idx = prompt.indexOf('@', i)
    if (idx < 0) break
    const rest = prompt.slice(idx + 1)
    let matched = ''
    for (const name of sorted) {
      if (rest.startsWith(name)) {
        matched = name
        break
      }
    }
    if (matched) {
      found.push(matched)
      i = idx + 1 + matched.length
    } else {
      const m = /^([^\s，,。！？!?;；：:（()）【】\[\]｜|"'“”]+)/u.exec(rest)
      if (m && !/^(?:图片\d+|音频\d+|视频\d+)$/u.test(m[1])) {
        unknown.push(m[1])
      }
      i = idx + 1 + (m ? m[1].length : 0)
    }
  }
  return { found, unknown }
}

export function validateDramaPack(pack, baseDir = process.cwd()) {
  const errors = []
  const warnings = []

  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) {
    return { valid: false, errors: ['顶层内容必须是 JSON 对象'], warnings }
  }
  if (pack.schema !== 'drama-pack-v1') {
    errors.push(`schema 必须为 "drama-pack-v1"，当前为 ${JSON.stringify(pack.schema)}`)
  }
  if (!Array.isArray(pack.assets) || pack.assets.length === 0) {
    errors.push('assets 必须为非空数组')
  }
  if (!Array.isArray(pack.episodes) || pack.episodes.length === 0) {
    errors.push('episodes 必须为非空数组')
  }
  if (errors.length) return { valid: false, errors, warnings }

  const assetByName = new Map()
  const aliasToAsset = new Map()
  const knownNames = new Set()
  const imageFiles = []
  const audioFiles = []

  for (const [idx, asset] of pack.assets.entries()) {
    const loc = `assets[${idx}]`
    if (!asset || typeof asset !== 'object') {
      errors.push(`${loc} 必须是对象`)
      continue
    }
    const name = typeof asset.name === 'string' ? asset.name.trim() : ''
    if (!name) {
      errors.push(`${loc}.name 不能为空`)
      continue
    }
    if (!VALID_KINDS.has(asset.kind)) {
      errors.push(`${loc} (${name}) 的 kind 无效：${asset.kind}`)
    }
    if (assetByName.has(name)) {
      errors.push(`存在重名资产 "${name}"，请改用唯一 name（可用 assetIdentity 标明主体｜版本）`)
    } else {
      assetByName.set(name, asset)
      knownNames.add(name)
    }
    if (Array.isArray(asset.aliases)) {
      for (const alias of asset.aliases) {
        if (typeof alias === 'string' && alias.trim()) {
          aliasToAsset.set(alias.trim(), asset)
          knownNames.add(alias.trim())
        }
      }
    }
    const hasPrompt = typeof asset.imagePrompt === 'string' && asset.imagePrompt.trim().length > 0
    const hasImageFile = typeof asset.imageFile === 'string' && asset.imageFile.trim().length > 0
    if (!hasPrompt && !hasImageFile) {
      errors.push(`${loc} (${name}) 缺少 imagePrompt 或 imageFile，至少需提供一项`)
    }
    if (hasImageFile) {
      const resolved = path.resolve(baseDir, asset.imageFile)
      const ext = path.extname(resolved).toLowerCase()
      if (!IMAGE_EXTS.has(ext)) {
        errors.push(`${loc} (${name}) 的 imageFile 格式不支持（仅支持 png/jpg/jpeg/webp）：${asset.imageFile}`)
      } else if (!fs.existsSync(resolved)) {
        errors.push(`${loc} (${name}) 的 imageFile 不存在：${resolved}`)
      } else {
        imageFiles.push({ asset, relPath: asset.imageFile, absPath: resolved })
      }
    }
    if (typeof asset.audioFile === 'string' && asset.audioFile.trim()) {
      if (!VOICE_KINDS.has(asset.kind)) {
        errors.push(`${loc} (${name}) 仅 character/creature 支持 audioFile`)
      } else {
        const resolved = path.resolve(baseDir, asset.audioFile)
        const ext = path.extname(resolved).toLowerCase()
        if (!AUDIO_EXTS.has(ext)) {
          errors.push(`${loc} (${name}) 的 audioFile 仅支持 mp3/wav：${asset.audioFile}`)
        } else if (!fs.existsSync(resolved)) {
          errors.push(`${loc} (${name}) 的 audioFile 不存在：${resolved}`)
        } else {
          audioFiles.push({ asset, relPath: asset.audioFile, absPath: resolved })
        }
      }
    }
    if (asset.voiceMode !== undefined && asset.voiceMode !== 'reference' && asset.voiceMode !== 'model') {
      errors.push(`${loc} (${name}) 的 voiceMode 必须是 "reference" 或 "model"`)
    }
  }

  const seenEpisodes = new Set()
  for (const [eIdx, ep] of pack.episodes.entries()) {
    const eLoc = `episodes[${eIdx}]`
    if (!ep || typeof ep !== 'object') {
      errors.push(`${eLoc} 必须是对象`)
      continue
    }
    if (!Number.isInteger(ep.number) || ep.number < 1) {
      errors.push(`${eLoc}.number 必须是正整数`)
    } else if (seenEpisodes.has(ep.number)) {
      errors.push(`episodes 中存在重复集号：第 ${ep.number} 集`)
    } else {
      seenEpisodes.add(ep.number)
    }
    if (typeof ep.title !== 'string' || !ep.title.trim()) {
      errors.push(`${eLoc}.title 不能为空`)
    }
    if (typeof ep.script !== 'string' || !ep.script.trim()) {
      errors.push(`${eLoc} (第${ep.number}集) 的 script 不能为空`)
    }
    if (Array.isArray(ep.assetNames)) {
      for (const n of ep.assetNames) {
        if (!assetByName.has(n)) errors.push(`${eLoc}.assetNames 引用了未登记资产 "${n}"`)
      }
    }
    if (!Array.isArray(ep.segments) || ep.segments.length === 0) {
      errors.push(`${eLoc} (第${ep.number}集) 的 segments 必须为非空数组`)
      continue
    }

    for (const [sIdx, seg] of ep.segments.entries()) {
      const sLoc = `第${ep.number}集 segments[${sIdx}]`
      if (!seg || typeof seg !== 'object') {
        errors.push(`${sLoc} 必须是对象`)
        continue
      }
      if (typeof seg.title !== 'string' || !seg.title.trim()) {
        errors.push(`${sLoc}.title 不能为空`)
      }
      if (!Number.isInteger(seg.duration) || seg.duration < 1 || seg.duration > 30) {
        errors.push(`${sLoc} (${seg.title || ''}) duration 必须为 1–30 的整数秒，当前为 ${seg.duration}`)
      }
      if (typeof seg.prompt !== 'string' || !seg.prompt.trim()) {
        errors.push(`${sLoc} prompt 不能为空`)
        continue
      }

      const declared = DECLARED_DURATION_RE.exec(seg.prompt)
      if (!declared) {
        warnings.push(`${sLoc} prompt 头部未声明「总时长：${seg.duration}秒」`)
      } else if (Math.abs(Number(declared[1]) - seg.duration) > 0.01) {
        errors.push(`${sLoc} prompt 声明总时长（${declared[1]}秒）与 duration（${seg.duration}秒）不一致`)
      }

      SHOT_LINE_RE.lastIndex = 0
      const shots = []
      let sm
      while ((sm = SHOT_LINE_RE.exec(seg.prompt)) !== null) {
        shots.push({ num: Number(sm[1]), start: Number(sm[2]), end: Number(sm[3]) })
      }
      if (!shots.length) {
        errors.push(`${sLoc} 未识别到任何「镜头01（0s-Xs）」时间轴行`)
      } else {
        if (Math.abs(shots[0].start) > 0.01) {
          errors.push(`${sLoc} 首镜未从 0s 开始（当前为 ${shots[0].start}s）`)
        }
        for (let k = 0; k < shots.length; k++) {
          const cur = shots[k]
          if (cur.end <= cur.start) {
            errors.push(`${sLoc} 镜头${cur.num} 结束时间必须大于开始时间（${cur.start}s-${cur.end}s）`)
          }
          if (k > 0 && Math.abs(cur.start - shots[k - 1].end) > 0.01) {
            errors.push(`${sLoc} 镜头${cur.num} 时间轴不连续（前镜止于 ${shots[k - 1].end}s，本镜起于 ${cur.start}s）`)
          }
        }
        const lastEnd = shots[shots.length - 1].end
        if (Number.isInteger(seg.duration) && Math.abs(lastEnd - seg.duration) > 0.01) {
          errors.push(`${sLoc} 末镜结束时间（${lastEnd}s）与片段总时长（${seg.duration}s）不一致`)
        }
      }

      const { found, unknown } = extractAtTokens(seg.prompt, knownNames)
      for (const name of [...new Set(unknown)]) {
        errors.push(`${sLoc} 引用了未在 assets 中登记的 @${name}`)
      }
      if (!found.length) {
        warnings.push(`${sLoc} 正文中未引用任何 @资产名`)
      }

      if (Array.isArray(seg.assetNames)) {
        for (const n of seg.assetNames) {
          if (!assetByName.has(n)) errors.push(`${sLoc}.assetNames 引用了未登记资产 "${n}"`)
        }
      }

      DUBBING_SPEAKER_RE.lastIndex = 0
      let dm
      while ((dm = DUBBING_SPEAKER_RE.exec(seg.prompt)) !== null) {
        const speakerRaw = dm[1]
        const hit = [...knownNames]
          .sort((a, b) => b.length - a.length)
          .find(name => speakerRaw === name || speakerRaw.startsWith(name))
        const asset = hit ? (assetByName.get(hit) || aliasToAsset.get(hit)) : undefined
        if (!asset) {
          errors.push(`${sLoc} 配音指令说话人 @${speakerRaw} 未在 assets 中登记`)
        } else if (!VOICE_KINDS.has(asset.kind)) {
          errors.push(`${sLoc} 配音指令说话人 @${asset.name} 的类型是 ${asset.kind}，应为 character 或 creature`)
        }
      }
    }
  }

  return { valid: errors.length === 0, errors, warnings, imageFiles, audioFiles }
}

// --- Minimal zero-dependency ZIP writer (DEFLATE + CRC32) ---
const CRC_TABLE = new Uint32Array(256)
for (let i = 0; i < 256; i++) {
  let c = i
  for (let j = 0; j < 8; j++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
  CRC_TABLE[i] = c >>> 0
}
function crc32(buf) {
  let c = 0xffffffff
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

function buildZipBuffer(entries) {
  const localParts = []
  const centralParts = []
  let offset = 0

  for (const { name, data } of entries) {
    const nameBuf = Buffer.from(name, 'utf8')
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(data, 'utf8')
    const crc = crc32(rawBuf)
    const compressed = zlib.deflateRawSync(rawBuf)
    const useDeflate = compressed.length < rawBuf.length
    const method = useDeflate ? 8 : 0
    const body = useDeflate ? compressed : rawBuf

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0x0800, 6) // UTF-8 filename flag
    local.writeUInt16LE(method, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(body.length, 18)
    local.writeUInt32LE(rawBuf.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)

    localParts.push(local, nameBuf, body)

    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50, 0)
    central.writeUInt16LE(20, 4)
    central.writeUInt16LE(20, 6)
    central.writeUInt16LE(0x0800, 8)
    central.writeUInt16LE(method, 10)
    central.writeUInt16LE(0, 12)
    central.writeUInt16LE(0, 14)
    central.writeUInt32LE(crc, 16)
    central.writeUInt32LE(body.length, 20)
    central.writeUInt32LE(rawBuf.length, 24)
    central.writeUInt16LE(nameBuf.length, 28)
    central.writeUInt16LE(0, 30)
    central.writeUInt16LE(0, 32)
    central.writeUInt16LE(0, 34)
    central.writeUInt16LE(0, 36)
    central.writeUInt32LE(0, 38)
    central.writeUInt32LE(offset, 42)

    centralParts.push(central, nameBuf)
    offset += local.length + nameBuf.length + body.length
  }

  const centralBuf = Buffer.concat(centralParts)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralBuf.length, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, centralBuf, eocd])
}

function runCli() {
  const [cmd, inputPath, outputPath] = process.argv.slice(2)
  if (!cmd || !inputPath || (cmd !== 'validate' && cmd !== 'pack') || (cmd === 'pack' && !outputPath)) {
    console.error('用法:\n  node drama-pack-tool.mjs validate <drama-pack.json>\n  node drama-pack-tool.mjs pack <drama-pack.json> <output.zip>')
    process.exit(2)
  }

  const absInput = path.resolve(inputPath)
  const baseDir = path.dirname(absInput)
  let pack
  try {
    pack = JSON.parse(fs.readFileSync(absInput, 'utf8'))
  } catch (err) {
    console.error(`读取或解析 JSON 失败：${err.message}`)
    process.exit(1)
  }

  const report = validateDramaPack(pack, baseDir)
  for (const w of report.warnings) console.warn(`[WARN] ${w}`)
  for (const e of report.errors) console.error(`[ERROR] ${e}`)

  if (!report.valid) {
    console.error(`\n校验失败：发现 ${report.errors.length} 个错误。`)
    process.exit(1)
  }

  const totalSegments = pack.episodes.reduce((sum, ep) => sum + ep.segments.length, 0)
  console.log(`校验通过：${pack.assets.length} 个资产，${pack.episodes.length} 集，共 ${totalSegments} 段分镜，${report.imageFiles.length} 张随包图片，${report.audioFiles.length} 个随包音频。`)

  if (cmd === 'pack') {
    const cloned = structuredClone(pack)
    const entries = []
    const usedZipNames = new Set(['drama-pack.json'])
    const uniqueZipPath = (folder, absFile) => {
      const ext = path.extname(absFile).toLowerCase()
      const stem = path.basename(absFile, ext).replace(/[\\/:*?"<>|]/gu, '_')
      let candidate = `${folder}/${stem}${ext}`
      let n = 2
      while (usedZipNames.has(candidate)) {
        candidate = `${folder}/${stem}_${n++}${ext}`
      }
      usedZipNames.add(candidate)
      return candidate
    }

    const fileMap = new Map()
    for (const asset of cloned.assets) {
      if (asset.imageFile) {
        const abs = path.resolve(baseDir, asset.imageFile)
        let zipPath = fileMap.get(abs)
        if (!zipPath) {
          zipPath = uniqueZipPath('images', abs)
          fileMap.set(abs, zipPath)
          entries.push({ name: zipPath, data: fs.readFileSync(abs) })
        }
        asset.imageFile = zipPath
      }
      if (asset.audioFile) {
        const abs = path.resolve(baseDir, asset.audioFile)
        let zipPath = fileMap.get(abs)
        if (!zipPath) {
          zipPath = uniqueZipPath('audio', abs)
          fileMap.set(abs, zipPath)
          entries.push({ name: zipPath, data: fs.readFileSync(abs) })
        }
        asset.audioFile = zipPath
      }
    }

    entries.unshift({ name: 'drama-pack.json', data: Buffer.from(JSON.stringify(cloned, null, 2), 'utf8') })
    const absOut = path.resolve(outputPath)
    fs.mkdirSync(path.dirname(absOut), { recursive: true })
    fs.writeFileSync(absOut, buildZipBuffer(entries))
    console.log(`已打包输出：${absOut}（含 ${entries.length} 个文件）`)
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  runCli()
}
