import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const backendReq = createRequire(path.resolve(__dirname, '../../../../backend/package.json'))
const tsxReq = createRequire(backendReq.resolve('tsx'))
const esbuild = tsxReq('esbuild') as {
  build: (opts: Record<string, unknown>) => Promise<unknown>
}
const entryPoint = path.join(__dirname, 'standalone-cli.ts')
const runtimeDir = path.resolve(__dirname, '..', 'runtime')
const outfile = path.join(runtimeDir, 'drama-bridge.mjs')

fs.mkdirSync(runtimeDir, { recursive: true })

await esbuild.build({
  entryPoints: [entryPoint],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  legalComments: 'none',
  charset: 'utf8',
})

const built = fs.readFileSync(outfile, 'utf8')
// Hard assert zero non-node builtin imports leaked into standalone bundle
const importMatches = [
  ...built.matchAll(/^\s*import\s+(?:[^'"]+from\s+)?['"]([^'"]+)['"]/gmu),
  ...built.matchAll(/\brequire\(['"]([^'"]+)['"]\)/gu),
]
const externalDeps = importMatches
  .map(m => m[1]!)
  .filter(spec => !spec.startsWith('node:') && !['fs', 'path', 'os', 'crypto', 'zlib', 'url', 'util'].includes(spec))

if (externalDeps.length > 0) {
  throw new Error(`Standalone drama-bridge.mjs leaked external dependencies: ${externalDeps.join(', ')}`)
}

fs.chmodSync(outfile, 0o755)
const kb = (fs.statSync(outfile).size / 1024).toFixed(1)
console.log(`Built zero-dependency standalone drama-bridge.mjs (${kb} KB) -> ${outfile}`)
