import fs from 'node:fs/promises'
import path from 'node:path'
import { DramaSkillError } from './drama-skill-tuning.js'
import {
  listGlobalSettingsStylePresets,
  SKILL_NATIVE_STYLE_PRESETS,
} from './script-video-global-style.js'

export interface BridgeBundleFileEntry {
  relPath: string
  content: string
  encoding: 'utf8' | 'base64'
}

const TEXT_FILE_RE = /\.(?:md|txt|json|ya?ml|mjs|js|cjs|py|sh)$/iu
const SKIP_NAMES = new Set([
  '.DS_Store',
  '.backup.json',
  '.history.json',
  '__pycache__',
  'node_modules',
  '.git',
])
const MAX_BUNDLE_FILE_BYTES = 4 * 1024 * 1024

export async function readStandaloneBridgeMjs(rootDir: string): Promise<string> {
  const runtimeFile = path.join(rootDir, '.agents', 'skills', 'drama-plus-bridge', 'runtime', 'drama-bridge.mjs')
  const legacyDistFile = path.join(rootDir, '.agents', 'skills', 'drama-plus-bridge', 'dist', 'drama-bridge.mjs')
  const content = await fs.readFile(runtimeFile, 'utf8').catch(() => fs.readFile(legacyDistFile, 'utf8').catch(() => null))
  if (!content) {
    throw new DramaSkillError('服务端尚未构建单文件桥接器 drama-bridge.mjs', 500)
  }
  return content
}

async function collectDirFiles(
  absDir: string,
  relPrefix: string,
  out: BridgeBundleFileEntry[],
  opts?: { skipTsSource?: boolean; skipPyLegacy?: boolean },
): Promise<void> {
  const entries = await fs.readdir(absDir, { withFileTypes: true }).catch(() => [])
  for (const ent of entries) {
    if (SKIP_NAMES.has(ent.name)) continue
    const abs = path.join(absDir, ent.name)
    const rel = `${relPrefix}/${ent.name}`
    if (ent.isDirectory()) {
      await collectDirFiles(abs, rel, out, opts)
      continue
    }
    if (!ent.isFile()) continue
    if (opts?.skipTsSource && /\.(?:ts|mts|cts)$/iu.test(ent.name)) continue
    if (opts?.skipPyLegacy && /\.py$/iu.test(ent.name)) continue

    const st = await fs.stat(abs).catch(() => null)
    if (!st || st.size <= 0 || st.size > MAX_BUNDLE_FILE_BYTES) continue

    if (TEXT_FILE_RE.test(ent.name)) {
      const text = await fs.readFile(abs, 'utf8')
      out.push({ relPath: rel, content: text, encoding: 'utf8' })
    } else {
      const buf = await fs.readFile(abs)
      out.push({ relPath: rel, content: buf.toString('base64'), encoding: 'base64' })
    }
  }
}

export async function buildDramaSkillsSyncBundle(rootDir: string) {
  const files: BridgeBundleFileEntry[] = []

  const addSingleTextIfPresent = async (relPath: string) => {
    const abs = path.join(rootDir, relPath)
    const text = await fs.readFile(abs, 'utf8').catch(() => null)
    if (text !== null) {
      files.push({ relPath: relPath.replace(/\\/gu, '/'), content: text, encoding: 'utf8' })
    }
  }

  await addSingleTextIfPresent('.agents/qa-gates.json')
  await addSingleTextIfPresent('.agents/rules/skill-tuning.md')
  await addSingleTextIfPresent('.agents/skills/suites.json')
  await addSingleTextIfPresent('.agents/skills/drama-plus-bridge/SKILL.md')
  await addSingleTextIfPresent('.agents/skills/drama-plus-bridge/runtime/drama-bridge.mjs')
  await collectDirFiles(
    path.join(rootDir, '.agents', 'skills', 'drama-plus-bridge', 'references'),
    '.agents/skills/drama-plus-bridge/references',
    files,
  )

  for (const stageFolder of ['01-script', '02-assets', '03-storyboard']) {
    const absStage = path.join(rootDir, '.agents', 'skills', stageFolder)
    await collectDirFiles(absStage, `.agents/skills/${stageFolder}`, files, {
      skipTsSource: true,
      skipPyLegacy: false,
    })
  }

  const stylePresets = [...listGlobalSettingsStylePresets(), ...SKILL_NATIVE_STYLE_PRESETS].map(p => ({
    id: p.id,
    name: p.name,
    value: p.value || p.id,
    prefix: p.prefix,
    description: p.description || '',
  }))

  return {
    generatedAt: new Date().toISOString(),
    files,
    stylePresets,
  }
}

export async function readStoredNovelTextContent(
  dataRoot: string,
  fileName: string,
): Promise<{ fileName: string; content: string }> {
  const clean = fileName.trim()
  if (!clean || clean.includes('/') || clean.includes('\\') || clean.includes('..')) {
    throw new DramaSkillError('非法的小说文件名', 400)
  }
  const novelsDir = path.resolve(dataRoot, 'agy-studio', 'novels')
  const abs = path.resolve(novelsDir, clean)
  if (path.dirname(abs) !== novelsDir) {
    throw new DramaSkillError('非法的小说路径', 400)
  }
  const content = await fs.readFile(abs, 'utf8').catch(() => null)
  if (content === null) {
    throw new DramaSkillError(`未找到小说文件：${clean}`, 404)
  }
  return { fileName: clean, content }
}
