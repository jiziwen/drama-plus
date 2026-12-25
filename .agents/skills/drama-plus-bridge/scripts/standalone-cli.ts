#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { buildPlanningWindows, slicePlannedWindows } from './lib/novel.js'
import { delegateToWorkspaceSkillScript } from './lib/skill-script-delegate.js'
import {
  buildStandaloneStage1Pack,
  buildStandaloneStage2Pack,
  buildStandaloneStage3Pack,
} from './lib/standalone-pack-builders.js'
import {
  createStandalonePatchTransport,
  inspectStandaloneStudioProgress,
  listRemoteProjectsStandalone,
  listRemoteStylesStandalone,
  pullProjectStandalone,
  pushPackStandalone,
} from './lib/standalone-project-ops.js'
import {
  dispatchLivePatchCliCommand,
} from './lib/standalone-live-patch.js'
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
import {
  listAvailableStylePresets,
  saveCachedStylePresets,
} from './lib/standalone-style-and-schema.js'

interface ParsedCliArgs {
  cmd: string
  positional: string[]
  rawSubArgs: string[]
  str: (k: string, fallback?: string) => string | undefined
  num: (k: string) => number | undefined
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
      if (values.length === 0) flags.set(key, true)
      else {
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
  const num = (k: string) => {
    const v = str(k)
    return v !== undefined ? Number.parseInt(v, 10) : undefined
  }
  const bool = (k: string) => flags.get(k) === true || str(k) === 'true'
  return {
    cmd: positional[0] || 'help',
    positional: positional.slice(1),
    rawSubArgs: argv.slice(1),
    str,
    num,
    bool,
  }
}

function defaultStudioDir(dramaName: string): string {
  const safe = dramaName.trim().replace(/[\\/:*?"<>|]+/gu, '_')
  return path.resolve(process.cwd(), 'data', 'agy-studio', safe)
}

async function main() {
  const { cmd, positional, rawSubArgs, str, num, bool } = parseCliArgs(process.argv.slice(2))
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

  const maybeFetchStyles = async () => {
    const auth = resolveStandaloneRemoteAuth(authOpts()) ?? await detectAutoLocalServerAuth()
    if (!auth) return undefined
    const styles = await listRemoteStylesStandalone(auth).catch(() => undefined)
    if (styles?.length) saveCachedStylePresets(styles)
    return styles
  }

  // --------------------------------------------------------------------------
  // Skill-specific convenience subcommands: dynamically delegate to local
  // .agents/skills/<stage>/<skill>/scripts/*.mjs (zero hardcoded Skill logic!)
  // --------------------------------------------------------------------------
  if (cmd === 'validate-script') {
    delegateToWorkspaceSkillScript({
      stageFolder: '01-script',
      preferredSkillIds: [str('skill'), 'female-novel-to-script', 'novel-to-standard-script'],
      scriptName: 'validate_script.mjs',
      rawArgs: rawSubArgs,
    })
  }

  if (cmd === 'export-script-bundle') {
    delegateToWorkspaceSkillScript({
      stageFolder: '01-script',
      preferredSkillIds: [str('skill'), 'female-novel-to-script', 'novel-to-standard-script'],
      scriptName: 'export_bundle.mjs',
      rawArgs: rawSubArgs,
    })
  }

  if (cmd === 'compile-assets') {
    await maybeFetchStyles()
    delegateToWorkspaceSkillScript({
      stageFolder: '02-assets',
      preferredSkillIds: [str('skill'), 'drama-asset-pack'],
      scriptName: 'compile_and_pack.mjs',
      rawArgs: rawSubArgs,
    })
  }

  if (cmd === 'split-series') {
    const preferred = str('profile') === 'fengzi' ? 'fengzi-storyboard-pack' : 'female-storyboard-pack'
    delegateToWorkspaceSkillScript({
      stageFolder: '03-storyboard',
      preferredSkillIds: [str('skill'), preferred, 'fengzi-storyboard-pack'],
      scriptName: 'split_and_index_series.mjs',
      rawArgs: rawSubArgs,
    })
  }

  if (cmd === 'qc-storyboard') {
    const preferred = str('profile') === 'fengzi' ? 'fengzi-storyboard-pack' : 'female-storyboard-pack'
    delegateToWorkspaceSkillScript({
      stageFolder: '03-storyboard',
      preferredSkillIds: [str('skill'), preferred, 'fengzi-storyboard-pack'],
      scriptName: 'qc_and_pack.mjs',
      rawArgs: rawSubArgs,
    })
  }

  if (cmd === 'multi-chat') {
    const preferred = str('profile') === 'fengzi' ? 'fengzi-storyboard-pack' : 'female-storyboard-pack'
    delegateToWorkspaceSkillScript({
      stageFolder: '03-storyboard',
      preferredSkillIds: [str('skill'), preferred, 'fengzi-storyboard-pack'],
      scriptName: 'multi_chat_orchestrator.mjs',
      rawArgs: rawSubArgs,
    })
  }

  // --------------------------------------------------------------------------
  // Neutral drama-pack-v1 builders & remote project sync/push
  // --------------------------------------------------------------------------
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
    if (!proj) throw new Error('用法：pull-project --project <projectId或剧名> [--work-dir <dir>] [--sync-local]')
    const auth = await requireActiveBridgeAuth(authOpts())
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(proj)
    console.log(JSON.stringify(await pullProjectStandalone({
      auth,
      projectQuery: proj,
      workDir,
      syncLocalEpisodeFiles: bool('sync-local'),
    }), null, 2))
    return
  }

  if (cmd === 'push-pack') {
    const pack = str('pack')
    if (!pack) throw new Error('用法：push-pack --pack <xxx.drama-pack.json> [--project <id或剧名> | --create --title <剧名>] [--episodes <1,2-4>]')
    const auth = await requireActiveBridgeAuth(authOpts())
    console.log(JSON.stringify(await pushPackStandalone({
      auth,
      packPath: pack,
      projectId: str('project'),
      createNew: bool('create') || !str('project'),
      projectTitle: str('title'),
      episodesFilter: str('episodes') || str('episode'),
    }), null, 2))
    return
  }

  if (await dispatchLivePatchCliCommand({
    cmd,
    getTransport: async () => createStandalonePatchTransport(await requireActiveBridgeAuth(authOpts())),
    defaultStudioDir,
    str,
    num,
    bool,
  })) {
    return
  }

  console.log([
    'drama-bridge 零依赖纯 Node 通信与打包底座（各流派校验/编译规则已完全解耦至各 Skill 自带 scripts/*.mjs）：',
    '  bind --server <URL> [--code <绑定码> | --token <接入码>]   绑定站点并自动拉取全部规则与执行脚本',
    '  sync [--force]                                             拉取线上最新三阶段 Skill、scripts/*.mjs 与画风预设',
    '  push-skill --stage <novel|assets|storyboard> --id <id> [--as-copy --name "<名>"] 将修改的规则或脚本推回线上',
    '  novels | pull-novel --novel <名> | push-novel --file <txt> 查看/拉取/上传小说原文',
    '  styles | projects | status --drama <剧名>                  查看实时画风、项目列表与磁盘断点进度',
    '  chunk-novel --novel <txt或书名> --drama <剧名>             0-Token 小说拆章建窗',
    '  slice-windows --drama <剧名>                               合并注册表并物理切出单集原文 episodes_src/',
    '  pack-stage1 --drama <剧名> --style <画风>                  产出 01_剧本包.drama-pack.json',
    '  pack-stage2 --drama <剧名> --assets <json/dir>             通用零塞词原样直通产出 02_资产包.drama-pack.json',
    '  pull-project --project <id或剧名>                          拉取定稿剧本 + 真实资产白名单',
    '  pack-stage3 --drama <剧名> --merged <merged.json>          产出 03_分镜包.drama-pack.json',
    '  pull-project --project <id或剧名> [--sync-local]            拉取最新定稿剧本、真实资产白名单与分镜/视频实时快照',
    '  inspect-episode --project <id或剧名> --episode <集号>       实时查看单集最新剧本、各段分镜词与已生成视频保护状态',
    '  patch-script / patch-asset / patch-card                    单集剧本 / 单资产 / 单段分镜精准局部写回（零重置、保视频）',
    '  push-pack --pack <json> [--project <id> | --create]        一键直推新建或无损增量导入小李短剧',
    '  (兼容转发：validate-script / export-script-bundle / compile-assets / split-series / qc-storyboard 动态转发至本地对应 Skill scripts/*.mjs)',
  ].join('\n'))
}

main().catch((err) => {
  console.error(`[drama-bridge ERROR] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
