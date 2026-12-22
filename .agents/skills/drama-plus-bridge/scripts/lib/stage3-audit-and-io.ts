import fs from 'node:fs'
import path from 'node:path'
import { escapeRegExp } from './stage1-rules.js'

export function safeStoryboardFilename(s: string): string {
  return s.replace(/[\\/:*?"<>|\s]+/gu, '_').replace(/^_+|_+$/gu, '')
}

function splitMetaItems(val: string): string[] {
  if (!val || val === '无') return []
  return val
    .split(/[、，,→]+|->/gu)
    .map(p => p.trim())
    .filter(p => Boolean(p && p !== '无'))
}

export function parseStandardScriptForQc(scriptRaw: string): {
  epTitle: string
  whitelist: Set<string>
  charAssets: Set<string>
  origSpoken: Array<{ kind: 'INFO' | 'DLG'; speaker: string; text: string }>
} {
  const lines = scriptRaw.replace(/^\uFEFF/u, '').trim().split(/\r?\n/u)
  let epTitle = ''
  if (lines.length > 0) {
    const m0 = /^第(\d+)集[：:]\s*(.+)$/u.exec(lines[0]!.trim())
    if (m0) epTitle = m0[2]!.trim()
  }

  const whitelist = new Set<string>()
  const charAssets = new Set<string>()
  const origSpoken: Array<{ kind: 'INFO' | 'DLG'; speaker: string; text: string }> = []
  let inInfoBlock = false

  for (const rawLn of lines) {
    const ln = rawLn.trim()
    if (!ln) continue
    const mMeta = /^\*{0,2}(场景|人物|角色|道具|生物|群众)\*{0,2}[：:]\s*(.+)$/u.exec(ln)
    if (mMeta) {
      const kindCn = mMeta[1]!
      for (const item of splitMetaItems(mMeta[2]!.trim())) {
        whitelist.add(item)
        if (kindCn === '人物' || kindCn === '角色' || kindCn === '群众') charAssets.add(item)
      }
      continue
    }
    if (ln.startsWith('【信息音频：')) {
      inInfoBlock = true
      continue
    }
    if (inInfoBlock) {
      if (ln.startsWith('【') && ln.endsWith('】')) {
        origSpoken.push({ kind: 'INFO', speaker: '系统信息音轨', text: ln.slice(1, -1) })
      }
      inInfoBlock = false
      continue
    }
    if (ln.startsWith('△')) {
      const mTri = /^△([^：:（）()]+)(?:（([^）]*)）|\(([^)]*)\))?[：:]\s*(.+)$/u.exec(ln)
      if (mTri) {
        origSpoken.push({ kind: 'DLG', speaker: mTri[1]!.trim(), text: mTri[4]!.trim() })
      }
    }
  }
  return { epTitle, whitelist, charAssets, origSpoken }
}

export function loadProjectAssetsWhitelist(jsonPath: string) {
  const raw = fs.readFileSync(jsonPath, 'utf8').replace(/^\uFEFF/u, '')
  const data = JSON.parse(raw) as Record<string, unknown> | unknown[]
  const items = Array.isArray(data) ? data : (Array.isArray(data.assets) ? data.assets : [])
  const styleProfile = (!Array.isArray(data) && data.styleProfile && typeof data.styleProfile === 'object')
    ? (data.styleProfile as Record<string, unknown>)
    : null

  const whitelist = new Set<string>()
  const charAssets = new Set<string>()
  const sceneAssets = new Set<string>()

  for (const item of items) {
    if (!item || typeof item !== 'object') continue
    const rec = item as Record<string, unknown>
    const name = String(rec.name ?? '').trim()
    const kind = String(rec.kind ?? '').trim().toLowerCase()
    if (!name) continue
    whitelist.add(name)
    if (['character', 'crowd', '人物', '角色', '群众'].includes(kind)) charAssets.add(name)
    else if (['scene', '场景'].includes(kind)) sceneAssets.add(name)
  }
  return { whitelist, charAssets, sceneAssets, styleProfile }
}

export function normalizeAssetPipeSpacing(text: string, knownNames: Iterable<string>): string {
  const names = [...new Set([...knownNames].filter(Boolean))].sort((a, b) => b.length - a.length)
  if (!names.length) return text
  const pat = new RegExp(`@(${names.map(escapeRegExp).join('|')})([｜|])`, 'gu')
  return text.replace(pat, '@$1 $2')
}

export function mergeAllStoryboardPacks(outDir: string, outPath: string, startEp = 1, endEp = 9999): { count: number; outPath: string } {
  const absDir = path.resolve(outDir)
  const files = fs.existsSync(absDir)
    ? fs.readdirSync(absDir).filter(f => /^ep\d+_.*_分镜导入包\.json$/u.test(f)).sort()
    : []
  const episodes: Array<Record<string, unknown>> = []
  for (const name of files) {
    const m = /^ep(\d+)_/u.exec(name)
    if (!m) continue
    const epN = Number.parseInt(m[1]!, 10)
    if (epN < startEp || epN > endEp) continue
    const data = JSON.parse(fs.readFileSync(path.join(absDir, name), 'utf8')) as { episodes?: Array<Record<string, unknown>> }
    if (Array.isArray(data.episodes)) episodes.push(...data.episodes)
  }
  episodes.sort((a, b) => Number(a.number ?? 0) - Number(b.number ?? 0))
  const absOut = path.resolve(outPath)
  fs.mkdirSync(path.dirname(absOut), { recursive: true })
  fs.writeFileSync(absOut, JSON.stringify({ schema: 'drama-pack-v1', assets: [], episodes }, null, 2), 'utf8')
  console.log(`Merged ${episodes.length} episodes (ep ${startEp}-${endEp}) -> ${absOut}`)
  return { count: episodes.length, outPath: absOut }
}

export function finalAuditStoryboards(outDir: string, startEp: number, endEp: number, mergedPath?: string): void {
  const absDir = path.resolve(outDir)
  const allFiles = fs.existsSync(absDir) ? fs.readdirSync(absDir) : []
  const missingTxt: number[] = []
  const missingJson: number[] = []
  const dupJson: Array<[number, string[]]> = []
  const schemaErrors: string[] = []
  let totalSegs = 0
  let totalShots = 0
  let combatSegs = 0
  let totalDur = 0
  const uniqueAssets = new Set<string>()

  for (let ep = startEp; ep <= endEp; ep++) {
    const prefix = `ep${String(ep).padStart(3, '0')}_`
    const txts = allFiles.filter(f => f.startsWith(prefix) && f.endsWith('_分镜.txt')).sort()
    const jsons = allFiles.filter(f => f.startsWith(prefix) && f.endsWith('_分镜导入包.json')).sort()
    if (!txts.length) missingTxt.push(ep)
    if (!jsons.length) {
      missingJson.push(ep)
      continue
    }
    if (jsons.length > 1) dupJson.push([ep, jsons])
    const data = JSON.parse(fs.readFileSync(path.join(absDir, jsons[0]!), 'utf8')) as Record<string, unknown>
    if (data.schema !== 'drama-pack-v1') schemaErrors.push(`ep${String(ep).padStart(3, '0')}: bad schema`)
    if (!Array.isArray(data.assets) || data.assets.length !== 0) schemaErrors.push(`ep${String(ep).padStart(3, '0')}: non-empty assets`)
    const eps = Array.isArray(data.episodes) ? data.episodes as Array<Record<string, unknown>> : []
    if (eps.length !== 1 || eps[0]?.number !== ep) {
      schemaErrors.push(`ep${String(ep).padStart(3, '0')}: invalid episode entry`)
      continue
    }
    for (const a of (eps[0]!.assetNames as string[] | undefined) ?? []) uniqueAssets.add(a)
    for (const seg of (eps[0]!.segments as Array<Record<string, unknown>> | undefined) ?? []) {
      totalSegs++
      totalDur += Number(seg.duration ?? 0)
      if (seg.combat) combatSegs++
      if (seg.preservePromptFormat !== true) schemaErrors.push(`ep${String(ep).padStart(3, '0')}: preservePromptFormat != True`)
      totalShots += [...String(seg.prompt ?? '').matchAll(/^\[镜头\d+\]/gmu)].length
    }
  }

  let mergedOk = true
  let mergedInfo = '(not checked)'
  if (mergedPath) {
    const absMerged = path.resolve(mergedPath)
    if (!fs.existsSync(absMerged)) {
      mergedOk = false
      mergedInfo = `MISSING: ${absMerged}`
    } else {
      const mb = fs.statSync(absMerged).size / (1024 * 1024)
      const mdata = JSON.parse(fs.readFileSync(absMerged, 'utf8')) as Record<string, unknown>
      const nums = Array.isArray(mdata.episodes) ? (mdata.episodes as Array<Record<string, unknown>>).map(e => Number(e.number)) : []
      const expected = Array.from({ length: endEp - startEp + 1 }, (_, i) => startEp + i)
      mergedOk = mdata.schema === 'drama-pack-v1'
        && Array.isArray(mdata.assets) && mdata.assets.length === 0
        && nums.length === expected.length && nums.every((n, i) => n === expected[i])
      mergedInfo = `${path.basename(absMerged)} | ${mb.toFixed(2)} MB | eps=${nums.length} | valid=${mergedOk}`
    }
  }

  console.log(`=== FINAL AUDIT (Ep ${String(startEp).padStart(3, '0')}-${String(endEp).padStart(3, '0')}, expected ${endEp - startEp + 1}) ===`)
  console.log(`  Missing .txt    : ${missingTxt.length} [${missingTxt.slice(0, 10).join(', ')}]`)
  console.log(`  Missing .json   : ${missingJson.length} [${missingJson.slice(0, 10).join(', ')}]`)
  console.log(`  Duplicate .json : ${dupJson.length}`)
  console.log(`  Schema errors   : ${schemaErrors.length} [${schemaErrors.slice(0, 5).join(', ')}]`)
  console.log(`  Segments/Shots  : ${totalSegs} segments | ${totalShots} shots`)
  console.log(`  Total Duration  : ${totalDur.toFixed(1)}s (${(totalDur / 60).toFixed(1)} min / ${(totalDur / 3600).toFixed(2)} hr)`)
  console.log(`  Combat Segments : ${combatSegs}`)
  console.log(`  Unique @Assets  : ${uniqueAssets.size}`)
  console.log(`  Merged Pack     : ${mergedInfo}`)

  if (missingTxt.length || missingJson.length || dupJson.length || schemaErrors.length || !mergedOk) {
    throw new Error('FINAL AUDIT FAILED')
  }
  console.log('=== FINAL AUDIT PASSED 100% ===')
}
