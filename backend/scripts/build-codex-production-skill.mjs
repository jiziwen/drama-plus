// 维护者构建命令：node backend/scripts/build-codex-production-skill.mjs [项目源码根目录] [技能输出目录]
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { builtinModules, createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(process.argv[2] ?? fileURLToPath(new URL('../../', import.meta.url)))
const outDir = path.resolve(process.argv[3] ?? path.join(root, 'skill'))
const backend = path.join(root, 'backend')
const requireFromSource = createRequire(path.join(backend, 'package.json'))
const esbuild = requireFromSource('esbuild')
const projectLicense = requireFromSource('./package.json').license
const zod = requireFromSource('zod/package.json')
const entry = 'scripts/validate-codex-production.ts'
const scriptName = 'validate-codex-production.mjs'
const result = await esbuild.build({
  absWorkingDir: backend, entryPoints: [entry], bundle: true, write: false, metafile: true,
  format: 'esm', platform: 'node', target: 'node22.13', charset: 'utf8', treeShaking: true,
  preserveSymlinks: true, minifySyntax: true, legalComments: 'inline', outfile: scriptName,
  banner: { js: '// 小李短剧制作包离线工具。源文件标记保留在各模块前。许可证见 ../licenses。' },
})
const output = Object.values(result.metafile.outputs)[0]
const external = output.imports.filter(item => !item.path.startsWith('node:') || !builtinModules.includes(item.path.slice(5)))
if (external.length) throw new Error('发布产物含非 Node 内置导入：' + external.map(x => x.path).join('、'))
const unknown = Object.keys(output.inputs).filter(file => file.includes('node_modules/') && !file.startsWith('node_modules/zod/'))
if (unknown.length) throw new Error('请先核对新增依赖的分发许可：' + unknown.join('、'))
const scripts = path.join(outDir, 'scripts')
const licenses = path.join(outDir, 'licenses')
await Promise.all([mkdir(scripts, { recursive: true }), mkdir(licenses, { recursive: true })])
const notices = [
  '# 工具来源与许可证', '',
  '本目录的声明对应[制作包离线工具](../scripts/' + scriptName + ')。', '',
  '小李短剧（drama-plus）提供制作包契约、分镜渲染与检查实现。后端项目在 package.json 中标注的原始许可证为 '
    + projectLicense + '。[查看许可条款](https://creativecommons.org/licenses/by-nc-sa/4.0/)。',
  '此次分发将后端校验命令及引用模块打包为 Node.js 离线工具，保留了原始模块的署名标记。', '',
  '- Zod ' + zod.version + '，Colin McDonnell，MIT。[原始声明](zod-LICENSE.txt)',
  '- esbuild ' + esbuild.version + '，Evan Wallace，MIT。用于构建。[原始声明](esbuild-LICENSE.txt)', '',
].join('\n')
for (const [pkg, name] of [['zod', 'LICENSE'], ['esbuild', 'LICENSE.md']]) {
  const installed = path.dirname(requireFromSource.resolve(pkg + '/package.json'))
  const license = await readFile(path.join(installed, name), 'utf8')
  await writeFile(path.join(licenses, pkg + '-LICENSE.txt'), license.replaceAll('\r\n', '\n'))
}
await writeFile(path.join(licenses, 'README.md'), notices)
await writeFile(path.join(scripts, scriptName), result.outputFiles[0].contents)
console.log('已生成 ' + path.join(scripts, scriptName) + '（' + output.bytes + ' 字节）。')
