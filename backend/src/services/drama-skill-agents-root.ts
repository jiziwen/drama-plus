import crypto from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import path from 'node:path'

const SKIP_TEMPLATE_NAMES = new Set([
  '.DS_Store',
  '.backup.json',
  '.history.json',
  '.template-hashes.json',
  '__pycache__',
  'node_modules',
  '.git',
])

const ALWAYS_REFRESH_REL_PATHS = new Set([
  'skills/drama-plus-bridge/runtime/drama-bridge.mjs',
  'skills/drama-plus-push/SKILL.md',
  'skills/drama-plus-push/references/format-adapter.md',
])

const seedPromises = new Map<string, Promise<void>>()

function sha256Buffer(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex')
}

async function collectTemplateFiles(
  absDir: string,
  relPrefix: string,
  out: Array<{ rel: string; abs: string }>,
): Promise<void> {
  const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => [])
  for (const ent of entries) {
    if (SKIP_TEMPLATE_NAMES.has(ent.name) || ent.name.endsWith('.pyc')) continue
    const abs = path.join(absDir, ent.name)
    const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name
    if (ent.isDirectory()) {
      await collectTemplateFiles(abs, rel, out)
    } else if (ent.isFile()) {
      out.push({ rel, abs })
    }
  }
}

export async function ensureAgentsTemplateSeeded(
  templateAgentsDir: string,
  persistentRootDir: string,
): Promise<void> {
  const targetAgentsDir = path.join(persistentRootDir, '.agents')
  const manifestPath = path.join(targetAgentsDir, '.template-hashes.json')
  await fs.mkdir(targetAgentsDir, { recursive: true })

  let prevManifest: Record<string, string> = {}
  const prevRaw = await fs.readFile(manifestPath, 'utf8').catch(() => null)
  if (prevRaw) {
    try {
      const parsed = JSON.parse(prevRaw)
      if (parsed && typeof parsed === 'object') prevManifest = parsed as Record<string, string>
    } catch {
      prevManifest = {}
    }
  }

  const templateFiles: Array<{ rel: string; abs: string }> = []
  await collectTemplateFiles(templateAgentsDir, '', templateFiles)

  const nextManifest: Record<string, string> = { ...prevManifest }
  let changed = prevRaw === null

  for (const item of templateFiles) {
    const tplBuf = await fs.readFile(item.abs)
    const tplHash = sha256Buffer(tplBuf)
    const dstAbs = path.join(targetAgentsDir, ...item.rel.split('/'))
    const dstBuf = await fs.readFile(dstAbs).catch(() => null)

    if (dstBuf === null || ALWAYS_REFRESH_REL_PATHS.has(item.rel)) {
      if (dstBuf === null || sha256Buffer(dstBuf) !== tplHash) {
        await fs.mkdir(path.dirname(dstAbs), { recursive: true })
        await fs.writeFile(dstAbs, tplBuf)
        changed = true
      }
      if (nextManifest[item.rel] !== tplHash) {
        nextManifest[item.rel] = tplHash
        changed = true
      }
      continue
    }

    const dstHash = sha256Buffer(dstBuf)
    const prevTplHash = prevManifest[item.rel]
    if (dstHash === tplHash) {
      if (nextManifest[item.rel] !== tplHash) {
        nextManifest[item.rel] = tplHash
        changed = true
      }
    } else if (prevTplHash && dstHash === prevTplHash) {
      await fs.writeFile(dstAbs, tplBuf)
      nextManifest[item.rel] = tplHash
      changed = true
    }
  }

  if (changed) {
    await fs.writeFile(manifestPath, `${JSON.stringify(nextManifest, null, 2)}\n`, 'utf8')
  }
}

export function resolveDramaSkillsRuntimeRoot(options: {
  explicitRootDir?: string
  repoRoot: string
  dataRoot: string
}): {
  rootDir: string
  ensureReady: () => Promise<void>
} {
  if (options.explicitRootDir) {
    return { rootDir: options.explicitRootDir, ensureReady: async () => {} }
  }

  const shippedTemplateDir = path.join(options.repoRoot, 'agents-template')
  if (fsSync.existsSync(shippedTemplateDir)) {
    const persistentRootDir = path.join(options.dataRoot, 'agy-studio')
    const cacheKey = `${shippedTemplateDir}=>${persistentRootDir}`
    return {
      rootDir: persistentRootDir,
      ensureReady: () => {
        let p = seedPromises.get(cacheKey)
        if (!p) {
          p = ensureAgentsTemplateSeeded(shippedTemplateDir, persistentRootDir).catch((err) => {
            seedPromises.delete(cacheKey)
            throw err
          })
          seedPromises.set(cacheKey, p)
        }
        return p
      },
    }
  }

  if (fsSync.existsSync(path.join(options.repoRoot, '.agents', 'skills'))) {
    return { rootDir: options.repoRoot, ensureReady: async () => {} }
  }

  return { rootDir: path.join(options.dataRoot, 'agy-studio'), ensureReady: async () => {} }
}
