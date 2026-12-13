/** 仅用于工作流锁定的 COS SDK 过渡版本。以两个锁文件对比，复用原有原生依赖。 */
import { cpSync, mkdirSync, readFileSync, writeFileSync, symlinkSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { join, posix } from 'node:path'
import { pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

export function changedPackages(before, after) {
  for (const key of Object.keys(before)) assert.ok(Object.hasOwn(after, key), '禁止增量删除依赖')
  return Object.keys(after).filter(key => key && !isDeepStrictEqual(before[key], after[key])).sort().map(key => {
    const next = after[key]
    assert.match(key, /^node_modules\/[a-z0-9][a-z0-9._-]*$/)
    assert.ok(next.integrity && !next.dev && !next.optional && !next.link && !next.hasInstallScript)
    assert.ok(!next.os && !next.cpu && !before[key]?.bin)
    assert.ok(!Object.keys(after).some(k => k.startsWith(key + '/')))
    return key
  })
}

const json = path => JSON.parse(readFileSync(path, 'utf8'))

export function copyDelta(before, after, dest, link = symlinkSync) {
  const changes = changedPackages(before, after)
  assert.equal(changes.length, 44)
  assert.ok(changes.includes('node_modules/cos-nodejs-sdk-v5'))
  const bin = join(dest, 'node_modules/.bin')
  mkdirSync(bin, { recursive: true })
  for (const key of changes) {
    const src = join('backend', key)
    const target = join(dest, key)
    const installed = json(join(src, 'package.json'))
    assert.equal(installed.name, key.slice('node_modules/'.length))
    assert.equal(installed.version, after[key].version)
    cpSync(src, target, { recursive: true, verbatimSymlinks: true })
    if (before[key]) writeFileSync(join(target, '.wh..wh..opq'), '')
    for (const [command, file] of Object.entries(after[key].bin || {})) {
      assert.match(command, /^[a-z0-9_-]+$/)
      assert.ok(!posix.isAbsolute(file) && !file.split('/').includes('..'))
      link(posix.join('..', installed.name, file), join(bin, command))
    }
  }
  // 清除下层 npm 隐藏缓存，不能把测试环境的开发依赖清单带入生产。
  writeFileSync(join(dest, 'node_modules/.wh..package-lock.json'), '')
  cpSync('backend/package.json', join(dest, 'package.json'))
  console.log('增量打包依赖数量', changes.length)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , previous, dest] = process.argv
  copyDelta(json(previous).packages, json('backend/package-lock.json').packages, dest)
}
