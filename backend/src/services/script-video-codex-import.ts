import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import { parseScriptVideoCodexPackages, validateScriptVideoCodexCatalog, validateScriptVideoCodexStoryboards,
  type ScriptVideoCodexAssetPackage, type ScriptVideoCodexStoryboardPackage } from './script-video-codex-package.js'
import { ScriptVideoStoreError, makeScriptVideoEpisode, normalizeStoredScriptVideoCard, refreshScriptVideoAssetPlan, type ScriptVideoStore, type ScriptVideoProject, type CodexImportBase } from './script-video-store.js'
import { episodeAssetSourceDigest } from './script-video-episode-assets.js'
import { assertScriptVideoFormal, getScriptVideoContentWarnings, ScriptVideoAIError, type ScriptVideoCard } from './script-video-types.js'
import { getScriptVideoMissingVoices } from './script-video-delivery.js'
import { scriptVideoAssetImagePrompt } from './script-video-asset-image-prompt.js'
import { deduplicateCodexTarget, mergeCodexAssetSources, sameCodexAssetVersion } from './script-video-codex-asset-reuse.js'

const requestShape = z.strictObject({
  packages: z.array(z.unknown()).min(1),
  targetProjectId: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u).optional(),
  confirmation: z.string().optional(),
  decisions: z.record(z.string(), z.enum(['keep', 'import'])).optional(),
})
type Kind = 'asset' | 'episode' | 'storyboard'
type Decision = 'keep' | 'import'
type Action = 'add' | 'update' | 'reuse' | 'keep' | 'merge'
type Issue = { code: string; path: string; message: string; severity: 'error' | 'warning' }
type Preview = {
  targetProjectId: string; targetProjectTitle: string; expectedRevision: number; confirmation: string; canCommit: boolean
  changes: { key: string; kind: Kind; label: string; action: Action }[]
  conflicts: { key: string; label: string; message: string; decision?: Decision; localValue?: unknown; incomingValue?: unknown }[]
  issues: Issue[]; episodeIds: string[]; committed?: boolean; projectId?: string
}
export type { Preview as ScriptVideoCodexImportPreview }
type SourceEpisode = ScriptVideoCodexAssetPackage['episodes'][number]
type LocalAsset = ScriptVideoProject['assets'][number]
type LocalEpisode = ScriptVideoProject['episodes'][number]
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value, (_key, item) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item)).digest('hex')
const localId = (kind: string, ...keys: string[]) => 'cx-' + kind + '-' + hash(keys).slice(0, 32)
const keyOf = (kind: Kind, id: string) => kind + ':' + id
// Preserve long source prompts verbatim when the standard layout would exceed the
// existing 16,000-character storage limit; generation can still compose the layout.
const codexImagePrompt = (kind: string, prompt: string, name: string) => {
  const expanded = scriptVideoAssetImagePrompt(kind, prompt, name)
  return expanded.length <= 16000 ? expanded : prompt
}
const persisted = <T>(value: T): T => JSON.parse(JSON.stringify(value))
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const identifiedArray = (v: unknown): v is { id: string }[] => Array.isArray(v) &&
  v.every(i => object(i) && typeof i.id === 'string') && new Set(v.map(i => i.id)).size === v.length

// Compare only fields owned by the source. Match cards and shots by stable ID so a
// source update to a different shot preserves the editor's change to this one.
function reconcileFields(source: unknown, oldSource: unknown, local: unknown, oldLocal: unknown, path: string,
  conflict: (path: string, current: unknown, next: unknown) => Decision | undefined): unknown {
  if (isDeepStrictEqual(source, oldSource)) return local
  if (isDeepStrictEqual(local, oldLocal) || isDeepStrictEqual(local, source)) return source
  if (object(source) && object(oldSource) && object(local) && object(oldLocal)) {
    return Object.fromEntries([...new Set([...Object.keys(oldSource), ...Object.keys(source), ...Object.keys(local)])]
      .map(key => [key, reconcileFields(source[key], oldSource[key], local[key], oldLocal[key], path + '/' + key, conflict)] as const)
      .filter(([, value]) => value !== undefined))
  }
  if (identifiedArray(source) && identifiedArray(oldSource) && identifiedArray(local) && identifiedArray(oldLocal)) {
    const lists = [source, oldSource, local, oldLocal]
    const indexes = lists.map(list => new Map(list.map(item => [item.id, item])))
    const [nextOrder, prevOrder, currentOrder, baseOrder] = lists.map(list => list.map(item => item.id))
    const order = reconcileFields(nextOrder, prevOrder, currentOrder, baseOrder, path + '/order', conflict) as string[]
    return order.flatMap(id => {
      const value = reconcileFields(indexes[0].get(id), indexes[1].get(id), indexes[2].get(id), indexes[3].get(id), path + '/' + id, conflict)
      return value === undefined ? [] : [value]
    })
  }
  return conflict(path, local, source) === 'import' ? source : local
}
function mergeCatalog<T extends { id: string }>(before: T[], incoming: T[] = []) {
  return new Map([...before, ...incoming].map(item => [item.id, item]))
}
function assetFields(a: LocalAsset) {
  return { kind: a.kind, name: a.name, subjectId: a.subjectId, versionLabel: a.versionLabel, assetIdentity: a.assetIdentity,
    aliases: a.aliases, imagePrompt: a.imagePrompt, voiceDescription: a.voiceDescription,
    occurrences: a.occurrences, sourceTitles: a.sourceTitles, sourceEpisodes: a.sourceEpisodes }
}
// Adding another episode's evidence to a shared costume does not modify older
// episodes' matching inputs. Legacy entries without numbered sources remain global.
function changedSourceEpisodes(before: ReturnType<typeof assetFields>, after: ReturnType<typeof assetFields>) {
  const sources = (a: ReturnType<typeof assetFields>) => {
    const { sourceEpisodes, sourceTitles, occurrences, ...definition } = a
    const numbers: number[] = sourceEpisodes ?? []
    const facts = new Map<number, { title?: string; occurrences: unknown[] }>()
    if (numbers.length !== sourceTitles?.length || !numbers.length) return
    numbers.forEach((number, index) => facts.set(number, { title: sourceTitles[index], occurrences: [] }))
    for (const hit of occurrences ?? []) {
      const entry = facts.get(hit.episodeNumber)
      if (!entry) return
      entry.occurrences.push(hit)
    }
    return { definition, facts }
  }
  const old = sources(before), next = sources(after)
  if (!old || !next || !isDeepStrictEqual(persisted(old.definition), persisted(next.definition))) return
  return new Set([...old.facts.keys(), ...next.facts.keys()].filter(number =>
    !isDeepStrictEqual(persisted(old.facts.get(number) ?? null), persisted(next.facts.get(number) ?? null))))
}
function episodeFields(e: LocalEpisode) {
  return { title: e.title, number: e.number, script: e.script, confirmedScript: e.confirmedScript,
    allowedAssetIds: e.allowedAssetIds, storyboardMode: e.storyboardMode }
}
function boardFields(e: LocalEpisode) {
  return { production: e.production, outline: e.codexOutline,
    cards: e.cards.map(({ status, version, videoUrl, videoVersions, assetPlan, ...card }: Record<string, unknown>) => card) }
}
function protectedBoard(e: LocalEpisode) {
  return e.tasks?.some((t: { videoUrl?: string }) => t.videoUrl) ||
    e.cards?.some((card: { videoUrl?: string; videoVersions?: unknown[] }) => card.videoUrl || card.videoVersions?.length)
}
function mapStoryboard(pkg: ScriptVideoCodexStoryboardPackage, projectKey: string, assetId: (sourceId: string) => string,
  localAssets: Map<string, LocalAsset>, episode: LocalEpisode) {
  const mapCard = (id: string) => localId('card', projectKey, pkg.episodeId, id)
  function overrides(shotId: string, ids: string[], usage: 'visual' | 'speaker') {
    const bySubject = new Map<string, string[]>()
    for (const id of ids) {
      const subject = localAssets.get(id)?.subjectId ?? id
      const versions = bySubject.get(subject) ?? []
      versions.push(id)
      bySubject.set(subject, versions)
    }
    // A single manual choice would hide costume transitions; those require evidence in the shot text.
    return [...bySubject.values()].filter(group => group.length === 1)
      .map(([assetId]) => ({ shotId, assetId, usage, scope: 'shot' as const }))
  }
  const outline = pkg.outline.map(card => ({ ...card, id: mapCard(card.id), assetIds: card.assetIds.map(assetId) }))
  const previous = new Map<string, ScriptVideoCard>(episode.cards.map((c: ScriptVideoCard) => [c.id, c]))
  const cards = pkg.cards.map(card => {
    const id = mapCard(card.id)
    const shots = card.shots.map(shot => ({ ...shot, id: localId('shot', projectKey, pkg.episodeId, card.id, shot.id),
      dialogue: [shot.dialogue, ...(shot.soundNotes ?? []).filter(note => !shot.dialogue.includes(note)).map(note => '音效：' + note)].join('\n'),
      evidence: shot.evidence.map(hit => ({ ...hit, assetId: assetId(hit.assetId) })),
      visualAssetIds: (shot.visualAssetIds ?? []).map(assetId), speakerAssetIds: (shot.speakerAssetIds ?? []).map(assetId) }))
    return { ...card, id, assetIds: card.assetIds.map(assetId),
      ...(card.openingAssetIds && { openingAssetIds: card.openingAssetIds.map(assetId) }),
      assetOverrides: shots.flatMap(shot => [
        ...overrides(shot.id, shot.visualAssetIds, 'visual'),
        ...overrides(shot.id, shot.speakerAssetIds, 'speaker'),
      ]),
      shots, status: 'draft' as const, version: (previous.get(id)?.version ?? 0) + 1 }
  })
  Object.assign(episode, { cards, codexOutline: outline, production: pkg.production, outlineConfirmed: true,
    stage: 'production', selectedCardId: cards[0].id, outlineSummaries: Object.fromEntries(outline.map(c => [c.id, c.summary])) })
}

export async function importScriptVideoCodex(store: ScriptVideoStore, payload: unknown, commit: boolean): Promise<Preview> {
  const request = requestShape.safeParse(payload)
  if (!request.success) throw new ScriptVideoStoreError('导入请求无效，请选择制作包后重新预检。')
  const { packages, targetProjectId, decisions = {}, confirmation } = request.data
  const parsed = parseScriptVideoCodexPackages(packages)
  const { projectKey, assetPackage: library, storyboardPackages } = parsed
  const id = targetProjectId ?? localId('project', projectKey)
  const boards = new Map(storyboardPackages.map(item => [item.episodeId, item]))
  return store.codexImport(id, projectKey, library?.title ?? projectKey, !targetProjectId, ({ project, ledger, jobs, extractionActive }) => {
    const preview: Preview = { targetProjectId: id, targetProjectTitle: project.title, expectedRevision: project.revision, canCommit: false, changes: [],
      conflicts: [], issues: [], episodeIds: [], confirmation: hash([id, project.revision, packages, decisions]) }
    const issue = (code: string, path: string, message: string, severity: Issue['severity'] = 'error') => {
      if (!preview.issues.some(item => item.code === code && item.path === path && item.message === message))
        preview.issues.push({ code, path, message, severity })
    }
    if (!library && !ledger.storyboardMode) throw new ScriptVideoStoreError('请先导入同一来源项目的资产包，再导入分镜。', 422, 'CODEX_ASSETS_REQUIRED')
    const catalog = { subjects: mergeCatalog(ledger.catalog.subjects, library?.subjects),
      assets: mergeCatalog(ledger.catalog.assets, library?.assets), episodes: mergeCatalog(ledger.catalog.episodes, library?.episodes) }
    validateScriptVideoCodexCatalog(catalog)
    validateScriptVideoCodexStoryboards(parsed, catalog)
    const before = hash(ledger)
    const changedEpisodes = new Set<string>(), updatedAssets = new Set<string>()
    const updatedSourceEpisodes = new Map<string, Set<number>>()
    const updatedBoards = new Map<string, ReturnType<typeof boardFields>>()
    const deduplicated = deduplicateCodexTarget(project, ledger)
    const mergedAssetIds = new Set(deduplicated.merges.map(merge => merge.id))
    for (const merge of deduplicated.merges) {
      preview.changes.push({ key: 'asset-merge:' + merge.id, kind: 'asset', label: `${merge.name}（${merge.count} 条合为 1 条）`, action: 'merge' })
      updatedAssets.add(merge.id)
    }
    for (const id of deduplicated.episodeIds) changedEpisodes.add(id)
    function change(kind: Kind, sourceId: string, label: string, exists: boolean, same: boolean, conflict?: string): Action {
      const key = keyOf(kind, sourceId)
      let action: Action = same ? 'reuse' : exists ? 'update' : 'add'
      if (conflict) {
        const decision = Object.hasOwn(decisions, key) ? decisions[key] : undefined
        preview.conflicts.push({ key, label, message: conflict, decision })
        if (decision !== 'import') action = 'keep'
      }
      preview.changes.push({ key, kind, label, action })
      return action
    }
    function mergeFields(key: string, label: string, source: Record<string, unknown>, local: Record<string, unknown>, base?: CodexImportBase) {
      if (!base) return source
      return reconcileFields(persisted(source), base.source, persisted(local), base.local ?? base.source, key, (path, current, next) => {
        const decision = Object.hasOwn(decisions, path) ? decisions[path] : undefined
        preview.conflicts.push({ key: path, label, message: '双方均修改了字段 ' + path.slice(key.length + 1),
          localValue: current ?? null, incomingValue: next ?? null, decision })
        return decision
      }) as Record<string, unknown>
    }
    const mode = library?.storyboardMode ?? ledger.storyboardMode!
    const assetIds = new Map<string, string>()
    const localAssets = new Map<string, LocalAsset>(project.assets.map(a => [a.id, a]))
    const subjectIds = new Map<string, string>()
    for (const subject of catalog.subjects.values()) {
      const matches = new Set(project.assets.filter(asset => asset.kind === subject.kind &&
        asset.assetIdentity === subject.name).map(asset => asset.subjectId).filter(Boolean))
      if (matches.size === 1) subjectIds.set(subject.id, [...matches][0])
    }
    const epsByAsset = new Map<string, SourceEpisode[]>()
    for (const ep of catalog.episodes.values()) for (const id of ep.allowedAssetIds) {
      const episodes = epsByAsset.get(id) ?? []
      episodes.push(ep)
      epsByAsset.set(id, episodes)
    }
    const priorEpisodes = new Map(ledger.catalog.episodes.map(ep => [ep.id, ep]))
    const touchedSources = new Set(library?.assets.map(a => a.id))
    const changedSubjects = new Set(library?.subjects.map(s => s.id))
    for (const ep of library?.episodes ?? []) {
      for (const source of [ep, priorEpisodes.get(ep.id)]) if (source)
        for (const key of source.allowedAssetIds) touchedSources.add(key)
    }
    for (const a of catalog.assets.values()) {
      const key = keyOf('asset', a.id)
      const prior = ledger.assets[key]
      const subject = catalog.subjects.get(a.subjectId)!
      const plannedId = prior?.id ?? localId('asset', projectKey, a.id)
      let local = localAssets.get(plannedId)
      let reused = false
      if (!prior && !local) {
        const matches = project.assets.filter(asset => sameCodexAssetVersion(asset, { ...a, kind: subject.kind, assetIdentity: subject.name }))
        if (matches.length > 1) issue('AMBIGUOUS_ASSET', key, '已有资产存在多个同名版本或不同媒体，请先确定使用哪一个。')
        if (matches.length === 1) { local = matches[0]; reused = true }
      }
      const mapped = local?.id ?? plannedId
      assetIds.set(a.id, mapped)
      if (!touchedSources.has(a.id) && !changedSubjects.has(a.subjectId)) continue
      const episodes = epsByAsset.get(a.id) ?? []
      if (local?.subjectId) subjectIds.set(subject.id, local.subjectId)
      const proposed = { kind: subject.kind, name: a.name, subjectId: subjectIds.get(subject.id) ?? localId('subject', projectKey, subject.id),
        versionLabel: a.versionLabel, assetIdentity: subject.name, aliases: a.aliases, imagePrompt: a.imagePrompt,
        voiceDescription: a.voiceDescription, sourceTitles: episodes.map(ep => ep.title), sourceEpisodes: episodes.map(ep => ep.number),
        occurrences: episodes.flatMap(ep => ep.evidence.filter(hit => hit.assetId === a.id).map(hit =>
          ({ label: hit.label, quote: hit.quote, offset: hit.offset, sceneId: hit.sceneId, sourceTitle: ep.title, episodeNumber: ep.number }))) }
      const sourceHash = hash(proposed)
      const same = !!local && prior?.sourceHash === sourceHash
      // Upgrade old raw prompts only when no one has edited the imported value.
      if (same && local && prior?.base && !prior.base.local && local.imagePrompt === a.imagePrompt) {
        const expanded = codexImagePrompt(local.kind, local.imagePrompt, local.name)
        if (expanded !== local.imagePrompt) {
          local.imagePrompt = expanded
          prior.base.local = { ...(prior.base.local ?? prior.base.source), imagePrompt: expanded }
          updatedAssets.add(mapped)
          preview.changes.push({ key, kind: 'asset', label: a.name, action: 'update' })
          continue
        }
      }
      const conflict = prior && !local ? '上次导入的资产已在目标项目删除。'
        : undefined
      if ((reused || mergedAssetIds.has(mapped)) && local) {
        const beforeSources = hash([local.occurrences, local.sourceEpisodes, local.sourceTitles])
        mergeCodexAssetSources(local, proposed)
        if (beforeSources !== hash([local.occurrences, local.sourceEpisodes, local.sourceTitles])) {
          updatedAssets.add(mapped)
          updatedSourceEpisodes.set(mapped, new Set(episodes.map(ep => ep.number)))
        }
        preview.changes.push({ key, kind: 'asset', label: a.name, action: 'reuse' })
        ledger.assets[key] = { id: mapped, sourceHash, base: { source: persisted(proposed), local: persisted(assetFields(local)) } }
        continue
      }
      const action = change('asset', a.id, a.name, !!local, same, conflict)
      if (action === 'reuse') continue
      if (action === 'add' || action === 'update') {
        if (local) {
          const previousFields = assetFields(local)
          const merged = mergeFields(key, a.name, proposed, previousFields, prior?.base)
          for (const field of Object.keys(proposed)) if (!Object.hasOwn(merged, field)) delete local[field]
          if (merged.imagePrompt === proposed.imagePrompt) merged.imagePrompt = codexImagePrompt(subject.kind, proposed.imagePrompt, a.name)
          Object.assign(local, merged)
          const affected = changedSourceEpisodes(previousFields, assetFields(local))
          if (affected) updatedSourceEpisodes.set(mapped, affected)
        }
        else { local = { id: mapped, image: '', imageStatus: 'pending', ...proposed, imagePrompt: codexImagePrompt(subject.kind, proposed.imagePrompt, a.name) }; project.assets.push(local); localAssets.set(mapped, local) }
        updatedAssets.add(mapped)
      }
      if (local) {
        ledger.assets[key] = { id: mapped, sourceHash, base: { source: persisted(proposed), local: persisted({ ...proposed, imagePrompt: codexImagePrompt(subject.kind, proposed.imagePrompt, a.name) }) } }
      }
      else issue('ASSET_DELETED', key, '所依赖的目标资产已删除，请选择采用制作包以恢复。')
    }
    const assetId = (key: string) => {
      const mapped = assetIds.get(key)
      if (!mapped || !localAssets.has(mapped)) throw new ScriptVideoStoreError('素材尚未导入：' + key, 422, 'CODEX_ASSETS_REQUIRED')
      return mapped
    }
    const episodesToImport = new Set([...(library?.episodes ?? []).map(ep => ep.id), ...boards.keys()])
    for (const source of catalog.episodes.values()) {
      if (!episodesToImport.has(source.id)) continue
      const key = keyOf('episode', source.id)
      const saved = ledger.episodes[key]
      let ep = saved && project.episodes.find(x => x.id === saved.id)
      let collision = false
      if (!saved) {
        const candidates = project.episodes.filter(x => x.number === source.number && !Object.values(ledger.episodes).some(r => r.id === x.id))
        if (candidates.length > 1) issue('AMBIGUOUS_EPISODE', key, '目标有多个相同集号，请先整理分集。')
        if (candidates.length === 1) { ep = candidates[0]; collision = !!(ep.script || ep.cards.length) }
      }
      const mapped = ep?.id ?? saved?.id ?? localId('episode', projectKey, source.id)
      // An explicitly restored episode has no local version to reconcile.
      const prior = ep ? saved : undefined
      const allowedAssetIds = source.allowedAssetIds.map(assetId)
      const proposed = { title: source.title, number: source.number, script: source.script, confirmedScript: source.script, allowedAssetIds, storyboardMode: mode }
      const sourceHash = hash(proposed)
      const previousScript = ep?.confirmedScript
      const same = !!ep && sourceHash === saved?.sourceHash
      const conflict = collision ? '目标已有相同集号。请确认使用现有分集或采用制作包正文。'
        : saved && !ep ? '上次导入的分集已在目标项目删除。'
        : undefined
      const action = change('episode', source.id, source.title, !!ep, same, conflict)
      if (action === 'add' || action === 'update') {
        if (!ep) { ep = makeScriptVideoEpisode(mapped); project.episodes.push(ep) }
        if (ep.cards.length && ep.confirmedScript !== source.script && !boards.has(source.id))
          issue('BOARD_SOURCE_CHANGED', key, '分集已有正式分镜，更新正文时请一并提交对应新版分镜。')
        Object.assign(ep, mergeFields(key, source.title, proposed, episodeFields(ep), prior?.base), { confirmed: true })
        if (ep.script !== ep.confirmedScript)
          issue('SCRIPT_CONFIRMATION_MISMATCH', key, '剧本和确认原文的选择不一致，请统一两项选择。')
        ep.assetSourceDigest = episodeAssetSourceDigest(ep.confirmedScript)
        changedEpisodes.add(mapped)
      }
      if (!ep) { issue('EPISODE_DELETED', key, '该分集已删除，请选择采用制作包以恢复。'); continue }
      preview.episodeIds.push(mapped)
      const entry = ledger.episodes[key] = { ...prior, id: mapped, sourceHash }
      if (action !== 'reuse') entry.base = { source: persisted(proposed) }
      const board = boards.get(source.id)
      if (board) {
        const sourceHash = hash(board)
        const same = prior?.boardHash === sourceHash && !!ep.cards.length
        const conflict = !same && ep.cards.length && !prior?.boardBase
          ? '现有分镜已有本地编辑，采用制作包会替换本集分镜。' : undefined
        const boardAction = change('storyboard', source.id, source.title, !!ep.cards.length, same, conflict)
        if ((boardAction === 'keep' || boardAction === 'reuse') && ep.cards.length && previousScript !== ep.confirmedScript)
          issue('BOARD_SOURCE_CHANGED', key, '保留的分镜对应旧剧本，请选择相同版本的正文和分镜。')
        if (boardAction === 'add' || boardAction === 'update') {
          if (ep.confirmedScript !== source.script || ep.script !== source.script)
            issue('BOARD_SCRIPT_MISMATCH', key, '保留的本地剧本与分镜的原文不同。')
          if (protectedBoard(ep)) issue('VIDEO_HISTORY', key, '分集含视频任务或成片记录，请导入新项目以保留原有成片。')
          const previous = boardFields(ep)
          mapStoryboard(board, projectKey, assetId, localAssets, ep)
          const incoming = persisted(boardFields(ep))
          const merged = mergeFields(keyOf('storyboard', source.id), source.title, incoming, previous, prior?.boardBase)
          ep.production = merged.production
          ep.codexOutline = merged.outline
          const versions = new Map(ep.cards.map((c: ScriptVideoCard) => [c.id, c.version]))
          ep.cards = (merged.cards as ScriptVideoCard[]).map(card => ({ ...card, status: 'draft', version: versions.get(card.id) || 1 }))
          ep.selectedCardId = ep.cards[0]?.id ?? ''
          entry.boardBase = { source: incoming }
          changedEpisodes.add(mapped)
          updatedBoards.set(source.id, boardFields(ep))
        }
        if (boardAction !== 'reuse') {
          entry.boardHash = sourceHash
          entry.boardRulesVersion = board.rulesVersion
        }
      }
      if (updatedBoards.has(source.id)) {
        const allowedAssetIds = ep.allowedAssetIds && new Set<string>(ep.allowedAssetIds)
        for (const card of ep.cards) {
          normalizeStoredScriptVideoCard(card, project.assets, ep.production, ep.production.stylePreset ?? project.settings?.stylePreset, allowedAssetIds)
        }
      }
      refreshScriptVideoAssetPlan(ep, project.assets)
      if (!ep.cards.length) {
        for (const evidence of source.evidence) {
          const asset = localAssets.get(assetId(evidence.assetId))
          if (evidence.usage === 'visual' && asset && !asset.image)
            issue('IMAGE_PENDING', key + '/' + evidence.assetId, '待制作图片：' + asset.name, 'warning')
          if (evidence.usage === 'speaker' && asset && !asset.voiceAudio && asset.voiceMode !== 'model')
            issue('VOICE_PENDING', key + '/' + evidence.assetId, '待补参考音频：' + asset.name, 'warning')
        }
        continue
      }
      const args = { script: ep.confirmedScript, assets: project.assets, production: ep.production, cards: ep.cards, episodeNumber: ep.number }
      try { assertScriptVideoFormal(args) } catch (e) {
        if (!(e instanceof ScriptVideoAIError)) throw e
        for (const item of e.issues) issue(item.code, key + '/' + (item.cardId ?? ''), item.message)
      }
      for (const item of getScriptVideoContentWarnings(args)) if (!item.code.startsWith('ASSET_PLAN_'))
        issue(item.code, key + '/' + (item.cardId ?? ''), item.message, 'warning')
      for (const p of ep.assetPlan.issues) {
        const media = p.code === 'ASSET_PLAN_MISSING' && p.usage === 'visual' && p.candidateIds.length === 1 &&
          project.assets.some(a => a.id === p.candidateIds[0] && !a.image)
        issue(media ? 'IMAGE_PENDING' : p.code, key + '/' + [p.cardId, p.shotId].filter(Boolean).join('/'), p.message, media ? 'warning' : 'error')
      }
      for (const card of ep.cards) {
        if (updatedBoards.has(source.id)) for (const [index, shot] of (card.shots as ScriptVideoCard['shots']).entries()) {
          const recalculated = card.assetPlan?.shots[index]
          if (!recalculated) continue
          for (const field of ['visualAssetIds', 'speakerAssetIds'] as const) {
            if (!isDeepStrictEqual([...(shot[field] ?? [])].sort(), [...recalculated[field]].sort()))
              issue('SHOT_BINDING_MISMATCH', key + '/' + card.id + '/' + shot.id, '逐镜重算与制作包的' +
                (field === 'visualAssetIds' ? '画面' : '发声') + '版本不符，请核对该镜头的文字和绑定。')
          }
        }
        const missing = getScriptVideoMissingVoices(card, project.assets, { cast: ep.production?.characters, stylePreset: ep.production?.stylePreset })
        if (missing.length) issue('VOICE_PENDING', key + '/' + card.id, '待补参考音频：' + missing.join('、'), 'warning')
      }
    }
    ledger.catalog = { subjects: [...catalog.subjects.values()], assets: [...catalog.assets.values()], episodes: [...catalog.episodes.values()] }
    ledger.storyboardMode = mode
    if (library) { ledger.genre = library.genre; ledger.title = library.title; ledger.rulesVersion = library.rulesVersion }
    const affectsEpisode = (ep: LocalEpisode, assetId: string) => {
      const scope = updatedSourceEpisodes.get(assetId)
      return updatedAssets.has(assetId) && (!scope || scope.has(ep.number))
    }
    // Shared metadata may affect a board outside this partial delivery. Recompute its plan only when it uses a touched asset.
    for (const ep of project.episodes) {
      if (preview.episodeIds.includes(ep.id) || !ep.storyboardMode || !ep.allowedAssetIds?.some((a: string) => affectsEpisode(ep, a))) continue
      const plans = ep.cards.map((c: ScriptVideoCard) => c.assetPlan)
      refreshScriptVideoAssetPlan(ep, project.assets)
      for (const [index, card] of ep.cards.entries()) {
        // The saved plan omits optional undefined fields from the in-memory planner.
        const next = card.assetPlan && persisted(card.assetPlan)
        if (!isDeepStrictEqual(next, plans[index])) card.version++
      }
    }
    const changed = before !== hash(ledger) || !!updatedAssets.size || !!changedEpisodes.size
    const affectedEpisodes = new Set([...changedEpisodes, ...project.episodes.filter(ep =>
      ep.allowedAssetIds?.some((id: string) => affectsEpisode(ep, id)) ||
      ep.cards.some((card: ScriptVideoCard) => card.assetIds.some(id => affectsEpisode(ep, id)))).map(ep => ep.id)])
    const busy = jobs.some(job => ['queued', 'running'].includes(job.status) && affectedEpisodes.has(job.episodeId)) ||
      project.episodes.some(ep => affectedEpisodes.has(ep.id) &&
        (ep.tasks?.some((t: { status: string }) => t.status === 'processing') || store.queue.list(project.id, ep.id).length)) ||
      Boolean(updatedAssets.size && (extractionActive || project.assets.some(a => updatedAssets.has(a.id) &&
        (a.imageStatus === 'generating' || a.imageStatus === 'delivery_pending'))))
    if (changed && busy) issue('PROJECT_BUSY', 'project', '目标素材或分集有活动任务，结束后请重新预检。')
    preview.canCommit = !preview.issues.some(i => i.severity === 'error') && preview.conflicts.every(c => c.decision)
    if (commit) {
      const replay = !changed && !!confirmation && ledger.lastCommit?.confirmation === confirmation && ledger.lastCommit.revision === project.revision
      if (!confirmation || confirmation !== preview.confirmation && !replay)
        throw new ScriptVideoStoreError('目标或选择已变化，请重新预检。', 409, 'CODEX_PREVIEW_CHANGED')
      if (!preview.canCommit) throw new ScriptVideoStoreError('请先处理预检冲突和错误。', 409, 'CODEX_IMPORT_BLOCKED')
      preview.committed = true
      preview.projectId = id
      if (changed) ledger.lastCommit = { revision: project.revision + 1, confirmation }
    }
    return { result: preview, commit: commit && changed, afterWrite: () => {
      for (const [sourceId, beforeSave] of updatedBoards) {
        const record = ledger.episodes[keyOf('episode', sourceId)]
        const local = boardFields(project.episodes.find(ep => ep.id === record.id))
        if (record.boardBase) {
          const normalized = reconcileFields(persisted(local), persisted(beforeSave),
            record.boardBase.source, persisted(beforeSave), '', () => 'keep') as Record<string, unknown>
          if (!isDeepStrictEqual(normalized, record.boardBase.source)) record.boardBase.local = normalized
        }
      }
    } }
  })
}
