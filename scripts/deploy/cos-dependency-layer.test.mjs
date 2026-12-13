import { test } from 'node:test'
import assert from 'node:assert/strict'
import { changedPackages } from './cos-dependency-layer.mjs'

const pkg = version => ({ version, integrity: 'sha512-abc' })
const before = { '': {}, 'node_modules/keep': pkg('1'), 'node_modules/change': pkg('1') }
const after = { ...before, 'node_modules/change': pkg('2'), 'node_modules/add': pkg('3') }

test('只复制新增或升级的包', () => {
  assert.deepEqual(changedPackages(before, after), ['node_modules/add', 'node_modules/change'])
})

test('拒绝未覆盖的删除、嵌套、安装脚本和路径越界', () => {
  for (const unsafe of [
    before, { ...after, 'node_modules/change/node_modules/sub': pkg('1') },
    { ...after, 'node_modules/x': { ...pkg('1'), hasInstallScript: true } },
    { ...after, 'node_modules/../other': pkg('1') },
  ]) assert.throws(() => changedPackages(after, unsafe))
})
