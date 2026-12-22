#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { buildPlanningWindows, slicePlannedWindows } from './lib/novel.js'
import { exportStandardScriptBundle } from './lib/stage1-exporter.js'
import { runValidateScriptFiles } from './lib/stage1-validator.js'
import { compileStandardThreeViewAssets } from './lib/stage2-compiler.js'
import {
  finalAuditStoryboards,
  mergeAllStoryboardPacks,
  qcAndBuildStoryboardEpisode,
  type StoryboardQcProfile,
} from './lib/stage3-qc-runner.js'
import { splitAndIndexSeries } from './lib/stage3-series-splitter.js'
import { runMultiChatOrchestrator } from './lib/stage3-multi-chat.js'
import {
  buildStandaloneStage1Pack,
  buildStandaloneStage2Pack,
  buildStandaloneStage3Pack,
} from './lib/standalone-pack-builders.js'
import {
  inspectStandaloneStudioProgress,
  listRemoteProjectsStandalone,
  listRemoteStylesStandalone,
  pullProjectStandalone,
  pushPackStandalone,
} from './lib/standalone-project-ops.js'
import {
  bindBridgeServer,
  detectAutoLocalServerAuth,
  listServerNovels,
  pullNovelFromServer,
  pushLocalSkillToServer,
  pushNovelToServer,
  requireActiveBridgeAuth,
  resolveStandaloneRemoteAuth,
  syncSkillsBundleFromServer,
} from './lib/standalone-remote-io.js'
import { listAvailableStylePresets } from './lib/standalone-style-and-schema.js'

interface ParsedCliArgs {
  cmd: string
  positional: string[]
  str: (k: string, fallback?: string) => string | undefined
  list: (k: string) => string[]
  num: (k: string) => number | undefined
  numFloat: (k: string) => number | undefined
  bool: (k: string) => boolean
}

function parseCliArgs(argv: string[]): ParsedCliArgs {
  const positional: string[] = []
  const flags = new Map<string, string[] | boolean>()

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const values: string[] = []
      while (i + 1 < argv.length && !argv[i + 1]!.startsWith('--')) {
        values.push(argv[i + 1]!)
        i++
      }
      if (values.length === 0) {
        flags.set(key, true)
      } else {
        const prev = flags.get(key)
        flags.set(key, Array.isArray(prev) ? [...prev, ...values] : values)
      }
    } else {
      positional.push(token)
    }
  }

  const str = (k: string, fallback?: string) => {
    const v = flags.get(k)
    return Array.isArray(v) ? (v[0] ?? fallback) : fallback
  }
  const list = (k: string) => {
    const v = flags.get(k)
    return Array.isArray(v) ? v : []
  }
  const num = (k: string) => {
    const v = str(k)
    return v !== undefined ? Number.parseInt(v, 10) : undefined
  }
  const numFloat = (k: string) => {
    const v = str(k)
    return v !== undefined ? Number.parseFloat(v) : undefined
  }
  const bool = (k: string) => flags.get(k) === true || str(k) === 'true'
  return { cmd: positional[0] || 'help', positional: positional.slice(1), str, list, num, numFloat, bool }
}

function defaultStudioDir(dramaName: string): string {
  const safe = dramaName.trim().replace(/[\\/:*?"<>|]+/gu, '_')
  return path.resolve(process.cwd(), 'data', 'agy-studio', safe)
}

async function main() {
  const { cmd, positional, str, list, num, numFloat, bool } = parseCliArgs(process.argv.slice(2))
  const authOpts = () => ({
    serverUrl: str('server'),
    baseUrl: str('base-url'),
    token: str('token'),
    activeGroup: str('group'),
    online: bool('online'),
    cookieFile: str('cookie-file'),
  })

  if (cmd === 'bind') {
    const serverUrl = str('server') || str('base-url')
    if (!serverUrl) throw new Error('用法：bind --server <站点URL> [--code <一次性绑定码> | --token <个人接入码>] [--group <分组ID>]')
    const bound = await bindBridgeServer({
      serverUrl,
      code: str('code'),
      token: str('token'),
      activeGroup: str('group'),
    })
    if (!bool('no-sync')) {
      const auth = await requireActiveBridgeAuth(authOpts())
      const synced = await syncSkillsBundleFromServer({ auth, force: bool('force') })
      console.log(JSON.stringify({ ...bound, sync: synced }, null, 2))
      return
    }
    console.log(JSON.stringify(bound, null, 2))
    return
  }

  if (cmd === 'sync') {
    if (str('code') && (str('server') || str('base-url'))) {
      await bindBridgeServer({
        serverUrl: (str('server') || str('base-url'))!,
        code: str('code'),
        activeGroup: str('group'),
      })
    }
    const auth = await requireActiveBridgeAuth(authOpts())
    const res = await syncSkillsBundleFromServer({ auth, force: bool('force') })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (cmd === 'push-skill') {
    const stage = str('stage') as 'novel' | 'assets' | 'storyboard' | undefined
    const skillId = str('id') || str('skill')
    if (!stage || !skillId) {
      throw new Error('用法：push-skill --stage <novel|assets|storyboard> --id <skillId> [--as-copy --name "<副本名>"]')
    }
    const auth = await requireActiveBridgeAuth(authOpts())
    const res = await pushLocalSkillToServer({
      auth,
      stage,
      skillId,
      asCopy: bool('as-copy'),
      copyName: str('name'),
    })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (cmd === 'novels') {
    const auth = await requireActiveBridgeAuth(authOpts())
    const novels = await listServerNovels(auth)
    console.log(JSON.stringify({ count: novels.length, novels }, null, 2))
    return
  }

  if (cmd === 'pull-novel') {
    const query = str('novel') || positional[0]
    if (!query) throw new Error('用法：pull-novel --novel <书名或文件名>')
    const auth = await requireActiveBridgeAuth(authOpts())
    const res = await pullNovelFromServer({ auth, novelQuery: query })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (cmd === 'push-novel') {
    const fp = str('file') || positional[0]
    if (!fp) throw new Error('用法：push-novel --file <本地小说.txt> [--title <书名>]')
    const auth = await requireActiveBridgeAuth(authOpts())
    const res = await pushNovelToServer({ auth, filePath: fp, title: str('title') })
    console.log(JSON.stringify(res, null, 2))
    return
  }

  if (cmd === 'styles') {
    const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth()
    if (auth) {
      const remote = await listRemoteStylesStandalone(auth)
      const presets = remote.map(p => ({ id: p.id, value: p.value, name: p.name, promptPreview: p.prefix.slice(0, 90) }))
      console.log(JSON.stringify({ source: auth.baseUrl, count: presets.length, presets }, null, 2))
      return
    }
    const cached = listAvailableStylePresets().map(p => ({ id: p.id, value: p.value, name: p.name, promptPreview: p.prefix.slice(0, 90) }))
    console.log(JSON.stringify({ source: 'cached-or-builtin', count: cached.length, presets: cached }, null, 2))
    return
  }

  if (cmd === 'projects') {
    const auth = await requireActiveBridgeAuth(authOpts())
    const projects = await listRemoteProjectsStandalone(auth)
    console.log(JSON.stringify({ source: auth.baseUrl, count: projects.length, projects }, null, 2))
    return
  }

  if (cmd === 'status') {
    const drama = str('drama')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : (drama ? defaultStudioDir(drama) : '')
    if (!workDir) throw new Error('请提供 --work-dir <dir> 或 --drama <剧名>')
    console.log(JSON.stringify(inspectStandaloneStudioProgress(workDir), null, 2))
    return
  }

  if (cmd === 'chunk-novel') {
    let novelFile = str('novel')
    const drama = str('drama')
    if (!novelFile || !drama) throw new Error('用法：chunk-novel --novel <小说.txt> --drama <剧名> [--work-dir <dir>] [--chapter-start 1 --chapter-end 28]')
    if (!fs.existsSync(path.resolve(novelFile))) {
      const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth()
      if (auth) {
        const pulled = await pullNovelFromServer({ auth, novelQuery: novelFile })
        novelFile = pulled.localPath
      }
    }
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
    console.log(JSON.stringify({ workDir, ...slicePlannedWindows(workDir) }, null, 2))
    return
  }

  if (cmd === 'validate-script') {
    const files = [...positional, ...list('files'), ...(str('file') ? [str('file')!] : [])]
    if (!files.length) throw new Error('用法：validate-script <ep001.md> [ep002.md ...] [--fix-word-count]')
    const res = runValidateScriptFiles(files, bool('fix-word-count'))
    console.log(res.message)
    if (!res.passed) process.exit(1)
    return
  }

  if (cmd === 'export-script-bundle') {
    const title = str('title') || str('drama')
    const outputDir = str('output-dir') || (title ? defaultStudioDir(title) : undefined)
    if (!title || !outputDir || (!str('input-dir') && !str('input-file'))) {
      throw new Error('用法：export-script-bundle (--input-dir <dir> | --input-file <md>) --title <剧名> [--output-dir <dir>] [--fix-word-count]')
    }
    const res = exportStandardScriptBundle({
      inputDir: str('input-dir'),
      inputFile: str('input-file'),
      outputDir,
      title,
      fixWordCount: bool('fix-word-count'),
    })
    console.log(`EXPORT SUCCEEDED -> ${path.resolve(outputDir)}`)
    console.log(JSON.stringify(res, null, 2))
    return
  }

  // Lazy-refresh remote style presets if connected so custom styles always resolve
  const maybeFetchStyles = async () => {
    const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth()
    if (!auth) return undefined
    return await listRemoteStylesStandalone(auth).catch(() => undefined)
  }

  if (cmd === 'pack-stage1') {
    const drama = str('drama')
    const style = str('style')
    if (!drama || !style) throw new Error('用法：pack-stage1 --drama <剧名> --style <画风名或value> [--work-dir <dir>] [--script <剧本.md>]')
    const extraStyles = await maybeFetchStyles()
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    console.log(JSON.stringify(buildStandaloneStage1Pack({
      workDir, dramaName: drama, styleQuery: style, scriptPath: str('script'), outPackPath: str('out'), extraStyles,
    }), null, 2))
    return
  }

  if (cmd === 'compile-assets') {
    const drama = str('drama')
    const style = str('style')
    const assetsPath = str('assets')
    if (!drama || !style || !assetsPath) {
      throw new Error('用法：compile-assets --drama <剧名> --style <画风名或value> --assets <assets-raw目录或JSON> [--script <标准剧本.md>] [--work-dir <dir>]')
    }
    const extraStyles = await maybeFetchStyles()
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    console.log(JSON.stringify(compileStandardThreeViewAssets({
      workDir, dramaName: drama, styleQuery: style, assetsInputPath: assetsPath, scriptPath: str('script'), outPackPath: str('out'), extraStyles,
    }), null, 2))
    return
  }

  if (cmd === 'pack-stage2') {
    const drama = str('drama')
    const assetsPath = str('assets')
    if (!drama || !assetsPath) {
      throw new Error('用法：pack-stage2 --drama <剧名> --assets <资产JSON文件或目录> [--style <画风名或value>] [--script <标准剧本.md>] [--work-dir <dir>]')
    }
    const extraStyles = str('style') ? await maybeFetchStyles() : undefined
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    console.log(JSON.stringify(buildStandaloneStage2Pack({
      workDir, dramaName: drama, styleQuery: str('style'), assetsInputPath: assetsPath, scriptPath: str('script'), outPackPath: str('out'), extraStyles,
    }), null, 2))
    return
  }

  if (cmd === 'split-series') {
    const dramaName = str('drama-name') || str('drama')
    const outDir = str('out-dir')
    const volumes = list('volumes')
    if (!dramaName || !outDir || !volumes.length) {
      throw new Error('用法：split-series --drama-name <剧名> --out-dir <分镜目录> --volumes "<卷标:>剧本1.md" [...] [--batch-size 5]')
    }
    splitAndIndexSeries({
      dramaName,
      outDir,
      volumes,
      batchSize: num('batch-size'),
      leadInHook: str('lead-in-hook'),
    })
    return
  }

  if (cmd === 'qc-storyboard') {
    const outDir = str('out-dir')
    if (!outDir) throw new Error('用法：qc-storyboard --out-dir <目录> (--ep <N> --draft <draft.txt> | --merge-all | --final-audit)')
    const startEp = num('start-ep') ?? 1
    const endEp = num('end-ep') ?? 9999
    const dramaName = str('drama-name') || str('drama') || '短剧'
    if (bool('merge-all')) {
      const outMerged = str('out-merged') || path.join(path.resolve(outDir), `${dramaName}_合并分镜导入包.json`)
      mergeAllStoryboardPacks(outDir, outMerged, startEp, endEp)
      return
    }
    if (bool('final-audit')) {
      finalAuditStoryboards(outDir, startEp, endEp, str('out-merged'))
      return
    }
    const ep = num('ep')
    const draft = str('draft')
    if (!ep || !draft) throw new Error('单集质检请提供 --ep <N> --draft <draft.txt>')
    const profileRaw = str('profile')
    const profile: StoryboardQcProfile = profileRaw === 'fengzi' ? 'fengzi' : 'female'
    qcAndBuildStoryboardEpisode({
      profile,
      dramaName,
      outDir,
      ep,
      draftPath: draft,
      axisPath: str('axis'),
      scriptPath: str('script'),
      title: str('title'),
      extraAssets: list('extra-assets'),
      projectAssetsPath: str('project-assets'),
      maxSpeed: numFloat('max-speed'),
      outTxtPath: str('out-txt'),
      outJsonPath: str('out-json'),
    })
    return
  }

  if (cmd === 'multi-chat') {
    const outDir = str('out-dir')
    if (!outDir) throw new Error('用法：multi-chat --out-dir <目录> [--drama-name <剧名>] [--status | --tick | --launch v1-01 | --verify-all-models]')
    await runMultiChatOrchestrator({
      outDir,
      dramaName: str('drama-name') || str('drama'),
      skillRoot: str('skill-root'),
      profile: str('profile') === 'fengzi' ? 'fengzi' : 'female',
      model: str('model'),
      tick: bool('tick'),
      autoRecoverIdle: bool('auto-recover-idle'),
      maxConcurrent: num('max-concurrent'),
      delaySec: numFloat('delay'),
      launchKeys: list('launch'),
      force: bool('force'),
      verifyAllModels: bool('verify-all-models'),
    })
    return
  }

  if (cmd === 'pack-stage3') {
    const drama = str('drama')
    const merged = str('merged')
    if (!drama || !merged) throw new Error('用法：pack-stage3 --drama <剧名> --merged <merged-pack.json> [--style <画风>] [--work-dir <dir>]')
    const extraStyles = str('style') ? await maybeFetchStyles() : undefined
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    console.log(JSON.stringify(buildStandaloneStage3Pack({
      workDir, dramaName: drama, mergedStoryboardPath: merged, styleQuery: str('style'), outPackPath: str('out'), extraStyles,
    }), null, 2))
    return
  }

  if (cmd === 'pull-project') {
    const proj = str('project')
    if (!proj) throw new Error('用法：pull-project --project <projectId或剧名> [--work-dir <dir>]')
    const auth = await requireActiveBridgeAuth(authOpts())
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(proj)
    console.log(JSON.stringify(await pullProjectStandalone({ auth, projectQuery: proj, workDir }), null, 2))
    return
  }

  if (cmd === 'push-pack') {
    const pack = str('pack')
    if (!pack) throw new Error('用法：push-pack --pack <xxx.drama-pack.json> [--project <id或剧名> | --create --title <剧名>]')
    const auth = await requireActiveBridgeAuth(authOpts())
    console.log(JSON.stringify(await pushPackStandalone({
      auth,
      packPath: pack,
      projectId: str('project'),
      createNew: bool('create') || !str('project'),
      projectTitle: str('title'),
    }), null, 2))
    return
  }

  console.log([
    'drama-bridge 零依赖纯 Node 全流程桥接器（支持远程零源码工作区 & 本机直连）：',
    '  bind --server <URL> [--code <绑定码> | --token <接入码>]   绑定站点并自动同步最新规则',
    '  sync [--force]                                             拉取线上最新三阶段 Skill、TUNING.md 与画风预设',
    '  push-skill --stage <novel|assets|storyboard> --id <id> [--as-copy --name "<名>"] 将修改的 Skill 写回线上',
    '  novels | pull-novel --novel <名> | push-novel --file <txt> 查看/拉取/上传小说原文',
    '  styles | projects | status --drama <剧名>                  查看实时画风、项目列表与磁盘断点进度',
    '  chunk-novel --novel <txt或书名> --drama <剧名>             0-Token 小说拆章建窗（本地不存在时自动从线上拉取）',
    '  slice-windows --drama <剧名>                               合并注册表并物理切出单集原文 episodes_src/',
    '  validate-script <ep001.md ...> [--fix-word-count]          阶段 1 纯 Node 9 重硬门禁剧本校验',
    '  export-script-bundle --input-dir <dir> --title <剧名>      阶段 1 导出 MD/TXT/DOCX 与全剧资产总表',
    '  pack-stage1 --drama <剧名> --style <画风>                  产出 01_剧本包.drama-pack.json',
    '  compile-assets --drama <剧名> --style <画风> --assets <dir> 阶段 2 标准 0.618 三视图纯 Node 编译打包',
    '  pack-stage2 --drama <剧名> --assets <json/dir>             阶段 2 通用零塞词原样直通打包',
    '  pull-project --project <id或剧名>                          拉取定稿剧本 + 真实资产白名单',
    '  split-series --drama-name <剧名> --out-dir <dir> --volumes <md> 多卷剧本拆集与跨集衔接锚点表',
    '  qc-storyboard --out-dir <dir> --ep <N> --draft <txt> [--profile female|fengzi] 阶段 3 纯 Node 14/12 重质检',
    '  pack-stage3 --drama <剧名> --merged <merged.json>          产出 03_分镜包.drama-pack.json',
    '  push-pack --pack <json> [--project <id> | --create]        一键直推新建或无损增量导入小李短剧',
  ].join('\n'))
}

main().catch((err) => {
  console.error(`[drama-bridge ERROR] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
