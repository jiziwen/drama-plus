import fs from 'node:fs/promises'
import path from 'node:path'
import { ZipFile } from 'yazl'
import { DEFAULT_REPO_ROOT } from './drama-skill-catalog.js'
import { readStandaloneBridgeMjs } from './drama-skill-bridge-bundle.js'
import { DramaSkillError } from './drama-skill-tuning.js'

export const PUSH_SKILL_NAME = 'drama-plus-push'

export interface PushSkillBundleFile {
  path: string
  content: string
}

async function readPushSkillDoc(rootDir: string, relPath: string): Promise<string> {
  const candidates = [
    path.join(rootDir, '.agents', 'skills', PUSH_SKILL_NAME, relPath),
    path.join(DEFAULT_REPO_ROOT, '.agents', 'skills', PUSH_SKILL_NAME, relPath),
  ]
  for (const fp of candidates) {
    const content = await fs.readFile(fp, 'utf8').catch(() => null)
    if (content) return content
  }
  throw new DramaSkillError(`服务端缺少万能推送 Skill 文件：${relPath}`, 500)
}

export async function buildPushSkillBundleFiles(rootDir: string): Promise<PushSkillBundleFile[]> {
  const [skillMd, formatAdapterMd, bridgeMjs] = await Promise.all([
    readPushSkillDoc(rootDir, 'SKILL.md'),
    readPushSkillDoc(rootDir, 'references/format-adapter.md'),
    readStandaloneBridgeMjs(rootDir),
  ])
  return [
    { path: 'SKILL.md', content: skillMd },
    { path: 'references/format-adapter.md', content: formatAdapterMd },
    { path: 'scripts/drama-bridge.mjs', content: bridgeMjs },
  ]
}

export interface EmbeddedPushSkillConfig {
  serverUrl: string
  token: string
  username?: string
  activeGroup?: string | null
}

export async function buildPushSkillZipBuffer(params: {
  rootDir: string
  embeddedConfig?: EmbeddedPushSkillConfig
}): Promise<{ filename: string; buffer: Buffer }> {
  const files = await buildPushSkillBundleFiles(params.rootDir)
  const zip = new ZipFile()

  for (const file of files) {
    zip.addBuffer(Buffer.from(file.content, 'utf8'), `${PUSH_SKILL_NAME}/${file.path}`)
  }

  if (params.embeddedConfig) {
    const origin = params.embeddedConfig.serverUrl.replace(/\/+$/u, '')
    const profile = {
      serverUrl: origin,
      token: params.embeddedConfig.token,
      ...(params.embeddedConfig.username ? { username: params.embeddedConfig.username } : {}),
      ...(params.embeddedConfig.activeGroup ? { activeGroup: params.embeddedConfig.activeGroup } : {}),
      updatedAt: new Date().toISOString(),
    }
    const cfg = {
      serverUrl: origin,
      token: params.embeddedConfig.token,
      ...(params.embeddedConfig.username ? { username: params.embeddedConfig.username } : {}),
      ...(params.embeddedConfig.activeGroup ? { activeGroup: params.embeddedConfig.activeGroup } : {}),
      profiles: { [origin]: profile },
    }
    zip.addBuffer(
      Buffer.from(`${JSON.stringify(cfg, null, 2)}\n`, 'utf8'),
      `${PUSH_SKILL_NAME}/.drama-bridge.json`,
    )
  }

  const buffer = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = []
    zip.outputStream.on('data', (chunk: Buffer) => chunks.push(chunk))
    zip.outputStream.on('error', reject)
    zip.outputStream.on('end', () => resolve(Buffer.concat(chunks)))
    zip.end()
  })

  return {
    filename: params.embeddedConfig ? `${PUSH_SKILL_NAME}-ready.zip` : `${PUSH_SKILL_NAME}.zip`,
    buffer,
  }
}
