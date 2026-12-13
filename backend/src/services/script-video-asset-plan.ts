import { declaredSceneRange, scriptVideoSourceAssetMap, scriptVideoCardSceneIds, scriptVideoSceneAssetCandidates, scriptVideoSceneAssetFamily, scriptVideoSceneSectionLocation } from './script-video-asset-bindings.js'
import { buildScriptVideoAssetPackage } from './script-video-asset-package.js'
import { scriptVideoAssetBelongsToEpisode } from './script-video-episode-assets.js'
import { scriptVideoShotHeadings } from './script-video-asset-scope.js'
import { normalizeScriptVideoSceneNumbers } from './script-video-asset-scenes.js'
import { extractChunkSceneManifest } from './script-video-scene-manifest.js'
import { annotateScriptVideoAssets, isScriptVideoCharacterRoleName, type AssetMention } from './script-video-mentions.js'
import { scriptVideoFinalPromptAssetIds } from './script-video-final-prompt-edit.js'
import { resolveScriptVideoMentions, type ScriptVideoAsset, type ScriptVideoCard, type ScriptVideoShot } from './script-video-types.js'

type Asset = ScriptVideoAsset
type Usage = 'visual' | 'speaker' | 'audio'
export type ScriptVideoAssetOverride = { shotId: string; assetId: string; usage?: Usage; scope: 'shot' | 'until-change' }
type ActiveOverride = ScriptVideoAssetOverride & { usage: Usage; originalAssetIds?: string[] }
type PlanCard = ScriptVideoCard & { assetOverrides?: readonly ScriptVideoAssetOverride[] }
type Field = 'action' | 'dialogue' | 'scene' | 'opening' | 'prompt'
type Evidence = { source: 'script' | 'shot' | 'manual'; text: string; start?: number; end?: number; field?: Field }
type Binding = { subjectId: string; assetId: string; usage: Usage; evidence: Evidence[] }
type Issue = {
  code: 'ASSET_PLAN_MISSING' | 'ASSET_PLAN_AMBIGUOUS' | 'ASSET_PLAN_OUTSIDE_EPISODE'
  name: string
  message: string
  sceneId?: string
  cardId?: string
  shotId?: string
  usage?: Usage
  candidateIds: string[]
  evidence: Evidence[]
}
type ShotPlan = { shotId: string; sceneId?: string; visualAssetIds: string[]; speakerAssetIds: string[]; audioAssetIds: string[]; bindings: Binding[] }
type CardPlan = { cardId: string; assetIds: string[]; imageAssetIds: string[]; speakerAssetIds: string[]; audioAssetIds: string[]; openingAssetIds: string[]; shots: ShotPlan[]; issues: Issue[] }
export type ScriptVideoAssetPlan = {
  assetIds: string[]
  scenes: { id: string; title: string; start: number; end: number; assetIds: string[] }[]
  cards: CardPlan[]
  issues: Issue[]
}

const normalize = (value: string) => value.normalize('NFKC').toLowerCase().replace(/\s+/gu, '')
const sameAssetName = (left: string, right: string) => {
  const a = normalize(left), b = normalize(right)
  if (a === b) return true
  if (/[-_]\d+$/u.test(a) || /[-_]\d+$/u.test(b)) return false
  return a.replace(/_/gu, '-') === b.replace(/_/gu, '-')
}
const nameOf = (value: string) => value.trim().replace(/^@/u, '')
const unique = <T>(values: readonly T[]) => [...new Set(values)]

type Use = { name: string; ids: string[]; usage: Usage; evidence: Evidence; clause?: string; explicitVersion?: boolean; override?: ActiveOverride }
type Scope = ReturnType<typeof scriptVideoSourceAssetMap>['scopes'][number]
type PromptBlock = { text: string; start: number }
const actionHeading = /^[ \t]*(?:画面与动作|画面|动作)[：:]/mu
const speechHeading = /^[ \t]*(?:对白(?:[ \t]*[/／][ \t]*音效)?|台词|配音指令|画外音|旁白|心声)[：:]/mu
const endingHeading = /^[ \t]*(?:→衔接(?:至[^：:\r\n]*)?|末镜停在)[ \t]*[：:]/mu
const emotionLine = /^[ \t]*情绪提示[ \t]*[：:][^\r\n]*/gmu
const switchesVersion = /(?:换(?:上|成|作|为)|(?:变|化|切换|转)(?:成|作|为)|恢复成)/u
const shotFormTransition = /(?:换(?:上|成|作|为)|(?:变|化|切换|转|凝|聚|塑|蜕|幻)(?:成|作|为)|化形|成形|凝聚|变身|幻化|蜕变|显化|现出原形|显出原形|形态切换|恢复(?:成|原状|原形))/u

function promptBlocks(card: ScriptVideoCard) {
  const blocks = new Map<number, PromptBlock>()
  if (card.promptNeedsSync || !card.prompt) return blocks
  const headings = scriptVideoShotHeadings(card.prompt)
  const withoutEnding = (text: string) => text.slice(0, endingHeading.exec(text)?.index)
  for (const [position, { index, start }] of headings.entries()) {
    const next = headings[position + 1]
    const text = next ? card.prompt.slice(start, next.start) : withoutEnding(card.prompt.slice(start))
    if (actionHeading.test(text) || speechHeading.test(text)) blocks.set(index, { text, start })
  }
  if (!headings.length && card.shots.length === 1) {
    const text = withoutEnding(card.prompt)
    if (actionHeading.test(text) || speechHeading.test(text)) blocks.set(0, { text, start: 0 })
  }
  return blocks
}

function shotLocation(card: ScriptVideoCard, index: number, sceneIds: string[]) {
  const location = card.scene ?? ''
  const parts = location.split(/\r?\n|[；;](?=[ \t]*(?:场景|地点))/u).filter(text => !!text.trim())
  const ranged = parts.filter(part => {
    const range = declaredSceneRange(part)
    return range && index + 1 >= Number(range[1]) && index + 1 <= Number(range[2] ?? range[1])
  })
  const text = ranged.length === 1 ? ranged[0] : parts.length === 1 && !declaredSceneRange(parts[0]) ? parts[0] : undefined
  const ids = text ? sceneIds.filter(id => {
    if (!/^\d+-\d+(?:\/\d+)?$/u.test(id)) return text.includes(id)
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?:^|[^\\d/])${escaped}(?![\\d/])`, 'u').test(normalizeScriptVideoSceneNumbers(text))
  }) : []
  return { text, id: ids.length === 1 ? ids[0] : sceneIds.length === 1 ? sceneIds[0] : undefined }
}

function makeIssue(code: Issue['code'], name: string, candidateIds: string[], evidence: Evidence[], scope: Pick<Issue, 'sceneId' | 'cardId' | 'shotId' | 'usage'> = {}): Issue {
  const message = code === 'ASSET_PLAN_MISSING' ? `请补齐「${name}」对应的素材。`
    : code === 'ASSET_PLAN_AMBIGUOUS' ? `「${name}」有多个可用素材，请明确使用的主体和版本。`
      : `「${name}」不在本集可用素材中，请确认或添加到本集。`
  return { ...scope, code, message, name, candidateIds, evidence }
}

function shotUses(shot: Pick<ScriptVideoShot, 'action' | 'dialogue'>, assets: Asset[], authored?: PromptBlock): Use[] {
  const visualPrefix = '画面与动作：'
  const speechPrefix = '对白：'
  const action = shot.action ?? ''
  const dialogue = shot.dialogue ?? ''
  const actionEnd = visualPrefix.length + action.length + 1
  const text = (authored?.text ?? visualPrefix + action + '\n' + speechPrefix + dialogue)
    .replace(emotionLine, line => ' '.repeat(line.length))
  const boundary = authored ? speechHeading.exec(text)?.index ?? text.length : actionEnd
  const scan = annotateScriptVideoAssets(text, assets, [], { autoBind: true, detectUnboundSpeakers: true })
  const use = (name: string, ids: string[], usage: Usage, start: number, end: number): Use => {
    const field = authored ? 'prompt' : start < boundary ? 'action' : 'dialogue'
    const offset = authored ? -authored.start : field === 'action' ? visualPrefix.length : boundary + speechPrefix.length
    const boundaries = /[\r\n。！？；，.!?;,]/u
    const clause = text.slice(0, start).split(boundaries).at(-1)! + text.slice(start, end) +
      text.slice(end).split(boundaries, 1)[0]
    return { name: nameOf(name), ids, usage, clause,
      evidence: { source: 'shot', text: text.slice(start, end), field, start: start - offset, end: end - offset } }
  }
  const result = scan.mentions.flatMap((hit: AssetMention) =>
    !hit.literal && hit.usage !== 'context' && (hit.start >= boundary || hit.usage === 'visual')
      ? [use(text.slice(hit.start, hit.end), [hit.id], hit.usage, hit.start, hit.end)] : [])
  for (const problem of scan.problems) {
    for (const hit of problem.occurrences ?? [problem]) {
      const at = text.slice(hit.end)
      // In sound fields an ambiguous token is meaningful only for attribution.
      if (hit.start >= boundary && !/^[ \t]*(?:[（(【\[][^\r\n]*?[）)】\]])?[ \t]*[：:]/u.test(at)) continue
      result.push(use(problem.name, problem.candidateIds ?? [], hit.start < boundary ? 'visual' : 'speaker', hit.start, hit.end))
    }
  }
  for (const name of scan.unboundSpeakers) {
    if (!result.some(item => item.usage === 'speaker' && normalize(item.name) === normalize(name))) {
      result.push({ name, ids: [], usage: 'speaker', evidence: { source: 'shot', field: 'dialogue', text: name } })
    }
  }
  return result
}

function sceneUses(text: string | undefined, scope: Scope | undefined, assets: Asset[], sourceOffset: number): Use[] {
  const places = assets.filter(asset => asset.kind === 'scene')
  // A transition makes all listed locations available to the episode. A shot
  // without a specified location must not inherit a fictional combined place.
  if (!text && scope && scope.locations.length > 1) return []
  const location = (!text && scope?.locations[0]) || scriptVideoSceneSectionLocation(text, scope?.scene)
  if (location) {
    const matches = scriptVideoSceneAssetCandidates(places, location)
    if (matches.length || scope?.scene || /^(?:场景|地点)/u.test(text ?? '')) {
      const heading = scope?.scene?.title
      const at = heading && scope?.text.indexOf(heading)
      const evidence: Evidence = !text && heading && typeof at === 'number' && at >= 0
        ? { source: 'script', text: heading, start: sourceOffset + scope!.scene!.start + at, end: sourceOffset + scope!.scene!.start + at + heading.length }
        : { source: 'shot', field: 'scene', text: text ?? heading ?? location.name }
      return [{ name: location.time ? `${location.name}（${location.time}）` : location.name, ids: matches.map(asset => asset.id),
        usage: 'visual', evidence, explicitVersion: true }]
    }
  }
  if (!scope?.scene) return []
  const matches = scope.scan.mentions.filter(hit => !hit.literal && hit.usage === 'visual' && places.some(asset => asset.id === hit.id))
  const headers = matches.filter(hit => !/[\r\n]/u.test(scope.text.slice(0, hit.start)) ||
    /^[ \t]*(?:场景|地点|场所)[：:]/u.test(scope.text.slice(scope.text.lastIndexOf('\n', hit.start) + 1, hit.start)))
  const hit = headers[0]
  return hit ? [{ name: hit.name, ids: unique(headers.map(item => item.id)), usage: 'visual', explicitVersion: true,
    evidence: { source: 'script', start: sourceOffset + scope.scene.start + hit.start,
      end: sourceOffset + scope.scene.start + hit.end, text: scope.text.slice(hit.start, hit.end) } }] : []
}

function sourceSpeakerCue(scope: Scope, role: string, assets: ReadonlyMap<string, Asset>) {
  const start = scope.text.indexOf(role)
  if (start < 0) return
  return scope.scan.mentions.find(hit => hit.start >= start && hit.end <= start + role.length && !hit.literal &&
    !hit.spoken && !hit.contradictsVisual && assets.get(hit.id)?.kind === 'character' &&
    /^[ \t]*(?:(?:随后|接着|紧接着|旋即|这时|此时|突然|忽然|只听)[ \t]*)*$/u.test(scope.text.slice(start, hit.start)))
}

function declaresNewAppearance(use: Use) {
  if (!use.clause || use.usage !== 'visual') return false
  const at = use.clause.indexOf(use.evidence.text)
  if (at < 0) return false
  const after = use.clause.slice(at + use.evidence.text.length)
  const immediatelyAfter = /^[ \t]*(?:(?:随即|突然|接着|之后|这时)[ \t]*)?((?:换|变|化|转为|切换|恢复成).*)/u.exec(after)?.[1]
  return !!immediatelyAfter && switchesVersion.test(immediatelyAfter) ||
    /^[ \t]*(?:的[ \t]*)?[（(【\[]?[ \t]*尸(?:身|体)/u.test(after) ||
    /尸(?:身|体)(?:造型|形态)?的[ \t]*$/u.test(use.clause.slice(0, at))
}

export function planScriptVideoEpisodeAssets({ script, episodeNumber, assets, cards = [], allowedAssetIds }: {
  script: string
  episodeNumber?: number
  assets: readonly Asset[]
  cards?: readonly PlanCard[]
  allowedAssetIds?: readonly string[]
}): ScriptVideoAssetPlan {
  const all = [...assets]
  const byId = new Map(all.map(asset => [asset.id, asset]))
  const { subjects } = buildScriptVideoAssetPackage(all)
  const byAsset = new Map(subjects.flatMap(subject => subject.versions.map(version => [version.assetId, subject] as const)))
  const permitted = allowedAssetIds && new Set(allowedAssetIds)
  const eligible = all.filter(asset => permitted ? permitted.has(asset.id) : scriptVideoAssetBelongsToEpisode(asset, episodeNumber))
  const eligibleIds = new Set(eligible.map(asset => asset.id))
  const cardExplicitIds = new Set<string>()
  for (const card of cards) {
    const excluded = new Set(card.excludedAssetIds)
    const markExplicit = (id: string) => {
      if (eligibleIds.has(id) && !excluded.has(id)) cardExplicitIds.add(id)
    }
    for (const id of card.manualAssetIds ?? []) markExplicit(id)
    for (const id of card.manualReferenceAssetIds ?? []) markExplicit(id)
    for (const item of card.assetOverrides ?? []) if (item?.assetId) markExplicit(item.assetId)
    for (const req of card.assetBindingRequirements ?? []) if (req?.confirmed && req.assetId) markExplicit(req.assetId)
    if (card.finalPromptEdit) {
      for (const id of scriptVideoFinalPromptAssetIds(card.finalPromptEdit, eligible)) markExplicit(id)
    }
    const texts = [card.prompt, card.opening, ...card.shots.flatMap(shot => [shot.action, shot.dialogue])]
      .filter((text): text is string => typeof text === 'string' && text.includes('@'))
    for (const text of texts) {
      for (const hit of annotateScriptVideoAssets(text, eligible, [], { autoBind: true }).mentions) {
        if (hit.explicit && !hit.literal && hit.usage !== 'context') markExplicit(hit.id)
      }
    }
  }
  const sourceLines = script.split(/[\r\n。！？；]+/u).map(normalize)
  const episodeAssets = !episodeNumber || permitted ? eligible : eligible.filter(asset => {
    if (cardExplicitIds.has(asset.id)) return true
    const subject = byAsset.get(asset.id)!
    if (asset.kind === 'scene' || !subject.versions.some(version => version.assetId !== asset.id && eligibleIds.has(version.assetId))) return true
    if (asset.sourceEpisodes?.includes(episodeNumber) || asset.occurrences?.some(occurrence => occurrence.episodeNumber === episodeNumber)) return true
    const version = subject.versions.find(version => version.assetId === asset.id)!
    const name = normalize(asset.name), base = normalize(subject.name), label = normalize(version.label)
    if (name === base || label === '默认') return true
    return sourceLines.some(line => line.includes(name) || label.length >= 2 && line.includes(base) && line.includes(label))
  })
  const source = scriptVideoSourceAssetMap({ script, episodeNumber, assets: episodeAssets })
  const sourceOffset = script.length - script.trimStart().length
  const byScene = new Map(source.scopes.map(scope => [scope.scene?.id, scope]))
  const inScene = new Map<string | undefined, Set<string>>()
  for (const requirement of source.requirements) {
    const candidates = inScene.get(requirement.sceneId) ?? new Set()
    for (const id of requirement.candidateIds) candidates.add(id)
    inScene.set(requirement.sceneId, candidates)
  }
  const automatic = new Set(source.requirements.flatMap(item => item.candidateIds))
  for (const scope of source.scopes) {
    const sceneId = scope.scene?.id
    const ids = sceneUses(undefined, scope, episodeAssets, sourceOffset).flatMap(use => use.ids)
    if (!ids.length) continue
    const candidates = inScene.get(sceneId) ?? new Set<string>()
    for (const id of ids) {
      candidates.add(id)
      automatic.add(id)
    }
    inScene.set(sceneId, candidates)
  }
  const narratedSpeakers = new Map(source.scopes.map(scope => [scope, new Map(scope.scan.speakers.flatMap(role => {
    const cue = sourceSpeakerCue(scope, role, byId)
    if (!cue) return []
    automatic.add(cue.id)
    return [[role, cue] as const]
  }))]))
  function roleAssets(role: string, speaks = false) {
    const name = normalize(role)
    const candidates = episodeAssets.filter(asset => asset.kind === 'character' || !speaks && asset.kind === 'creature')
    const canonical = candidates.filter(asset => sameAssetName(asset.name, role) ||
      normalize(asset.assetIdentity?.split(/[｜|]/u, 1)[0] ?? '') === name || isScriptVideoCharacterRoleName(asset, role))
    if (canonical.length) return canonical
    const aliases = candidates.filter(asset => asset.aliases?.some(alias => normalize(alias) === name))
    return new Set(aliases.map(asset => byAsset.get(asset.id)?.id ?? asset.id)).size === 1 ? aliases : []
  }
  // Cast lists may name a group or an alias shared by independent people. Only
  // accept such a declaration when every member has verifiable evidence in
  // this scene and an explicit shot binding; never merge their identities.
  function sceneEvidence(scope: Scope, asset: Asset) {
    const sceneId = scope.scene?.id
    return !!sceneId && !!asset.occurrences?.some(item => item.sceneId === sceneId &&
      (!episodeNumber || item.episodeNumber === episodeNumber) && typeof item.offset === 'number' &&
      !!item.quote && script.slice(item.offset, item.offset + item.quote.length) === item.quote)
  }
  function sceneBinding(scope: Scope, asset: Asset, visualOnly = false) {
    const sceneId = scope.scene?.id
    if (!sceneId) return false
    return cards.some(card => {
      const sceneIds = scriptVideoCardSceneIds(card, source.scenes)
      return card.shots.some((shot, index) => shotLocation(card, index, sceneIds).id === sceneId &&
        [...(shot.visualAssetIds ?? []), ...(visualOnly ? [] : shot.speakerAssetIds ?? [])].includes(asset.id))
    })
  }
  function evidencedAndBound(scope: Scope, asset: Asset, visualOnly = false) {
    return sceneEvidence(scope, asset) && sceneBinding(scope, asset, visualOnly)
  }
  function resolvedDeclaration(scope: Scope, role: string): Asset[] {
    const name = normalize(role)
    const characters = episodeAssets.filter(asset => asset.kind === 'character')
    const aliases = characters.filter(asset => asset.aliases?.some(alias => normalize(alias) === name))
    const subjectCount = (items: Asset[]) => new Set(items.map(asset => byAsset.get(asset.id)?.id ?? asset.id)).size
    if (subjectCount(aliases) > 1) {
      // A shared alias in another scene is not automatically the same crowd.
      // Include all candidates with either evidence or a binding here, then
      // require both for every one of those candidates.
      const local = aliases.filter(asset => sceneEvidence(scope, asset) || sceneBinding(scope, asset))
      if (local.length && local.every(asset => evidencedAndBound(scope, asset))) return local
    }
    const match = /^([一二三四五六七八九两2-9])(?:名|位|家|个|只)(.+)$/u.exec(name)
    if (!match) return []
    const number = (value: string) => ({ 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 } as Record<string, number>)[value] ?? Number(value)
    const core = match[2]
    for (let length = core.length; length >= 2; length--) {
      const suffix = core.slice(-length)
      const candidates = characters.filter(asset => [asset.name, ...(asset.aliases ?? [])].some(label => normalize(label).endsWith(suffix)) &&
        asset.occurrences?.some(item => item.sceneId === scope.scene?.id &&
          (!episodeNumber || item.episodeNumber === episodeNumber) && typeof item.offset === 'number' &&
          !!item.quote && script.slice(item.offset, item.offset + item.quote.length) === item.quote))
      if (!candidates.some(asset => normalize(asset.name).endsWith(core)) || subjectCount(candidates) < 2) continue
      const groups = new Map<string, Asset[]>()
      for (const asset of candidates) {
        const key = byAsset.get(asset.id)?.id ?? asset.id
        groups.set(key, [...(groups.get(key) ?? []), asset])
      }
      let total = 0
      for (const versions of groups.values()) {
        const counts = unique(versions.map(asset => {
          const label = normalize(asset.name)
          const count = /([一二三四五六七八九两2-9])(?:名|位|家|个|只)/u.exec(label)
          return count ? number(count[1]) : /群|众|一伙|若干/u.test(label) ? 0 : 1
        }))
        if (counts.length !== 1 || !counts[0] || !versions.some(asset => evidencedAndBound(scope, asset, true))) return []
        total += counts[0]
      }
      return total === number(match[1]) ? candidates : []
    }
    return []
  }
  function unusedVoiceDeclaration(scope: Scope, role: string) {
    const entry = scope.scan.castEntries.find(item => normalize(item.split(/[（(【\[：:]/u, 1)[0]) === normalize(role))
    if (!entry || !/[（(【\[][^）)】\]]*(?:画外|旁白|心声|内心独白|\b(?:V\.?O|O\.?V|O\.?S)\b)[^）)】\]]*[）)】\]]/iu.test(entry)) return false
    const body = scope.text.split(/\r?\n/u).filter(line =>
      !/^[ \t]*(?:人物|出场人物|角色|出场角色|场景|地点|场所|场次|场号|时间|天气|环境|时长|标题)[ \t]*[：:]/u.test(line) &&
      !/^[ \t]*(?:\d+\s*[-‐‑‒–—―]\s*\d+|第[零〇一二三四五六七八九十百两\d]+[场集章幕])(?=$|[^\d])/u.test(line)).join('\n')
    const base = normalize(role.split(/[_｜|]/u, 1)[0])
    return !!base && !normalize(body).includes(base) && !scope.scan.speakers.some(name => normalize(name).includes(base)) &&
      !/(?:画外|旁白|心声|传来.{0,8}声音|耳边.{0,8}(?:声|响))/u.test(body)
  }
  const declared = unique(source.scopes.flatMap(scope => scope.scan.declaredRoles))
  for (const name of declared) for (const asset of roleAssets(name)) automatic.add(asset.id)
  for (const scope of source.scopes) for (const role of scope.scan.declaredRoles)
    for (const asset of resolvedDeclaration(scope, role)) automatic.add(asset.id)
  const manifest = extractChunkSceneManifest(
    { source: { title: '', script, episodeNumber }, offset: 0, end: script.length, text: script, kinds: ['character', 'prop', 'creature'] },
    source.scenes,
  )
  for (const [kind, names] of [
    ['character', manifest.crowdHeadings],
    ['prop', manifest.propHeadings],
    ['creature', manifest.creatureHeadings],
  ] as const) {
    for (const name of names) {
      for (const asset of episodeAssets) {
        if (asset.kind === kind && sameAssetName(asset.name, name)) automatic.add(asset.id)
      }
    }
  }
  const episodeAllowed = permitted ?? automatic
  const issues: Issue[] = []
  for (const scope of source.scopes) {
    const start = sourceOffset + (scope.scene?.start ?? 0)
    const scene = scope.scene ? { sceneId: scope.scene.id } : {}
    const seen = new Set<string>()
    for (const problem of scope.scan.problems) {
      if (problem.type !== 'unknown') continue
      const name = nameOf(problem.name)
      seen.add(normalize(name))
      issues.push(makeIssue('ASSET_PLAN_MISSING', name, [], [{
        source: 'script', text: scope.text.slice(problem.start, problem.end),
        start: start + problem.start, end: start + problem.end,
      }], scene))
    }
    for (const role of unique([...scope.scan.declaredRoles, ...scope.scan.speakers])) {
      if (seen.has(normalize(role)) || narratedSpeakers.get(scope)?.has(role) ||
          roleAssets(role, scope.scan.speakers.includes(role)).length || resolvedDeclaration(scope, role).length ||
          unusedVoiceDeclaration(scope, role)) continue
      const offset = scope.text.indexOf(role)
      issues.push(makeIssue('ASSET_PLAN_MISSING', role, [], [{
        source: 'script', text: role, ...(offset >= 0 && { start: start + offset, end: start + offset + role.length }),
      }], scene))
    }
  }
  const state = new Map<string, string | null>()
  const carried = new Map<string, ActiveOverride>()
  let previousScene: string | undefined
  let previousPlace: string | undefined
  const overrideKey = (item: ActiveOverride) => `${byAsset.get(item.assetId)?.id ?? item.assetId}/${item.usage}`

  const cardPlans = cards.map((card): CardPlan => {
    if (card.preservePromptFormat) {
      const cardIssues: Issue[] = []
      const excluded = new Set(card.excludedAssetIds)
      const rawPrompt = card.finalPromptEdit?.text ?? card.prompt ?? ''
      const mentioned = resolveScriptVideoMentions(rawPrompt, all).mentions
        .map(hit => hit.id)
        .filter(id => byId.has(id) && !excluded.has(id))
      const manual = [
        ...(card.manualAssetIds ?? []),
        ...(card.manualReferenceAssetIds ?? []),
      ].filter(id => byId.has(id) && !excluded.has(id))
      const bound = (card.assetIds ?? []).filter(id => byId.has(id) && !excluded.has(id))
      const orderedIds = unique([...mentioned, ...manual, ...bound])
      const imageAssetIds: string[] = []
      const speakerAssetIds: string[] = []
      const audioAssetIds: string[] = []
      for (const id of orderedIds) {
        const asset = byId.get(id)!
        if (asset.kind === 'audio') {
          if (asset.voiceAudio?.url) audioAssetIds.push(id)
        } else {
          if (asset.image) imageAssetIds.push(id)
          else cardIssues.push(makeIssue('ASSET_PLAN_MISSING', asset.name, [id], [{ source: 'shot', text: '@' + asset.name, field: 'prompt' }], { cardId: card.id, usage: 'visual' }))
          if (asset.kind === 'character' || asset.kind === 'creature') speakerAssetIds.push(id)
        }
      }
      return {
        cardId: card.id,
        assetIds: orderedIds,
        imageAssetIds,
        speakerAssetIds,
        audioAssetIds,
        openingAssetIds: [],
        shots: [],
        issues: cardIssues,
      }
    }
    const cardIssues: Issue[] = []
    const sceneIds = scriptVideoCardSceneIds(card, source.scenes)
    const excluded = new Set(card.excludedAssetIds)
    const directChoices = card.manualAssetIds ?? (card.manuallyAdded ? card.assetIds : [])
    const declaredManual = unique([...directChoices,
      ...(card.assetBindingRequirements ?? []).flatMap(item => item.confirmed && item.assetId ? [item.assetId] : [])])
    const manualReferences = card.manualReferenceAssetIds ?? []
    const editedFinalIds = card.finalPromptEdit
      ? scriptVideoFinalPromptAssetIds(card.finalPromptEdit, all).filter(id => byId.has(id) && !excluded.has(id))
      : []
    const choices = declaredManual.filter(id => byId.has(id) && !excluded.has(id))
    const explicitReferences = unique([...manualReferences, ...editedFinalIds]).filter(id => byId.has(id) && !excluded.has(id))
    const explicitVisual = explicitReferences.length ? annotateScriptVideoAssets(card.prompt ?? '', all, explicitReferences, { autoBind: true }).mentions
      .filter(hit => hit.explicit && !hit.literal && hit.usage === 'visual' && explicitReferences.includes(hit.id)).map(hit => hit.id) : []
    for (const id of declaredManual) if (!excluded.has(id) && !choices.includes(id)) {
      const asset = byId.get(id)
      cardIssues.push(makeIssue(asset ? 'ASSET_PLAN_OUTSIDE_EPISODE' : 'ASSET_PLAN_MISSING',
        asset?.name ?? id, asset ? [id] : [], [{ source: 'manual', text: asset?.name ?? id }], { cardId: card.id }))
    }
    function resolve(use: Use, sceneId?: string, shotId?: string): Binding | undefined {
      const usage = use.usage
      const scope = { cardId: card.id, shotId, sceneId, usage }
      const evidence = [use.evidence]
      const override = use.override && byId.get(use.override.assetId)
      if (use.override && (!override || excluded.has(override.id))) {
        cardIssues.push(makeIssue('ASSET_PLAN_MISSING', override?.name ?? use.override.assetId, override ? [override.id] : [], evidence, scope))
        return
      }
      const named = unique(use.ids).filter(id => byAsset.has(id))
      const confirmations = (card.assetBindingRequirements ?? []).filter(item => usage !== 'audio' &&
        (usage !== 'speaker' || item.kind === 'character' || item.kind === 'creature') && item.confirmed && item.assetId &&
        (!item.sceneId || item.sceneId === sceneId) && (normalize(item.label) === normalize(use.name) ||
          item.candidateIds.some(id => named.includes(id))))
      const known = unique(named.flatMap(id => {
        const subject = byAsset.get(id)!
        const asset = byId.get(id)!
        const specific = use.explicitVersion || sameAssetName(use.name, asset.name) &&
          !sameAssetName(asset.name, subject.name)
        return subject.kind === 'character' && !specific && usage !== 'audio'
          ? subject.versions.map(version => version.assetId) : [id]
      }).concat(confirmations.flatMap(item => item.assetId && byId.has(item.assetId) ? [item.assetId] : [])))
      const candidates = override ? [override.id] : known.filter(id => !excluded.has(id))
      if (known.length && !candidates.length) return
      const usable = candidates.filter(id => {
        if (override || use.evidence.text.startsWith('@') ||
            episodeAllowed.has(id) || declaredManual.includes(id) || editedFinalIds.includes(id)) return true
        return false
      })
      if (!usable.length) {
        if (candidates.length && !use.evidence.text.startsWith('@')) return
        cardIssues.push(makeIssue(candidates.length ? 'ASSET_PLAN_OUTSIDE_EPISODE' : 'ASSET_PLAN_MISSING', use.name, candidates, evidence, scope))
        return
      }
      const subjectIds = unique(usable.map(id => byAsset.get(id)!.id))
      const manual = choices.filter(id => directChoices.includes(id) && usable.includes(id))
      const confirmedIds = unique(confirmations.flatMap(item => item.assetId && usable.includes(item.assetId) ? [item.assetId] : []))
      const prior = subjectIds.length === 1 ? state.get(subjectIds[0]) : undefined
      const change = use.clause && (switchesVersion.test(use.clause) || /换装|换下|尸(?:身|体)|恢复原状/u.test(use.clause))
      const stated = usage === 'visual' && subjectIds.length === 1 && use.clause ? usable.filter(id => {
        const label = byAsset.get(id)!.versions.find(version => version.assetId === id)!.label
        return label !== '默认' && normalize(label).length >= 2 && normalize(use.clause!).includes(normalize(label))
      }) : []
      const singleSubject = subjectIds.length === 1 ? byAsset.get(usable[0]) : undefined
      const namedVersion = singleSubject?.versions.some(version => usable.includes(version.assetId) &&
        sameAssetName(version.name, use.name) && !sameAssetName(version.name, singleSubject.name))
      if (usage === 'visual' && singleSubject?.kind === 'character' && !override && !confirmedIds.length && !manual.length &&
          !namedVersion && !stated.length && (prior === null || declaresNewAppearance(use))) {
        state.set(singleSubject.id, null)
        cardIssues.push(makeIssue('ASSET_PLAN_MISSING', `${singleSubject.name}的新版本`, [], evidence, scope))
        return
      }
      const inEpisode = usable.filter(id => episodeAllowed.has(id))
      const inSource = usable.filter(id => inScene.get(sceneId)?.has(id))
      const choice = confirmedIds.length === 1 ? confirmedIds[0]
        : manual.length === 1 ? manual[0]
          : usable.length === 1 ? usable[0]
            : stated.length === 1 ? stated[0]
              : !change && prior && usable.includes(prior) ? prior
                : !change && inSource.length === 1 ? inSource[0]
                  : !change && inEpisode.length === 1 ? inEpisode[0] : undefined
      if (!choice) {
        if (change) for (const subject of subjectIds) state.delete(subject)
        cardIssues.push(makeIssue('ASSET_PLAN_AMBIGUOUS', use.name, usable, evidence, scope))
        return
      }
      const asset = byId.get(choice)!
      const subject = byAsset.get(choice)!
      if (!use.override && usage === 'visual' && subject.kind === 'character') state.set(subject.id, choice)
      if (usage === 'visual' && !asset.image) {
        cardIssues.push(makeIssue('ASSET_PLAN_MISSING', asset.name, [choice], evidence, scope))
      }
      if (use.evidence.source !== 'manual' && (override || confirmedIds.includes(choice) || manual.includes(choice) || manualReferences.includes(choice))) {
        evidence.push({ source: 'manual', text: asset.name })
      }
      const origin = byScene.get(sceneId)
      const sourceRef = origin?.scan.mentions.find(hit => hit.id === choice && hit.usage === usage && !hit.literal) ??
        origin?.scan.problems.find(problem => problem.usage === usage && problem.candidateIds?.includes(choice)) ??
        (origin && usage === 'speaker' ? [...(narratedSpeakers.get(origin)?.values() ?? [])].find(hit => hit.id === choice) : undefined)
      if (origin && sourceRef) {
        const start = sourceOffset + (origin.scene?.start ?? 0)
        evidence.push({ source: 'script', text: origin.text.slice(sourceRef.start, sourceRef.end),
          start: start + sourceRef.start, end: start + sourceRef.end })
      }
      return { subjectId: subject.id, assetId: choice, usage, evidence }
    }

    const openingPrefix = '←承上：'
    const opening = card.opening ?? ''
    const openingScene = shotLocation(card, 0, sceneIds)
    const openingLocation = scriptVideoSceneSectionLocation(openingScene.text, byScene.get(openingScene.id)?.scene)
    const openingBackgrounds = openingLocation?.time
      ? scriptVideoSceneAssetCandidates(episodeAssets, openingLocation).map(asset => asset.id) : undefined
    const openingFamily = openingLocation?.time ? scriptVideoSceneAssetFamily(all, openingLocation.name).map(asset => asset.id) : []
    const openingUses = opening ? annotateScriptVideoAssets(openingPrefix + opening, all, [], { autoBind: true }).mentions
      .filter(hit => hit.usage === 'visual' && !hit.literal && hit.start >= openingPrefix.length &&
        (!openingFamily.includes(hit.id) || openingBackgrounds?.includes(hit.id))).map(hit => {
        const start = hit.start - openingPrefix.length, end = hit.end - openingPrefix.length
        const text = opening.slice(start, end)
        return { name: nameOf(text), ids: [hit.id], usage: 'visual' as const,
          evidence: { source: 'shot' as const, field: 'opening' as const, text, start, end } }
      }) : []
    const openingAssetIds = unique(openingUses.flatMap(use => resolve(use, openingScene.id)?.assetId ?? []))
    const authored = promptBlocks(card)
    const shots = card.shots.map((shot, index): ShotPlan => {
      const written = authored.get(index)
      const location = shotLocation(card, index, sceneIds)
      const scope = byScene.get(location.id)
      const placeUses = sceneUses(location.text, scope, episodeAssets, sourceOffset)
      const sectionLocation = scriptVideoSceneSectionLocation(location.text, scope?.scene)
      const placeFamily = new Set(sectionLocation?.time && placeUses.length
        ? scriptVideoSceneAssetFamily(all, sectionLocation.name).map(asset => asset.id) : [])
      const places = unique(placeUses.flatMap(use => use.ids.flatMap(id => byAsset.get(id)?.id ?? [])))
      const place = places.length === 1 ? places[0] : undefined
      if (location.id && previousScene && location.id !== previousScene) carried.clear()
      if (place && previousPlace && place !== previousPlace) carried.clear()
      if (location.id) previousScene = location.id
      if (place) previousPlace = place
      const applicable = (card.assetOverrides ?? []).filter(item => item.shotId === shot.id).map((item): ActiveOverride => ({
        ...item, usage: item.usage ?? (byId.get(item.assetId)?.kind === 'audio' ? 'audio' : 'visual'),
      }))
      const byUse = new Map(applicable.map(item => [overrideKey(item), item]))
      const used = new Set<ActiveOverride>()
      const candidates = [
        ...placeUses,
        ...shotUses(shot, all, written).filter(use => !use.ids.length ||
          !use.ids.every(id => placeFamily.has(id) && !manualReferences.includes(id))),
      ]
      const bindings = new Map<string, Binding>()
      function apply(use: Use) {
        const binding = resolve(use, location.id, shot.id)
        if (!binding) return
        const key = `${binding.usage}/${binding.assetId}`
        const previous = bindings.get(key)
        if (previous) previous.evidence.push(...binding.evidence)
        else bindings.set(key, binding)
      }
      if (!location.id && !location.text && sceneIds.length > 1) {
        const relatedScenes = sceneIds.flatMap(id => sceneUses(undefined, byScene.get(id), episodeAssets, sourceOffset))
        const relatedIds = unique(relatedScenes.flatMap(use => use.ids))
        const localSceneOverride = applicable.find(item => item.usage === 'visual' && relatedIds.includes(item.assetId))
        const carriedSceneOverride = !localSceneOverride
          ? [...carried.values()].find(item => item.usage === 'visual' && relatedIds.includes(item.assetId))
          : undefined
        const sceneOverride = localSceneOverride ?? carriedSceneOverride
        if (sceneOverride) {
          if (localSceneOverride) used.add(localSceneOverride)
          const name = byId.get(sceneOverride.assetId)?.name ?? sceneOverride.assetId
          apply({ name, ids: [sceneOverride.assetId], usage: 'visual', evidence: { source: 'manual', text: name }, override: sceneOverride })
        } else {
          cardIssues.push(makeIssue('ASSET_PLAN_AMBIGUOUS', '镜头场景', relatedIds,
            relatedScenes.map(use => use.evidence), { cardId: card.id, shotId: shot.id, usage: 'visual' }))
        }
      }
      for (const use of candidates) {
        const specificity = use.explicitVersion || use.ids.some(id => {
          const candidate = byId.get(id)
          return candidate && sameAssetName(use.name, candidate.name) &&
            !sameAssetName(candidate.name, byAsset.get(id)!.name)
        })
        const keys = unique(use.ids.flatMap(id => {
          const subjectId = byAsset.get(id)?.id
          return subjectId ? [`${subjectId}/${use.usage}`] : []
        }))
        const local = keys.flatMap(key => byUse.get(key) ?? [])
        if (local.length > 1) {
          for (const item of local) used.add(item)
          cardIssues.push(makeIssue('ASSET_PLAN_AMBIGUOUS', use.name, local.map(item => item.assetId), [use.evidence],
            { cardId: card.id, shotId: shot.id, sceneId: location.id, usage: use.usage }))
          continue
        }
        let override = local[0]
        if (override) {
          used.add(override)
          if (specificity) override.originalAssetIds = unique([...(override.originalAssetIds ?? []), ...use.ids])
        }
        else {
          const inherited = keys.flatMap(key => carried.get(key) ?? [])
          const matches = inherited.filter(item => {
            const asset = byId.get(item.assetId)
            const handoff = asset?.kind === 'prop' && /交(?:给|还|出|接)|递给|放下|收起|(?:丢|扔)(?:掉|下)|移交/u.test(use.clause ?? '')
            const continued = use.ids.some(id => id === item.assetId || item.originalAssetIds?.includes(id))
            if (handoff || switchesVersion.test(use.clause ?? '') || specificity && !continued) {
              carried.delete(overrideKey(item))
              return false
            }
            return true
          })
          if (matches.length === 1) override = matches[0]
        }
        apply(override ? { ...use, override } : use)
      }
      for (const override of applicable) {
        const key = overrideKey(override)
        if (!used.has(override)) {
          const name = byId.get(override.assetId)?.name ?? override.assetId
          apply({ name, ids: [override.assetId], usage: override.usage, evidence: { source: 'manual', text: name }, override })
        }
        if (byUse.get(key) === override && override.scope === 'until-change' &&
            [...bindings.values()].some(item => item.usage === override.usage && item.assetId === override.assetId)) {
          carried.set(key, override)
        }
      }
      let effective = [...bindings.values()]
      for (const subjectId of unique(effective.filter(binding => binding.usage === 'visual').map(binding => binding.subjectId))) {
        const versions = effective.filter(binding => binding.usage === 'visual' && binding.subjectId === subjectId)
        if (versions.length < 2) continue
        const field = written ? 'prompt' : 'action'
        const marks = versions.flatMap(binding => binding.evidence.find(hit => hit.source === 'shot' && hit.field === field &&
          hit.start !== undefined && hit.end !== undefined) ?? [])
        if (versions.length === 2 && marks.length === 2) {
          const [first, next] = marks.sort((a, b) => a.start! - b.start!)
          const offset = written?.start ?? 0
          const direction = (written?.text ?? shot.action).slice(first.end! - offset, next.start! - offset)
          if (shotFormTransition.test(direction)) continue
        }
        cardIssues.push(makeIssue('ASSET_PLAN_AMBIGUOUS', byAsset.get(versions[0].assetId)!.name,
          versions.map(binding => binding.assetId), versions.flatMap(binding => binding.evidence), {
            cardId: card.id, shotId: shot.id, sceneId: location.id, usage: 'visual',
          }))
        state.delete(subjectId)
        effective = effective.filter(binding => binding.usage !== 'visual' || binding.subjectId !== subjectId)
      }
      function ids(usage: Usage) {
        return effective.filter(binding => binding.usage === usage).map(binding => binding.assetId)
      }
      return { shotId: shot.id, sceneId: location.id, visualAssetIds: ids('visual'), speakerAssetIds: ids('speaker'),
        audioAssetIds: ids('audio'), bindings: effective }
    })
    const visual = unique([...openingAssetIds, ...shots.flatMap(shot => shot.visualAssetIds)])
    const imageAssetIds = unique([...visual, ...choices.filter(id => directChoices.includes(id) &&
      byId.get(id)?.kind !== 'audio' && !!byId.get(id)?.image),
      ...editedFinalIds.filter(id => byId.get(id)?.kind !== 'audio' && !!byId.get(id)?.image),
      ...explicitVisual])
    const speakerAssetIds = unique(shots.flatMap(shot => shot.speakerAssetIds))
    const audioAssetIds = unique([...shots.flatMap(shot => shot.audioAssetIds), ...[...choices, ...explicitReferences].filter(id => byId.get(id)?.kind === 'audio')])
    return { cardId: card.id, assetIds: unique([...visual, ...speakerAssetIds, ...audioAssetIds, ...choices, ...explicitReferences]),
      imageAssetIds, speakerAssetIds, audioAssetIds, openingAssetIds, shots, issues: cardIssues }
  })
  issues.push(...cardPlans.flatMap(card => card.issues))
  return { assetIds: [...episodeAllowed].filter(id => byId.has(id)),
    scenes: source.scenes.map(scene => ({ ...scene, start: sourceOffset + scene.start, end: sourceOffset + scene.end,
      assetIds: [...(inScene.get(scene.id) ?? [])].filter(id => episodeAllowed.has(id)) })),
    cards: cardPlans, issues }
}
