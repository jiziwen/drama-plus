import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export function resolveWorkspaceSkillScript(params: {
  stageFolder: '01-script' | '02-assets' | '03-storyboard'
  preferredSkillIds: ReadonlyArray<string | undefined>
  scriptName: string
  cwd?: string
}): string {
  const cwd = params.cwd ?? process.cwd()
  const roots = [
    path.resolve(cwd, '.agents', 'skills', params.stageFolder),
    // Fallback when drama-bridge.mjs is invoked from .agents/skills/drama-plus-bridge/runtime/ or scripts/lib/
    path.resolve(__dirname, '..', '..', params.stageFolder),
    path.resolve(__dirname, '..', '..', '..', params.stageFolder),
  ]

  const orderedIds = [...new Set(params.preferredSkillIds.map(s => s?.trim()).filter((s): s is string => Boolean(s)))]

  for (const base of roots) {
    if (!fs.existsSync(base)) continue
    for (const id of orderedIds) {
      const candidate = path.join(base, id, 'scripts', params.scriptName)
      if (fs.existsSync(candidate)) return candidate
    }
    for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const candidate = path.join(base, ent.name, 'scripts', params.scriptName)
      if (fs.existsSync(candidate)) return candidate
    }
  }

  throw new Error(
    `本地未找到执行脚本 .agents/skills/${params.stageFolder}/*/scripts/${params.scriptName}；请先运行 node drama-bridge.mjs sync 从网站拉取完整规则与脚本。`,
  )
}

export function delegateToWorkspaceSkillScript(params: {
  stageFolder: '01-script' | '02-assets' | '03-storyboard'
  preferredSkillIds: ReadonlyArray<string | undefined>
  scriptName: string
  rawArgs: string[]
  cwd?: string
}): never {
  const scriptPath = resolveWorkspaceSkillScript(params)
  const res = spawnSync(process.execPath, [scriptPath, ...params.rawArgs], {
    stdio: 'inherit',
    cwd: params.cwd ?? process.cwd(),
  })
  if (res.error) throw res.error
  process.exit(res.status ?? 1)
}
