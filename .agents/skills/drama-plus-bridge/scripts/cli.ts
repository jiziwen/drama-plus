#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { listGlobalSettingsStylePresets } from '../../../../backend/src/services/script-video-global-style.js'
import { buildPlanningWindows, slicePlannedWindows } from './lib/novel.js'
import { buildStage1ScriptPack, buildStage2AssetPack, buildStage3StoryboardPack } from './lib/packs.js'
import { inspectStudioProgress, listDramaProjects, listRemoteStylePresets, pullProjectForStoryboard, pushDramaPackToProject, resolveRemoteAuth } from './lib/project-io.js'

function parseArgs(argv: string[]) {
  const positional: string[] = []
  const flags = new Map<string, string | boolean>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (next && !next.startsWith('--')) {
        flags.set(key, next)
        i++
      } else {
        flags.set(key, true)
      }
    } else {
      positional.push(token)
    }
  }
  const str = (k: string, fallback?: string) => {
    const v = flags.get(k)
    return typeof v === 'string' ? v : fallback
  }
  const num = (k: string) => {
    const v = str(k)
    return v !== undefined ? Number.parseInt(v, 10) : undefined
  }
  const bool = (k: string) => flags.get(k) === true || flags.get(k) === 'true'
  return { cmd: positional[0] || 'help', str, num, bool }
}

function defaultStudioDir(dramaName: string): string {
  const safe = dramaName.trim().replace(/[\\/:*?"<>|]+/gu, '_')
  return path.resolve(process.cwd(), 'data', 'agy-studio', safe)
}

async function main() {
  const { cmd, str, num, bool } = parseArgs(process.argv.slice(2))

  if (cmd === 'styles') {
    const auth = resolveRemoteAuth({ baseUrl: str('base-url'), online: bool('online'), cookieFile: str('cookie-file') })
    if (auth) {
      const remote = await listRemoteStylePresets(auth)
      const presets = remote.filter(p => p.id !== 'empty').map(p => ({ id: p.id, name: p.name, promptPreview: p.prefix.slice(0, 90) }))
      console.log(JSON.stringify({ source: auth.baseUrl, count: presets.length, presets }, null, 2))
      return
    }
    const presets = listGlobalSettingsStylePresets().map(p => ({
      id: p.id,
      value: p.value,
      name: p.name,
      description: p.description,
      promptPreview: p.prefix.slice(0, 90),
    }))
    console.log(JSON.stringify({ source: 'local-sqlite', count: presets.length, presets }, null, 2))
    return
  }

  if (cmd === 'projects') {
    const projects = await listDramaProjects({ baseUrl: str('base-url'), online: bool('online'), cookieFile: str('cookie-file') })
    console.log(JSON.stringify({ count: projects.length, projects }, null, 2))
    return
  }

  if (cmd === 'status') {
    const drama = str('drama')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : (drama ? defaultStudioDir(drama) : '')
    if (!workDir) throw new Error('请提供 --work-dir <dir> 或 --drama <剧名>')
    console.log(JSON.stringify(inspectStudioProgress(workDir), null, 2))
    return
  }

  if (cmd === 'chunk-novel') {
    const novelFile = str('novel')
    const drama = str('drama')
    if (!novelFile || !drama) throw new Error('用法：chunk-novel --novel <小说.txt> --drama <剧名> [--work-dir <dir>] [--chapter-start 1 --chapter-end 28]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    const text = fs.readFileSync(path.resolve(novelFile), 'utf8')
    const res = buildPlanningWindows({
      sourceText: text,
      workDir,
      chapterStart: num('chapter-start'),
      chapterEnd: num('chapter-end'),
      maxWindowChars: num('max-window-chars'),
    })
    console.log(JSON.stringify({
      workDir,
      selectedChapters: res.selectedChapters,
      totalSelectedChars: res.totalSelectedChars,
      windowCount: res.windows.length,
      windows: res.windows,
    }, null, 2))
    return
  }

  if (cmd === 'slice-windows') {
    const drama = str('drama')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : (drama ? defaultStudioDir(drama) : '')
    if (!workDir) throw new Error('用法：slice-windows --work-dir <dir>（或 --drama <剧名>）')
    const res = slicePlannedWindows(workDir)
    console.log(JSON.stringify({ workDir, ...res }, null, 2))
    return
  }

  if (cmd === 'pack-stage1') {
    const drama = str('drama')
    const style = str('style')
    if (!drama || !style) throw new Error('用法：pack-stage1 --drama <剧名> --style <画风名或value> [--work-dir <dir>] [--script <剧本.md>]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    const res = buildStage1ScriptPack({
      workDir,
      dramaName: drama,
      styleQuery: style,
      scriptPath: str('script'),
      outPackPath: str('out'),
    })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (cmd === 'pack-stage2') {
    const drama = str('drama')
    const style = str('style')
    const assetsPath = str('assets')
    if (!drama || !style || !assetsPath) {
      throw new Error('用法：pack-stage2 --drama <剧名> --style <画风名或value> --assets <资产JSON文件或目录> [--script <标准剧本.md>] [--work-dir <dir>]')
    }
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    const res = buildStage2AssetPack({
      workDir,
      dramaName: drama,
      styleQuery: style,
      assetsInputPath: assetsPath,
      scriptPath: str('script'),
      outPackPath: str('out'),
    })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (cmd === 'pack-stage3') {
    const drama = str('drama')
    const merged = str('merged')
    if (!drama || !merged) throw new Error('用法：pack-stage3 --drama <剧名> --merged <merged-pack.json> [--style <画风>] [--work-dir <dir>]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    const res = buildStage3StoryboardPack({
      workDir,
      dramaName: drama,
      mergedStoryboardPath: merged,
      styleQuery: str('style'),
      outPackPath: str('out'),
    })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (cmd === 'pull-project') {
    const proj = str('project')
    if (!proj) throw new Error('用法：pull-project --project <projectId或剧名> [--online] [--work-dir <dir>] [--base-url URL]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(proj)
    const res = await pullProjectForStoryboard({
      projectQuery: proj,
      workDir,
      baseUrl: str('base-url'),
      online: bool('online'),
      cookieFile: str('cookie-file'),
    })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (cmd === 'push-pack') {
    const pack = str('pack')
    if (!pack) throw new Error('用法：push-pack --pack <xxx.drama-pack.json> [--online] [--project <id或剧名> | --create --title <剧名>]')
    const res = await pushDramaPackToProject({
      packPath: pack,
      projectId: str('project'),
      createNew: bool('create') || !str('project'),
      projectTitle: str('title'),
      baseUrl: str('base-url'),
      online: bool('online'),
      cookieFile: str('cookie-file'),
    })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  console.log([
    'drama-plus-bridge 0-Token 原生桥接 CLI：',
    '  styles                                    列出小李短剧全局画风预设（实时读取 SQLite）',
    '  projects [--base-url URL]                 列出当前项目列表',
    '  status --drama <剧名>                     查看三段独立包磁盘断点进度',
    '  chunk-novel --novel <txt> --drama <剧名>  百万字小说 0-Token 拆章与 ~2.2万字滚动规划窗',
    '  slice-windows --drama <剧名>              合并全局注册表并物理切出单集原文 episodes_src/',
    '  pack-stage1 --drama <剧名> --style <画风> 产出 01_剧本包.drama-pack.json',
    '  pack-stage2 --drama <剧名> --style <画风> --assets <json/dir> 产出 02_资产包.drama-pack.json（含0.618三视图&防400门禁）',
    '  pull-project --project <id或剧名>         拉取定稿剧本 + 真实项目资产白名单（供阶段3分镜使用）',
    '  pack-stage3 --drama <剧名> --merged <json> 产出 03_分镜包.drama-pack.json',
    '  push-pack --pack <json> [--project <id> | --create] 一键直推新建或无损增量导入小李短剧',
  ].join('\n'))
}

main().catch((err) => {
  console.error(`[drama-plus-bridge ERROR] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
