#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { listGlobalSettingsStylePresets } from '../../../../backend/src/services/script-video-global-style.js'
import { buildPlanningWindows, slicePlannedWindows } from './lib/novel.js'
import { buildStage1ScriptPack, buildStage2AssetPack, buildStage3StoryboardPack } from './lib/packs.js'
import { inspectStudioProgress, listDramaProjects, listRemoteStylePresets, pullProjectForStoryboard, pushDramaPackToProject, resolveLivePatchTransport, resolveRemoteAuth } from './lib/project-io.js'
import { dispatchLivePatchCliCommand } from './lib/standalone-live-patch.js'
import { delegateToWorkspaceSkillScript } from './lib/skill-script-delegate.js'
import {
  bindBridgeServer,
  listServerNovels,
  pullNovelFromServer,
  pushLocalSkillToServer,
  pushNovelToServer,
  requireActiveBridgeAuth,
  syncSkillsBundleFromServer,
} from './lib/standalone-remote-io.js'

function parseArgs(argv: string[]) {
  const positional: string[] = []
  const flags = new Map<string, string | boolean>()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]!
    if (token.startsWith('--')) {
      const key = token.slice(2)
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--')) {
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
  return { cmd: positional[0] || 'help', rest: positional.slice(1), rawSubArgs: argv.slice(1), str, num, bool }
}

function defaultStudioDir(dramaName: string): string {
  const safe = dramaName.trim().replace(/[\\/:*?"<>|]+/gu, '_')
  return path.resolve(process.cwd(), 'data', 'agy-studio', safe)
}

async function main() {
  const { cmd, rest, rawSubArgs, str, num, bool } = parseArgs(process.argv.slice(2))

  if (cmd === 'bind') {
    const serverUrl = str('server') || str('base-url')
    if (!serverUrl) throw new Error('用法：bind --server <URL> [--code <绑定码> | --token <接入码>]')
    const bound = await bindBridgeServer({ serverUrl, code: str('code'), token: str('token'), activeGroup: str('group') })
    if (!bool('no-sync')) {
      const auth = await requireActiveBridgeAuth({ serverUrl, token: str('token'), activeGroup: str('group') })
      const sync = await syncSkillsBundleFromServer({ auth, force: bool('force') })
      console.log(JSON.stringify({ ...bound, sync }, null, 2))
      return
    }
    console.log(JSON.stringify(bound, null, 2))
    return
  }

  if (cmd === 'sync') {
    if (str('code') && (str('server') || str('base-url'))) {
      await bindBridgeServer({ serverUrl: (str('server') || str('base-url'))!, code: str('code'), activeGroup: str('group') })
    }
    const auth = await requireActiveBridgeAuth({ serverUrl: str('server'), baseUrl: str('base-url'), token: str('token'), online: bool('online') })
    console.log(JSON.stringify(await syncSkillsBundleFromServer({ auth, force: bool('force') }), null, 2))
    return
  }

  if (cmd === 'push-skill') {
    const stage = str('stage') as 'novel' | 'assets' | 'storyboard' | undefined
    const skillId = str('id') || str('skill')
    if (!stage || !skillId) throw new Error('用法：push-skill --stage <novel|assets|storyboard> --id <skillId> [--as-copy --name "<副本名>"]')
    const auth = await requireActiveBridgeAuth({ serverUrl: str('server'), baseUrl: str('base-url'), token: str('token'), online: bool('online') })
    console.log(JSON.stringify(await pushLocalSkillToServer({ auth, stage, skillId, asCopy: bool('as-copy'), copyName: str('name') }), null, 2))
    return
  }

  if (cmd === 'novels') {
    const auth = await requireActiveBridgeAuth({ serverUrl: str('server'), baseUrl: str('base-url'), token: str('token'), online: bool('online') })
    const novels = await listServerNovels(auth)
    console.log(JSON.stringify({ count: novels.length, novels }, null, 2))
    return
  }

  if (cmd === 'pull-novel') {
    const query = str('novel') || rest[0]
    if (!query) throw new Error('用法：pull-novel --novel <书名或文件名>')
    const auth = await requireActiveBridgeAuth({ serverUrl: str('server'), baseUrl: str('base-url'), token: str('token'), online: bool('online') })
    console.log(JSON.stringify(await pullNovelFromServer({ auth, novelQuery: query }), null, 2))
    return
  }

  if (cmd === 'push-novel') {
    const fp = str('file') || rest[0]
    if (!fp) throw new Error('用法：push-novel --file <本地小说.txt> [--title <书名>]')
    const auth = await requireActiveBridgeAuth({ serverUrl: str('server'), baseUrl: str('base-url'), token: str('token'), online: bool('online') })
    console.log(JSON.stringify(await pushNovelToServer({ auth, filePath: fp, title: str('title') }), null, 2))
    return
  }

  if (cmd === 'validate-script') {
    delegateToWorkspaceSkillScript({ stageFolder: '01-script', preferredSkillIds: [str('skill'), 'female-novel-to-script', 'novel-to-standard-script'], scriptName: 'validate_script.mjs', rawArgs: rawSubArgs })
  }
  if (cmd === 'export-script-bundle') {
    delegateToWorkspaceSkillScript({ stageFolder: '01-script', preferredSkillIds: [str('skill'), 'female-novel-to-script', 'novel-to-standard-script'], scriptName: 'export_bundle.mjs', rawArgs: rawSubArgs })
  }
  if (cmd === 'compile-assets') {
    delegateToWorkspaceSkillScript({ stageFolder: '02-assets', preferredSkillIds: [str('skill'), 'drama-asset-pack'], scriptName: 'compile_and_pack.mjs', rawArgs: rawSubArgs })
  }
  if (cmd === 'split-series') {
    const pref = str('profile') === 'fengzi' ? 'fengzi-storyboard-pack' : 'female-storyboard-pack'
    delegateToWorkspaceSkillScript({ stageFolder: '03-storyboard', preferredSkillIds: [str('skill'), pref, 'fengzi-storyboard-pack'], scriptName: 'split_and_index_series.mjs', rawArgs: rawSubArgs })
  }
  if (cmd === 'qc-storyboard') {
    const pref = str('profile') === 'fengzi' ? 'fengzi-storyboard-pack' : 'female-storyboard-pack'
    delegateToWorkspaceSkillScript({ stageFolder: '03-storyboard', preferredSkillIds: [str('skill'), pref, 'fengzi-storyboard-pack'], scriptName: 'qc_and_pack.mjs', rawArgs: rawSubArgs })
  }
  if (cmd === 'multi-chat') {
    const pref = str('profile') === 'fengzi' ? 'fengzi-storyboard-pack' : 'female-storyboard-pack'
    delegateToWorkspaceSkillScript({ stageFolder: '03-storyboard', preferredSkillIds: [str('skill'), pref, 'fengzi-storyboard-pack'], scriptName: 'multi_chat_orchestrator.mjs', rawArgs: rawSubArgs })
  }

  if (cmd === 'styles') {
    const auth = resolveRemoteAuth({ baseUrl: str('base-url'), online: bool('online'), cookieFile: str('cookie-file') })
    if (auth) {
      const remote = await listRemoteStylePresets(auth)
      const presets = remote.filter(p => p.id !== 'empty').map(p => ({ id: p.id, name: p.name, promptPreview: p.prefix.slice(0, 90) }))
      console.log(JSON.stringify({ source: auth.baseUrl, count: presets.length, presets }, null, 2))
      return
    }
    const presets = listGlobalSettingsStylePresets().map(p => ({
      id: p.id, value: p.value, name: p.name, description: p.description, promptPreview: p.prefix.slice(0, 90),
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
      sourceText: text, workDir, chapterStart: num('chapter-start'), chapterEnd: num('chapter-end'), maxWindowChars: num('max-window-chars'),
    })
    console.log(JSON.stringify({
      workDir, selectedChapters: res.selectedChapters, totalSelectedChars: res.totalSelectedChars, windowCount: res.windows.length, windows: res.windows,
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

  if (cmd === 'pack-stage1') {
    const drama = str('drama'); const style = str('style')
    if (!drama || !style) throw new Error('用法：pack-stage1 --drama <剧名> --style <画风名或value> [--work-dir <dir>] [--script <剧本.md>]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    console.log(JSON.stringify(buildStage1ScriptPack({ workDir, dramaName: drama, styleQuery: style, scriptPath: str('script'), outPackPath: str('out') }), null, 2))
    return
  }

  if (cmd === 'pack-stage2') {
    const drama = str('drama'); const assetsPath = str('assets')
    if (!drama || !assetsPath) throw new Error('用法：pack-stage2 --drama <剧名> --assets <资产JSON文件或目录> [--style <画风名或value>] [--script <标准剧本.md>] [--work-dir <dir>]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    console.log(JSON.stringify(buildStage2AssetPack({ workDir, dramaName: drama, styleQuery: str('style'), assetsInputPath: assetsPath, scriptPath: str('script'), outPackPath: str('out') }), null, 2))
    return
  }

  if (cmd === 'pack-stage3') {
    const drama = str('drama'); const merged = str('merged')
    if (!drama || !merged) throw new Error('用法：pack-stage3 --drama <剧名> --merged <merged-pack.json> [--style <画风>] [--work-dir <dir>]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(drama)
    console.log(JSON.stringify(buildStage3StoryboardPack({ workDir, dramaName: drama, mergedStoryboardPath: merged, styleQuery: str('style'), outPackPath: str('out') }), null, 2))
    return
  }

  if (cmd === 'pull-project') {
    const proj = str('project')
    if (!proj) throw new Error('用法：pull-project --project <projectId或剧名> [--online] [--work-dir <dir>] [--sync-local] [--base-url URL]')
    const workDir = str('work-dir') ? path.resolve(str('work-dir')!) : defaultStudioDir(proj)
    console.log(JSON.stringify(await pullProjectForStoryboard({ projectQuery: proj, workDir, baseUrl: str('base-url'), online: bool('online'), cookieFile: str('cookie-file'), syncLocalEpisodeFiles: bool('sync-local') }), null, 2))
    return
  }

  if (cmd === 'push-pack') {
    const pack = str('pack')
    if (!pack) throw new Error('用法：push-pack --pack <xxx.drama-pack.json> [--online] [--project <id或剧名> | --create --title <剧名>] [--episodes <1,2-4>]')
    console.log(JSON.stringify(await pushDramaPackToProject({ packPath: pack, projectId: str('project'), createNew: bool('create') || !str('project'), projectTitle: str('title'), baseUrl: str('base-url'), online: bool('online'), cookieFile: str('cookie-file'), episodesFilter: str('episodes') || str('episode') }), null, 2))
    return
  }

  if (await dispatchLivePatchCliCommand({
    cmd,
    getTransport: () => resolveLivePatchTransport({ baseUrl: str('base-url'), online: bool('online'), cookieFile: str('cookie-file') }),
    defaultStudioDir,
    str,
    num,
    bool,
  })) {
    return
  }

  console.log([
    'drama-plus-bridge 0-Token 原生通信与打包底座：',
    '  bind | sync | push-skill                  绑定服务器、双向同步各 Skill 文档与 scripts/*.mjs 执行脚本',
    '  novels | pull-novel | push-novel          线上小说库查询、拉取与上传',
    '  styles | projects | status --drama <剧名> 实时画风预设、项目列表与断点进度',
    '  chunk-novel | slice-windows               百万字小说 0-Token 拆章与单集切片',
    '  pack-stage1 | pack-stage2 | pack-stage3   通用 drama-pack-v1 制作包组装',
    '  pull-project | inspect-episode            拉取项目资产白名单与分镜/视频快照 / 查看单集实时状态',
    '  patch-script | patch-asset | patch-card   单集剧本 / 单资产 / 单段分镜精准局部更新（零重置、保视频）',
    '  push-pack                                 一键直推新建或无损增量导入制作包',
  ].join('\n'))
}

main().catch((err) => {
  console.error(`[drama-plus-bridge ERROR] ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
})
