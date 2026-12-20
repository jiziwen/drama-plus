import { lstatSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

// Node's test workers set NODE_TEST_CONTEXT before evaluating ESM imports.
export const isTestProcess = process.env.NODE_TEST_CONTEXT !== undefined ||
  process.execArgv.includes('--test') || process.env.NODE_ENV === 'test' ||
  // 直接用 tsx 或 node 执行测试文件时不会产生 NODE_TEST_CONTEXT。
  /\.(?:test|spec)\.[cm]?[jt]s$/i.test(process.argv[1] ?? '')

/** Ignore ambient database/storage paths that point outside the test temp directory. */
export function testStoragePath(value: string | undefined): string | undefined {
  if (!value) return
  const candidate = path.resolve(value)
  const temporary = realpathSync(tmpdir())
  let existing = candidate
  try {
    while (!lstatSync(existing, { throwIfNoEntry: false })) existing = path.dirname(existing)
    const resolved = path.resolve(realpathSync(existing), path.relative(existing, candidate))
    const relative = path.relative(temporary, resolved)
    if (relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) return candidate
  } catch { /* Fail closed for unreadable paths or dangling links. */ }
}

let testDirectory: string | undefined
export function defaultTestStorageDirectory(): string {
  if (testDirectory) return testDirectory
  const directory = mkdtempSync(path.join(tmpdir(), 'drama-plus-test-'))
  process.once('exit', () => {
    try { rmSync(directory, { recursive: true, force: true }) } catch { /* Files can still be open at process exit. */ }
  })
  return testDirectory = directory
}
