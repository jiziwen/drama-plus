import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const backendDir = path.join(repoRoot, 'backend')
const frontendDir = path.join(repoRoot, 'frontend')
const args = new Set(process.argv.slice(2))

if (args.has('--install-hook')) {
  const hooksDir = path.join(repoRoot, '.git', 'hooks')
  mkdirSync(hooksDir, { recursive: true })
  const hookPath = path.join(hooksDir, 'pre-push')
  const hookScript = [
    '#!/usr/bin/env sh',
    'set -e',
    'ROOT="$(git rev-parse --show-toplevel)"',
    'if command -v node >/dev/null 2>&1; then',
    '  NODE_BIN="node"',
    'elif [ -x "/c/Program Files/nodejs/node.exe" ]; then',
    '  NODE_BIN="/c/Program Files/nodejs/node.exe"',
    'else',
    '  echo "[pre-push] node not found in PATH, skipping local CI check." >&2',
    '  exit 0',
    'fi',
    '"$NODE_BIN" "$ROOT/scripts/pre-push-check.mjs" --from-hook',
    '',
  ].join('\n')
  writeFileSync(hookPath, hookScript, 'utf8')
  try { chmodSync(hookPath, 0o755) } catch {}
  console.log(`[pre-push] Installed git hook at ${hookPath}`)
  process.exit(0)
}

function runStep(label, command, stepArgs, cwd) {
  console.log(`\n[check:ci] ${label}...`)
  const result = spawnSync(command, stepArgs, {
    cwd,
    stdio: 'inherit',
    shell: false,
  })
  if (result.status !== 0) {
    console.error(`\n[check:ci] FAILED: ${label}`)
    if (args.has('--from-hook')) {
      console.error('[pre-push] Push aborted to prevent GitHub Actions build failure. Fix the error above (or use --no-verify in emergencies).')
    }
    process.exit(result.status ?? 1)
  }
}

// 1. Backend TypeScript typecheck (matches .github/workflows/production-image.yml)
const tscBin = path.join(backendDir, 'node_modules', 'typescript', 'bin', 'tsc')
if (existsSync(tscBin)) {
  runStep('Backend typecheck (tsc --noEmit)', process.execPath, [tscBin, '--noEmit'], backendDir)
} else {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  runStep('Backend typecheck', npmCmd, ['run', 'typecheck'], backendDir)
}

// 2. Backend CI test suite (matches .github/workflows/production-image.yml)
let sqliteAbiCompatible = true
try {
  const backendRequire = createRequire(path.join(backendDir, 'package.json'))
  const Database = backendRequire('better-sqlite3')
  const probe = new Database(':memory:')
  probe.close()
} catch (error) {
  if (error && typeof error === 'object' && error.code === 'ERR_DLOPEN_FAILED') {
    sqliteAbiCompatible = false
    console.warn('[check:ci] Warning: better-sqlite3 native ABI differs from current Node (likely built for Electron). Skipping SQLite test suite locally.')
  } else {
    throw error
  }
}

if (sqliteAbiCompatible) {
  runStep(
    'Backend CI regression tests',
    process.execPath,
    [
      '--import', 'tsx',
      '--test',
      'tests/video-cli-config-bindings.test.ts',
      'tests/jimeng-multi-account.test.ts',
      'tests/libtv-multi-account-web.test.ts',
      'tests/script-video-store.test.ts',
      'tests/updream*.test.ts',
    ],
    backendDir,
  )
}

// 3. Optional static frontend generation check (--with-frontend)
if (args.has('--with-frontend')) {
  const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm'
  runStep('Frontend static generate', npmCmd, ['run', 'generate'], frontendDir)
}

console.log('\n[check:ci] All checks passed!')
