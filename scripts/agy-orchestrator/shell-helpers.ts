import { execFile } from 'node:child_process'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(__dirname, '../..')

export const SKILL_DIRS = {
  novelToScript: path.join(REPO_ROOT, '.agents/skills/novel-to-standard-script'),
  fengziStoryboard: path.join(REPO_ROOT, '.agents/skills/fengzi-storyboard-pack'),
  videoCustody: path.join(REPO_ROOT, '.agents/skills/video-gen-custody'),
} as const

export const SKILL_SCRIPTS = {
  validateScript: path.join(SKILL_DIRS.novelToScript, 'scripts/validate_script.py'),
  exportBundle: path.join(SKILL_DIRS.novelToScript, 'scripts/export_bundle.py'),
  splitAndIndex: path.join(SKILL_DIRS.fengziStoryboard, 'scripts/split_and_index_series.py'),
  qcAndPack: path.join(SKILL_DIRS.fengziStoryboard, 'scripts/qc_and_pack.py'),
  custodyCli: path.join(SKILL_DIRS.videoCustody, 'scripts/cli.ts'),
} as const

export interface ExecResult {
  code: number
  stdout: string
  stderr: string
}

export function execCmd(
  bin: string,
  args: string[],
  options?: { cwd?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number },
): Promise<ExecResult> {
  return new Promise((resolve) => {
    execFile(
      bin,
      args,
      {
        cwd: options?.cwd ?? REPO_ROOT,
        env: { ...process.env, ...options?.env },
        timeout: options?.timeoutMs ?? 120_000,
        maxBuffer: 16 * 1024 * 1024,
      },
      (error, stdout, stderr) => {
        const code = error && typeof (error as { code?: unknown }).code === 'number'
          ? (error as { code: number }).code
          : error ? 1 : 0
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: String(stderr ?? ''),
        })
      },
    )
  })
}

export function runPython(args: string[], cwd?: string, timeoutMs?: number): Promise<ExecResult> {
  const bin = process.platform === 'win32' ? 'python' : 'python3'
  return execCmd(bin, args, { cwd, timeoutMs })
}

export function runCustodyCli(args: string[], baseUrl: string, timeoutMs = 180_000): Promise<ExecResult> {
  return execCmd(
    'pnpm',
    ['--dir', 'backend', 'exec', 'tsx', SKILL_SCRIPTS.custodyCli, ...args],
    {
      cwd: REPO_ROOT,
      env: { DRAMA_BASE_URL: baseUrl },
      timeoutMs,
    },
  )
}

export async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIdx = 0
  const poolSize = Math.max(1, Math.min(concurrency, items.length))
  await Promise.all(
    Array.from({ length: poolSize }, async () => {
      while (true) {
        const idx = nextIdx++
        if (idx >= items.length) break
        results[idx] = await worker(items[idx]!, idx)
      }
    }),
  )
  return results
}
