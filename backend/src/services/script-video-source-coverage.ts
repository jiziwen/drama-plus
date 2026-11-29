import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import { scriptVideoCardSceneIds, scriptVideoShotSourceScene, scriptVideoSourceAssetMap } from './script-video-asset-bindings.js'
import { scriptVideoShotHeadings } from './script-video-asset-scope.js'
import { annotateScriptVideoAssets, withoutContradictedScriptVideoAssets, type MentionAsset } from './script-video-mentions.js'
import { scanScriptVideoSourceEvidence } from './script-video-source-evidence.js'
import type { ScriptVideoAsset, ScriptVideoCard, ScriptVideoIssue, ScriptVideoProduction } from './script-video-types.js'

type Coverage = { script: string; episodeNumber?: number; assets: ScriptVideoAsset[]; cards: ScriptVideoCard[]
  scope?: 'episode' | 'prefix' | 'card'; production?: ScriptVideoProduction }
type Use = 'visual' | 'speaker'
const normalized = (name: string) => name.normalize('NFKC').replace(/\s+/gu, '')

export function getScriptVideoSourceCoverageIssues({ script, episodeNumber, assets, cards, scope = 'episode', production }: Coverage): ScriptVideoIssue[] {
  if (!script?.trim()) return []
  const { scenes, scopes: source } = scope === 'episode' ? scriptVideoSourceAssetMap({ script, episodeNumber, assets }) : { scenes: [], scopes: [] }
  const declared = new Set(source.flatMap(({ scan }) => [...scan.declaredRoles, ...scan.speakers]))
  const knownCharacters = new Set(assets.filter(asset => asset.kind === 'character')
    .flatMap(asset => [asset.name, scriptVideoCharacterBase(asset)]).map(normalized))
  const roles: MentionAsset[] = [...assets]
  for (const name of declared) {
    if (knownCharacters.has(normalized(name))) continue
    // A role can be present in the script before its project asset exists.
    if (source.some(({ scan, text }) => scan.mentions.some(hit => text.slice(hit.start, hit.end).replace(/^@/u, '').trim() === name &&
      assets.some(asset => asset.id === hit.id && asset.kind === 'character')))) continue
    roles.push({ id: `source-role:${name}`, name, kind: 'character' })
  }
  const byId = new Map(roles.map(asset => [asset.id, asset]))
  const roleKey = (id: string) => {
    const asset = byId.get(id)
    return asset?.kind === 'character' ? normalized(scriptVideoCharacterBase(asset)) : undefined
  }
  const useKey = (role: string, usage: Use) => `${usage}:${role}`
  const allUses = new Set<string>(), unlocatedUses = new Set<string>()
  const sceneUses = new Map<string, Set<string>>(), cardsByScene = new Map<string, string[]>()
  const issues: ScriptVideoIssue[] = []
  for (const card of cards) {
    const sceneIds = scriptVideoCardSceneIds(card, scenes)
    for (const id of sceneIds) cardsByScene.set(id, [...(cardsByScene.get(id) ?? []), card.id])
    const body = [card.opening && `开场画面：${card.opening}`, ...card.shots.map((shot, index) =>
      `镜头 ${index + 1}\n画面与动作：${shot.action}\n对白／音效：${shot.dialogue}`)].filter(Boolean).join('\n')
    const scan = annotateScriptVideoAssets(body, roles, card.assetIds, { card, autoBind: true, characters: card.characters,
      cast: production?.characters, excludedIds: card.excludedAssetIds })
    const headings = scriptVideoShotHeadings(body)
    let index = 0
    const found = (ids: readonly string[], usage: Use, position: number) => {
      while (headings[index + 1] && headings[index + 1].start <= position) index++
      const sceneId = scriptVideoShotSourceScene(card, headings[index]?.index ?? 0, sceneIds)
      const matching = sceneId ? sceneUses.get(sceneId) ?? new Set<string>() : unlocatedUses
      for (const id of ids) {
        const role = roleKey(id)
        if (!role) continue
        matching.add(useKey(role, usage))
        allUses.add(useKey(role, usage))
      }
      if (sceneId) sceneUses.set(sceneId, matching)
    }
    for (const hit of scan.mentions) {
      if (!hit.literal && (hit.usage === 'visual' || hit.usage === 'speaker')) found([hit.id], hit.usage, hit.start)
    }
    const checked = withoutContradictedScriptVideoAssets(card, body, scan)
    if (checked !== card) {
      const removed = new Set(card.shots.flatMap((shot, index) => (shot.visualAssetIds ?? [])
        .filter(id => !checked.shots[index]?.visualAssetIds?.includes(id))))
      const names = [...removed].flatMap(id => byId.get(id)?.name ?? [])
      if (names.length) issues.push({ cardId: card.id, code: 'ASSET_CONTEXT_ONLY',
        message: `「${card.title}」的部分镜头只把${names.join('、')}写成提及、等待或画外对象，已跳过对应的自动配图。` })
    }
  }
  if (scope !== 'episode') return issues

  const warned = new Set<string>()
  for (const { scene, text, scan: original } of source) {
    const scan = roles.length === assets.length ? original : scanScriptVideoSourceEvidence(text, roles)
    const observed = scan.mentions.filter(hit => !hit.literal && (hit.usage === 'visual' || hit.usage === 'speaker'))
      .map(({ id, usage, start, end }) => ({ id, usage, start, end }))
    // Two costumes can still be unambiguously the same person in the script.
    for (const problem of scan.problems) {
      const ids = problem.candidateIds ?? []
      const role = roleKey(ids[0])
      if (role && ids.every(id => roleKey(id) === role)) {
        observed.push({ id: ids[0], usage: problem.usage, start: problem.start, end: problem.end })
      }
    }
    for (const hit of observed) {
      if (hit.usage !== 'visual' && hit.usage !== 'speaker') continue
      const role = roleKey(hit.id)
      if (!role) continue
      const key = useKey(role, hit.usage)
      const identity = `${scene?.id ?? ''}:${key}`
      if (warned.has(identity) || (scene ? sceneUses.get(scene.id)?.has(key) || unlocatedUses.has(key) : allUses.has(key))) continue
      warned.add(identity)
      const lineEnd = text.indexOf('\n', hit.end)
      const quote = text.slice(text.lastIndexOf('\n', hit.start - 1) + 1, lineEnd < 0 ? text.length : lineEnd).trim().slice(0, 100)
      const location = scene ? `原文场次 ${scene.id}` : '原文'
      const related = scene ? cardsByScene.get(scene.id) ?? [] : cards.length === 1 ? [cards[0].id] : []
      const missing = hit.usage === 'speaker' ? '缺少该角色对应的发声' : '缺少该角色对应的画面'
      issues.push({ code: hit.usage === 'speaker' ? 'SOURCE_ROLE_MISSING_SPEECH' : 'SOURCE_ROLE_MISSING_VISUAL',
        ...(related.length === 1 && { cardId: related[0] }),
        message: `${location}中「${byId.get(hit.id)?.name}」${missing}。原句「${quote}」。` })
    }
  }
  return issues
}
