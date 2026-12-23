#!/usr/bin/env node
// ============================================================================
// 阶段 1：V6.4 标准剧本多批次合并与 MD / TXT / 原生 OOXML DOCX / 全剧资产总表导出器
// 用法：node export_bundle.mjs (--input-dir <dir> | --input-file <md>) --title <剧名> [--output-dir <dir>] [--fix-word-count]
// ============================================================================

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'
import {
  createAssetRegistrySummary,
  EPISODE_LINE_RE,
  HEADER_FIELDS,
  HEADER_LINE_RE,
  SCENE_COUNT_RE,
} from './script_rules.mjs'
import { validateStandardScriptText } from './validate_script.mjs'

const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>
`

const RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>
`

const DOC_RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>
`

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:docDefaults>
    <w:rPrDefault>
      <w:rPr>
        <w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="PingFang SC"/>
        <w:sz w:val="22"/>
        <w:szCs w:val="22"/>
      </w:rPr>
    </w:rPrDefault>
  </w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:basedOn w:val="Normal"/>
    <w:rPr><w:b/><w:sz w:val="32"/></w:rPr>
  </w:style>
</w:styles>
`

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf) {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

/** 零外部依赖原生 PKZIP 打包器（基于 node:zlib.deflateRawSync 生成 Word .docx） */
export function buildZipBufferFromEntries(entries) {
  const localChunks = []
  const centralChunks = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/gu, '/'), 'utf8')
    const rawBuf = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data
    const compressed = zlib.deflateRawSync(rawBuf)
    const checksum = crc32(rawBuf)

    const localHdr = Buffer.alloc(30)
    localHdr.writeUInt32LE(0x04034b50, 0)
    localHdr.writeUInt16LE(20, 4)
    localHdr.writeUInt16LE(0x0800, 6)
    localHdr.writeUInt16LE(8, 8)
    localHdr.writeUInt16LE(0, 10)
    localHdr.writeUInt16LE(0x0021, 12)
    localHdr.writeUInt32LE(checksum, 14)
    localHdr.writeUInt32LE(compressed.length, 18)
    localHdr.writeUInt32LE(rawBuf.length, 22)
    localHdr.writeUInt16LE(nameBuf.length, 26)
    localHdr.writeUInt16LE(0, 28)

    localChunks.push(localHdr, nameBuf, compressed)

    const centralHdr = Buffer.alloc(46)
    centralHdr.writeUInt32LE(0x02014b50, 0)
    centralHdr.writeUInt16LE(20, 4)
    centralHdr.writeUInt16LE(20, 6)
    centralHdr.writeUInt16LE(0x0800, 8)
    centralHdr.writeUInt16LE(8, 10)
    centralHdr.writeUInt16LE(0, 12)
    centralHdr.writeUInt16LE(0x0021, 14)
    centralHdr.writeUInt32LE(checksum, 16)
    centralHdr.writeUInt32LE(compressed.length, 20)
    centralHdr.writeUInt32LE(rawBuf.length, 24)
    centralHdr.writeUInt16LE(nameBuf.length, 28)
    centralHdr.writeUInt16LE(0, 30)
    centralHdr.writeUInt16LE(0, 32)
    centralHdr.writeUInt16LE(0, 34)
    centralHdr.writeUInt16LE(0, 36)
    centralHdr.writeUInt32LE(0, 38)
    centralHdr.writeUInt32LE(offset, 42)

    centralChunks.push(centralHdr, nameBuf)
    offset += localHdr.length + nameBuf.length + compressed.length
  }

  const centralSize = centralChunks.reduce((sum, b) => sum + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localChunks, ...centralChunks, eocd])
}

function xmlEscape(s) {
  return String(s).replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;')
}

function naturalCompare(a, b) {
  const tokA = a.split(/(\d+)/u)
  const tokB = b.split(/(\d+)/u)
  const len = Math.max(tokA.length, tokB.length)
  for (let i = 0; i < len; i++) {
    const x = tokA[i] ?? ''
    const y = tokB[i] ?? ''
    if (x === y) continue
    if (/^\d+$/u.test(x) && /^\d+$/u.test(y)) {
      const diff = Number.parseInt(x, 10) - Number.parseInt(y, 10)
      if (diff !== 0) return diff
    }
    return x.toLowerCase().localeCompare(y.toLowerCase())
  }
  return 0
}

export function formatMarkdownHardBreaks(cleanLines) {
  const headerFieldSet = new Set(HEADER_FIELDS)
  const out = []
  for (let idx = 0; idx < cleanLines.length; idx++) {
    const ln = cleanLines[idx]
    const nxt = idx + 1 < cleanLines.length ? cleanLines[idx + 1] : ''
    const isEp = EPISODE_LINE_RE.test(ln) && SCENE_COUNT_RE.test(nxt)
    const hm = HEADER_LINE_RE.exec(ln)
    const isHdr = Boolean(hm && headerFieldSet.has(hm[1]) && nxt)
    out.push(isEp || isHdr ? `${ln}  ` : ln)
  }
  return `${out.join('\n')}\n`
}

export function writeDocxFromLines(lines, outPath) {
  const paraXmls = []
  for (const rawLine of lines) {
    const line = rawLine.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, '')
    if (!line) {
      paraXmls.push('<w:p></w:p>')
      continue
    }
    const t = xmlEscape(line)
    if (EPISODE_LINE_RE.test(line)) {
      paraXmls.push(`<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`)
    } else if (HEADER_LINE_RE.test(line)) {
      paraXmls.push(`<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`)
    } else {
      paraXmls.push(`<w:p><w:r><w:t xml:space="preserve">${t}</w:t></w:r></w:p>`)
    }
  }

  const docXml = [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">',
    '  <w:body>',
    paraXmls.join('\n'),
    '    <w:sectPr/>',
    '  </w:body>',
    '</w:document>',
    '',
  ].join('\n')

  const zipBuf = buildZipBufferFromEntries([
    { name: '[Content_Types].xml', data: CONTENT_TYPES_XML },
    { name: '_rels/.rels', data: RELS_XML },
    { name: 'word/_rels/document.xml.rels', data: DOC_RELS_XML },
    { name: 'word/styles.xml', data: STYLES_XML },
    { name: 'word/document.xml', data: docXml },
  ])
  fs.writeFileSync(outPath, zipBuf)
}

export function buildAssetReportMarkdown(title, reg) {
  const epNums = [...reg.episodeSceneCounts.keys()].sort((a, b) => a - b)
  let totalScenes = 0
  for (const c of reg.episodeSceneCounts.values()) totalScenes += c

  const sections = [
    `# 《${title}》全剧标准资产与锁定音色总表`,
    '',
    `- 总集数：${epNums.length} 集`,
    `- 总正式场次数：${totalScenes} 场`,
    `- 人物资产数：${reg.characters.size} 项｜场景资产数：${reg.scenes.size} 项｜道具资产数：${reg.props.size} 项｜生物资产数：${reg.creatures.size} 项｜群众数：${reg.crowds.size} 项｜锁定音色数：${reg.voices.size} 项`,
    '',
    '## 一、人物资产总表（人物名称_服装[_状态]）',
    '',
    ...[...reg.characters].sort().map(item => `- \`${item}\``),
    '',
    '## 二、场景资产总表（场景名称_方位_时间/天气）',
    '',
    ...[...reg.scenes.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([sc, env]) => `- \`${sc}\`：${env}`),
    '',
    '## 三、独立道具资产总表',
    '',
    ...(reg.props.size ? [...reg.props].sort().map(item => `- \`${item}\``) : ['- 无']),
    '',
    '## 四、生物资产总表（含状态）',
    '',
    ...(reg.creatures.size ? [...reg.creatures].sort().map(item => `- \`${item}\``) : ['- 无']),
    '',
    '## 五、群众资产总表',
    '',
    ...(reg.crowds.size ? [...reg.crowds].sort().map(item => `- \`${item}\``) : ['- 无']),
    '',
    '## 六、全剧永久锁定音色总表',
    '',
    ...[...reg.voices.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([spk, vStr]) => `- \`${spk}＝${vStr}\``),
  ]

  return `${sections.join('\n')}\n`
}

export function exportStandardScriptBundle(params) {
  let files = []
  if (params.inputDir) {
    const inDir = path.resolve(params.inputDir)
    files = fs.readdirSync(inDir)
      .filter((f) => {
        const lower = f.toLowerCase()
        if (!lower.endsWith('.md') && !lower.endsWith('.txt')) return false
        return fs.statSync(path.join(inDir, f)).isFile()
      })
      .sort(naturalCompare)
      .map(f => path.join(inDir, f))
    if (!files.length) {
      throw new Error(`ERROR: No .md or .txt batch files found in ${inDir}`)
    }
  } else if (params.inputFile) {
    files = [path.resolve(params.inputFile)]
  } else {
    throw new Error('必须指定 --input-dir 或 --input-file')
  }

  const chunks = files.map(fp => fs.readFileSync(fp, 'utf8').replace(/\r\n/gu, '\n').trim())
  const rawMerged = `${chunks.join('\n\n\n')}\n`
  const reg = createAssetRegistrySummary()
  const { errors, fixedText } = validateStandardScriptText(rawMerged, {
    sourceName: 'merged_bundle',
    summary: reg,
    fixWordCount: Boolean(params.fixWordCount),
  })

  if (errors.length > 0) {
    throw new Error(`EXPORT ABORTED — ${errors.length} validation error(s):\n${errors.map(e => `  - ${e}`).join('\n')}`)
  }

  const epNums = [...reg.episodeSceneCounts.keys()].sort((a, b) => a - b)
  if (epNums.length > 0) {
    const start = epNums[0]
    const contiguous = epNums.every((num, idx) => num === start + idx)
    if (!contiguous) {
      throw new Error(`EXPORT ABORTED — Episode numbers are not contiguous: [${epNums.join(', ')}]`)
    }
  }

  const outDir = path.resolve(params.outputDir)
  fs.mkdirSync(outDir, { recursive: true })
  const cleanLines = fixedText.replace(/\n+$/u, '').split('\n').map(ln => ln.replace(/\s+$/u, ''))

  const mdPath = path.join(outDir, `${params.title}_标准剧本汇总.md`)
  const txtPath = path.join(outDir, `${params.title}_标准剧本汇总.txt`)
  const docxPath = path.join(outDir, `${params.title}_标准剧本汇总.docx`)
  const assetPath = path.join(outDir, '全剧资产总表.md')

  fs.writeFileSync(mdPath, formatMarkdownHardBreaks(cleanLines), 'utf8')
  fs.writeFileSync(txtPath, `${cleanLines.join('\n')}\n`, 'utf8')
  writeDocxFromLines(cleanLines, docxPath)
  fs.writeFileSync(assetPath, buildAssetReportMarkdown(params.title, reg), 'utf8')

  return { mdPath, txtPath, docxPath, assetPath, lineCount: cleanLines.length }
}

const isMain = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) }
  catch { return false }
})()
if (isMain) {
  const argv = process.argv.slice(2)
  const flags = new Map()
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i]
    if (!tok.startsWith('--')) continue
    const key = tok.slice(2)
    if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) flags.set(key, argv[++i])
    else flags.set(key, 'true')
  }
  const title = flags.get('title') || flags.get('drama')
  const safeDir = title ? path.resolve(process.cwd(), 'data', 'agy-studio', title.trim().replace(/[\\/:*?"<>|]+/gu, '_')) : ''
  const outputDir = flags.get('output-dir') || safeDir
  const inputDir = flags.get('input-dir')
  const inputFile = flags.get('input-file')
  if (!title || !outputDir || (!inputDir && !inputFile)) {
    console.error('用法：node export_bundle.mjs (--input-dir <dir> | --input-file <md>) --title <剧名> [--output-dir <dir>] [--fix-word-count]')
    process.exit(1)
  }
  const res = exportStandardScriptBundle({
    inputDir,
    inputFile,
    outputDir,
    title,
    fixWordCount: flags.get('fix-word-count') === 'true',
  })
  console.log(`EXPORT SUCCEEDED -> ${path.resolve(outputDir)}`)
  console.log(JSON.stringify(res, null, 2))
}
