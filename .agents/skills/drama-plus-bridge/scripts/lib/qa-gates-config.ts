import fs from 'node:fs'
import path from 'node:path'

export interface FolderQaGatesConfig {
  antiLaziness: boolean
  spatialBlockingAnchor: boolean
  forbidVagueBlocking: boolean
  tailOneSecondContinuity: boolean
}

export const DEFAULT_STRICT_QA_GATES: FolderQaGatesConfig = {
  antiLaziness: true,
  spatialBlockingAnchor: true,
  forbidVagueBlocking: true,
  tailOneSecondContinuity: true,
}

export function resolveFolderQaGatesConfig(opts?: {
  cwd?: string
  workDir?: string
  pushOnly?: boolean
}): FolderQaGatesConfig {
  if (opts?.pushOnly) {
    return {
      antiLaziness: false,
      spatialBlockingAnchor: false,
      forbidVagueBlocking: false,
      tailOneSecondContinuity: false,
    }
  }

  const startDirs = [opts?.cwd, opts?.workDir, process.cwd()].filter(Boolean) as string[]
  for (const rawDir of startDirs) {
    let cur = path.resolve(rawDir)
    for (let depth = 0; depth < 5; depth++) {
      const candidate = path.join(cur, '.agents', 'qa-gates.json')
      if (fs.existsSync(candidate)) {
        try {
          const parsed = JSON.parse(fs.readFileSync(candidate, 'utf8')) as Partial<FolderQaGatesConfig>
          return {
            antiLaziness: parsed.antiLaziness !== false,
            spatialBlockingAnchor: parsed.spatialBlockingAnchor !== false,
            forbidVagueBlocking: parsed.forbidVagueBlocking !== false,
            tailOneSecondContinuity: parsed.tailOneSecondContinuity !== false,
          }
        } catch {
          return { ...DEFAULT_STRICT_QA_GATES }
        }
      }
      const parent = path.dirname(cur)
      if (parent === cur) break
      cur = parent
    }
  }

  return { ...DEFAULT_STRICT_QA_GATES }
}
