import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import {
  DEFAULT_ONLINE_URL,
  detectAutoLocalServerAuth,
  fetchBridgeJson,
  isLocalBridgeServerUrl,
  LOCAL_CONFIG_FILENAME,
  normalizeServerOrigin,
  readJsonIfExists,
  requireActiveBridgeAuth,
  resolveStandaloneRemoteAuth,
  saveBridgeCredentials,
  type BridgeRemoteAuth,
} from './standalone-bridge-auth.js'
import {
  saveCachedStylePresets,
  type StandaloneStylePreset,
} from './standalone-style-and-schema.js'

export {
  DEFAULT_ONLINE_URL,
  detectAutoLocalServerAuth,
  fetchBridgeJson,
  isLocalBridgeServerUrl,
  normalizeServerOrigin,
  requireActiveBridgeAuth,
  resolveStandaloneRemoteAuth,
  type BridgeRemoteAuth,
}

const SYNC_MANIFEST_FILENAME = '.drama-bridge-sync-manifest.json'

function sha256Hex(content: Buffer | string): string {
  return createHash('sha256').update(content).digest('hex')
}

export async function bindBridgeServer(params: {
  serverUrl: string
  code?: string
  token?: string
  activeGroup?: string
  cwd?: string
}) {
  const baseUrl = normalizeServerOrigin(params.serverUrl)
  if (!baseUrl) throw new Error('请通过 --server 指定小李短剧站点地址（如 https://shuiqing.tech）')
  const cwd = params.cwd ?? process.cwd()

  // Enforce online workspace isolation unless user explicitly passes --force / rebinds intentionally:
  // note: `bind` itself IS the explicit command to bind a folder to `serverUrl`.
  let finalToken = params.token?.trim() || ''
  let username = ''
  let defaultGroupId = params.activeGroup?.trim() || ''

  if (params.code?.trim()) {
    const tempAuth: BridgeRemoteAuth = { baseUrl, token: params.code.trim(), sessionId: randomUUID() }
    const exchanged = await fetchBridgeJson<{
      token: string
      tokenPrefix: string
      username: string
      defaultGroupId: string | null
    }>(tempAuth, '/drama-skills/bridge/exchange', {
      method: 'POST',
      body: JSON.stringify({ code: params.code.trim() }),
    })
    finalToken = exchanged.token
    username = exchanged.username || ''
    if (!defaultGroupId && exchanged.defaultGroupId) defaultGroupId = exchanged.defaultGroupId
  } else if (finalToken) {
    const verifyAuth: BridgeRemoteAuth = { baseUrl, token: finalToken, sessionId: randomUUID() }
    const status = await fetchBridgeJson<{ username?: string; defaultGroupId?: string | null }>(
      verifyAuth,
      '/drama-skills/bridge/token-status',
    )
    username = status.username || ''
    if (!defaultGroupId && status.defaultGroupId) defaultGroupId = status.defaultGroupId
  } else {
    const probeAuth: BridgeRemoteAuth = { baseUrl, sessionId: randomUUID() }
    await fetchBridgeJson(probeAuth, '/script-video/style-presets')
  }

  saveBridgeCredentials({
    serverUrl: baseUrl,
    ...(finalToken ? { token: finalToken } : {}),
    ...(defaultGroupId ? { activeGroup: defaultGroupId } : {}),
    ...(username ? { username } : {}),
    sessionId: randomUUID(),
  }, cwd)

  void LOCAL_CONFIG_FILENAME
  return { serverUrl: baseUrl, username: username || 'local', activeGroup: defaultGroupId || null, bound: true }
}

interface RemoteBundleResponse {
  generatedAt: string
  files: Array<{ relPath: string; content: string; encoding?: 'utf8' | 'base64' }>
  stylePresets: StandaloneStylePreset[]
}

export async function syncSkillsBundleFromServer(params: {
  auth: BridgeRemoteAuth
  cwd?: string
  force?: boolean
}) {
  const cwd = params.cwd ?? process.cwd()
  const bundle = await fetchBridgeJson<RemoteBundleResponse>(params.auth, '/drama-skills/bridge/bundle')
  if (Array.isArray(bundle.stylePresets) && bundle.stylePresets.length > 0) {
    saveCachedStylePresets(bundle.stylePresets, cwd)
  }

  const manifestPath = path.join(cwd, SYNC_MANIFEST_FILENAME)
  const prevManifestDoc = readJsonIfExists<{ serverUrl?: string; hashes?: Record<string, string> }>(manifestPath)
  const sameOriginSync = !prevManifestDoc?.serverUrl || normalizeServerOrigin(prevManifestDoc.serverUrl) === params.auth.baseUrl
  const prevManifest = sameOriginSync ? (prevManifestDoc?.hashes ?? {}) : {}
  const nextManifest: Record<string, string> = { ...prevManifest }
  const updatedFiles: string[] = []
  const preservedLocalEdits: string[] = []
  const backedUpOnForce: string[] = []
  const backupStamp = new Date().toISOString().replace(/[:.]/gu, '-')

  for (const file of bundle.files) {
    const cleanRel = file.relPath.replace(/\\/gu, '/').replace(/^\/+/u, '')
    if (!cleanRel || cleanRel.includes('..') || !cleanRel.startsWith('.agents/')) continue
    const absTarget = path.resolve(cwd, cleanRel)
    if (!absTarget.startsWith(path.resolve(cwd, '.agents'))) continue

    const remoteBuf = file.encoding === 'base64'
      ? Buffer.from(file.content, 'base64')
      : Buffer.from(file.content, 'utf8')
    const remoteHash = sha256Hex(remoteBuf)

    if (fs.existsSync(absTarget)) {
      const localBuf = fs.readFileSync(absTarget)
      const localHash = sha256Hex(localBuf)
      if (localHash === remoteHash) {
        nextManifest[cleanRel] = remoteHash
        continue
      }
      const prevSyncedHash = prevManifest[cleanRel]
      if (!params.force && prevSyncedHash && localHash !== prevSyncedHash) {
        preservedLocalEdits.push(cleanRel)
        continue
      }
      if (params.force && prevSyncedHash && localHash !== prevSyncedHash) {
        const backupAbs = path.join(cwd, '.agents', '.local-backups', backupStamp, cleanRel.replace(/^\.agents\//u, ''))
        fs.mkdirSync(path.dirname(backupAbs), { recursive: true })
        fs.writeFileSync(backupAbs, localBuf)
        backedUpOnForce.push(cleanRel)
      }
    }

    fs.mkdirSync(path.dirname(absTarget), { recursive: true })
    fs.writeFileSync(absTarget, remoteBuf)
    nextManifest[cleanRel] = remoteHash
    updatedFiles.push(cleanRel)
  }

  fs.writeFileSync(
    manifestPath,
    JSON.stringify({ serverUrl: params.auth.baseUrl, syncedAt: bundle.generatedAt, hashes: nextManifest }, null, 2),
    'utf8',
  )

  const syncedBridgeDist = path.join(cwd, '.agents', 'skills', 'drama-plus-bridge', 'runtime', 'drama-bridge.mjs')
  const rootBridgeMjs = path.join(cwd, 'drama-bridge.mjs')
  if (fs.existsSync(syncedBridgeDist) && fs.existsSync(rootBridgeMjs)) {
    try {
      fs.copyFileSync(syncedBridgeDist, rootBridgeMjs)
      fs.chmodSync(rootBridgeMjs, 0o755)
    } catch {
      // ignore if locked on Windows
    }
  }

  return {
    serverUrl: params.auth.baseUrl,
    syncedFiles: updatedFiles.length,
    totalServerFiles: bundle.files.length,
    stylePresetCount: bundle.stylePresets?.length ?? 0,
    preservedLocalEdits,
    ...(backedUpOnForce.length ? { backedUpOnForce } : {}),
  }
}

const STAGE_TO_DIR: Record<'novel' | 'assets' | 'storyboard', string> = {
  novel: '01-script',
  assets: '02-assets',
  storyboard: '03-storyboard',
}

function isLocalBridgeServerUrl(rawUrl: string): boolean {
  try {
    const h = new URL(rawUrl).hostname.toLowerCase().replace(/^\[|\]$/gu, '')
    return h === 'localhost' || h === '127.0.0.1' || h === '0.0.0.0' || h === '::1' || h.endsWith('.local')
  } catch {
    return false
  }
}

export async function pushLocalSkillToServer(params: {
  auth: BridgeRemoteAuth
  stage: 'novel' | 'assets' | 'storyboard'
  skillId: string
  asCopy?: boolean
  copyName?: string
  cwd?: string
}) {
  if (!isLocalBridgeServerUrl(params.auth.baseUrl)) {
    throw new Error(
      `线上环境（${params.auth.baseUrl}）已禁止通过 Agent 修改或推送 Skill！仅允许本地开发环境通过 Agent 修改；线上仅支持在网页端选择、查看与手动点击「编辑」。`,
    )
  }
  const cwd = params.cwd ?? process.cwd()
  const stageDir = STAGE_TO_DIR[params.stage]
  if (!stageDir) throw new Error(`无效阶段 ${String(params.stage)}（可选：novel / assets / storyboard）`)
  const localDir = path.resolve(cwd, '.agents', 'skills', stageDir, params.skillId)
  if (!fs.existsSync(localDir) || !fs.existsSync(path.join(localDir, 'SKILL.md'))) {
    throw new Error(`本地未找到 Skill 目录或缺少 SKILL.md：${localDir}`)
  }

  const overview = await fetchBridgeJson<{ skills: Array<{ id: string; stage: string; displayName: string }> }>(
    params.auth,
    '/drama-skills',
  )
  const existing = overview.skills.find(s => s.stage === params.stage && s.id === params.skillId)

  let targetId = params.skillId
  let createdNew = false

  if (params.asCopy || !existing) {
    const skillMd = fs.readFileSync(path.join(localDir, 'SKILL.md'), 'utf8')
    const titleMatch = /^(?:title|name)\s*:\s*(.+)$/mu.exec(skillMd)
    const displayName = params.copyName?.trim()
      || (params.asCopy ? `${existing?.displayName || params.skillId}（副本）` : (titleMatch?.[1]?.trim() || params.skillId))
    const created = await fetchBridgeJson<{ id: string }>(params.auth, '/drama-skills', {
      method: 'POST',
      body: JSON.stringify(
        params.asCopy && existing
          ? { mode: 'copy', stage: params.stage, displayName, sourceId: params.skillId }
          : { mode: 'blank', stage: params.stage, displayName },
      ),
    })
    targetId = created.id
    createdNew = true
  }

  const pushedFiles: string[] = []
  const manifestPath = path.join(cwd, SYNC_MANIFEST_FILENAME)
  const manifest = readJsonIfExists<{ serverUrl?: string; syncedAt?: string; hashes?: Record<string, string> }>(manifestPath) ?? { hashes: {} }
  const sameOrigin = !manifest.serverUrl || normalizeServerOrigin(manifest.serverUrl) === params.auth.baseUrl
  const hashes = sameOrigin ? (manifest.hashes ?? {}) : {}

  const walkPush = async (dir: string, relPrefix: string) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === '.backup.json' || ent.name === '.DS_Store' || ent.name === '__pycache__') continue
      const abs = path.join(dir, ent.name)
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        await walkPush(abs, rel)
      } else if (ent.isFile() && /\.(?:md|txt|json|ya?ml|mjs|cjs|js|py|ts|sh)$/iu.test(ent.name)) {
        const content = fs.readFileSync(abs, 'utf8')
        const fullRel = `.agents/skills/${stageDir}/${params.skillId}/${rel}`
        const curHash = sha256Hex(content)
        if (!createdNew && hashes[fullRel] === curHash && rel !== 'TUNING.md') continue
        await fetchBridgeJson(
          params.auth,
          `/drama-skills/${encodeURIComponent(params.stage)}/${encodeURIComponent(targetId)}/file`,
          { method: 'PUT', body: JSON.stringify({ path: rel, content }) },
        )
        if (targetId === params.skillId) hashes[fullRel] = curHash
        pushedFiles.push(rel)
      }
    }
  }

  await walkPush(localDir, '')
  fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, serverUrl: params.auth.baseUrl, hashes }, null, 2), 'utf8')
  return { stage: params.stage, targetId, createdNew, pushedFiles }
}

export async function listServerNovels(auth: BridgeRemoteAuth) {
  const overview = await fetchBridgeJson<{ novels: Array<{ fileName: string; title: string; charCount: number; relPath: string }> }>(
    auth,
    '/drama-skills',
  )
  return overview.novels ?? []
}

export async function pullNovelFromServer(params: { auth: BridgeRemoteAuth; novelQuery: string; cwd?: string }) {
  const novels = await listServerNovels(params.auth)
  const q = params.novelQuery.trim()
  const baseName = path.basename(q)
  const hit = novels.find(n => n.fileName === q || n.fileName === baseName || n.title === q || n.relPath === q)
    ?? novels.find(n => n.title.includes(q) || n.fileName.includes(q))
  if (!hit) {
    throw new Error(`线上小说库未找到「${q}」。当前已有小说：${novels.map(n => n.fileName).join('、') || '无'}`)
  }
  const res = await fetchBridgeJson<{ fileName: string; content: string }>(
    params.auth,
    `/drama-skills/novels/${encodeURIComponent(hit.fileName)}/content`,
  )
  const outDir = path.resolve(params.cwd ?? process.cwd(), 'data', 'agy-studio', 'novels')
  fs.mkdirSync(outDir, { recursive: true })
  const localPath = path.join(outDir, res.fileName)
  fs.writeFileSync(localPath, res.content, 'utf8')
  return { fileName: res.fileName, localPath, charCount: hit.charCount }
}

export async function pushNovelToServer(params: { auth: BridgeRemoteAuth; filePath: string; title?: string }) {
  const abs = path.resolve(params.filePath)
  const content = fs.readFileSync(abs)
  const form = new FormData()
  form.append('file', new Blob([content], { type: 'text/plain;charset=utf-8' }), path.basename(abs))
  if (params.title?.trim()) form.append('title', params.title.trim())
  return await fetchBridgeJson(params.auth, '/drama-skills/novels', { method: 'POST', body: form })
}
