import { declaredScriptVideoSceneName } from './script-video-scene-continuity.js'
import type { ScriptVideoDeliveryAsset, ScriptVideoDeliveryCard } from './script-video-delivery.js'

export const SAME_SCENE_TAIL_BLOCKING_WINDOW_MIN_SEC = 0.8
export const SAME_SCENE_TAIL_BLOCKING_WINDOW_MAX_SEC = 1.2

export const SAME_SCENE_TAIL_PANORAMIC_RE = /正面全景|俯视全景|微俯视全景|高机位全景|全景站位|全景定格|全景收尾|大景站位|站位俯视|垂直俯拍|垂直俯视/u

export const SAME_SCENE_TAIL_BLOCKING_GUIDANCE = [
  '【同场景段尾全景站位锚点规则（0.8–1.2 秒 · 严控单段总时长 ≤ 30 秒 · 智能跨段/跨集判断）】',
  '编排每一段分镜时，必须智能对比「本段结束时的场景」与「下一段开场时的场景」（包含本集最后一段 ↔ 下一集第 1 段开场场景）：',
  '1. 若下一段开场仍处同一场景连戏：本段最后 0.8–1.2 秒必须呈现清晰稳定的「正面全景」或「微俯视全景」站位画面，完整拍清当前空间内在场所有人物与关键道具的相对左右站位、朝向与光影，严禁在末帧使用局部特写、虚焦、急甩镜或黑屏淡出收尾（该尾帧将自动截取作为下一段同场景的站位参考垫图）。【30 秒硬上限】：这 0.8–1.2 秒必须从本段总时长预算内划分（单段总时长严禁超过 30 秒；例如 30 秒满段须在 28.8–29.2 秒前收束前序动作、28.8–30.0 秒落幅全景站位，严禁在 30 秒外额外顺延超时）。',
  '2. 若下一段切换至不同新场景，或已是终场无后续同场景片段：无需强制全景收尾，按剧情张力保留情绪特写或悬念卡点（单段总时长同样 ≤ 30 秒）。',
].join('\n')

function cleanSceneKey(raw?: string | null): string {
  return String(raw || '')
    .replace(/^@+/u, '')
    .replace(/\*\*/gu, '')
    .trim()
    .normalize('NFKC')
    .replace(/[-－＿·・]/gu, '_')
}

export function extractScriptFirstSceneName(scriptRaw?: string | null): string | undefined {
  if (!scriptRaw) return undefined
  for (const rawLine of String(scriptRaw).split(/\r?\n/u)) {
    const plain = rawLine.trim().replace(/^\*{1,2}|\*{1,2}$/gu, '').replace(/\*\*/gu, '')
    const m = /^(?:场景|地点)[：:]\s*(.+)$/u.exec(plain)
    if (!m) continue
    const firstToken = m[1]!
      .split(/[、，,;；→]|->/u)[0]
      ?.replace(/^@+/u, '')
      .replace(/[（(][^）)\r\n]*[）)]$/u, '')
      .trim()
    if (firstToken && firstToken !== '无') return firstToken
  }
  return undefined
}

export function buildNextEpisodeTailBlockingHint(
  episodeNumber: number,
  nextEpisodeOpeningScene?: string,
): string {
  if (nextEpisodeOpeningScene?.trim()) {
    const sc = nextEpisodeOpeningScene.trim()
    return `【本集集尾跨集同场景判定】：下一集（第 ${episodeNumber + 1} 集）开场首场场景为「${sc}」。若本集最后一段结束时的场景也是「${sc}」，则本集最后一段属于跨集同场景接力，其最后 0.8–1.2 秒同样必须落幅在「正面全景」或「微俯视全景」站位画面（该 0.8–1.2 秒必须包含在本段 ≤ 30 秒总时长预算内，严禁超过 30 秒）；若本集最后一段结束场景并非「${sc}」，则保留集尾特写或悬念卡点收尾。`
  }
  return '【本集集尾跨集判定】：当前无下一集同场景承接，本集最后一段无需强制全景收尾，保留集尾情绪特写或悬念卡点即可。'
}

export interface CardSceneSpan {
  openingSceneKey: string
  endingSceneKey: string
  openingSceneLabel: string
  endingSceneLabel: string
}

export function resolveCardSceneSpan(
  card: Pick<ScriptVideoDeliveryCard, 'prompt' | 'scene' | 'assetIds' | 'finalPromptEdit'>,
  assets: readonly Pick<ScriptVideoDeliveryAsset, 'id' | 'name' | 'kind'>[],
): CardSceneSpan {
  const sceneAssets = assets.filter(a => a.kind === 'scene' && a.name?.trim())
  const sceneByNorm = new Map(sceneAssets.map(a => [cleanSceneKey(a.name), a]))
  const text = (card.finalPromptEdit?.text || card.prompt || '').trim()

  // 1. Prefer explicit `场景：...` line in prompt (supports intra-card transitions `0-16s @A；16-26s 切入 @B`)
  const sceneLine = /^[ \t]*(?:[-*+][ \t]+)?\*{0,2}[【\[]?(?:场景|背景)[】\]]?\*{0,2}[ \t]*[：:][ \t]*(.+)$/mu.exec(text)?.[1]
  if (sceneLine) {
    const atTokens = [...sceneLine.matchAll(/@([^\s@，,。；;：:（）()【】\[\]「」｜|]+)/gu)]
      .map(m => m[1]!.trim())
      .filter(tok => sceneByNorm.has(cleanSceneKey(tok)) || !assets.some(a => a.kind && a.kind !== 'scene' && cleanSceneKey(a.name) === cleanSceneKey(tok)))
    if (atTokens.length > 0) {
      const first = atTokens[0]!
      const last = atTokens[atTokens.length - 1]!
      const firstAsset = sceneByNorm.get(cleanSceneKey(first))
      const lastAsset = sceneByNorm.get(cleanSceneKey(last))
      return {
        openingSceneKey: firstAsset ? `id:${firstAsset.id}` : `name:${cleanSceneKey(first)}`,
        endingSceneKey: lastAsset ? `id:${lastAsset.id}` : `name:${cleanSceneKey(last)}`,
        openingSceneLabel: firstAsset?.name || first,
        endingSceneLabel: lastAsset?.name || last,
      }
    }
    const clauses = sceneLine.split(/[；;]|(?:切入|切换至|切换到|转入)/u).map(s => declaredScriptVideoSceneName(s.trim()) || s.trim()).filter(Boolean)
    if (clauses.length > 0) {
      const first = clauses[0]!.replace(/^@+/u, '')
      const last = clauses[clauses.length - 1]!.replace(/^@+/u, '')
      const firstAsset = sceneByNorm.get(cleanSceneKey(first))
      const lastAsset = sceneByNorm.get(cleanSceneKey(last))
      if (cleanSceneKey(first)) {
        return {
          openingSceneKey: firstAsset ? `id:${firstAsset.id}` : `name:${cleanSceneKey(first)}`,
          endingSceneKey: lastAsset ? `id:${lastAsset.id}` : `name:${cleanSceneKey(last)}`,
          openingSceneLabel: firstAsset?.name || first,
          endingSceneLabel: lastAsset?.name || last,
        }
      }
    }
  }

  // 2. Fallback to `card.scene`
  if (card.scene?.trim()) {
    const sc = declaredScriptVideoSceneName(card.scene) || card.scene.trim()
    const hit = sceneByNorm.get(cleanSceneKey(sc))
    const key = hit ? `id:${hit.id}` : `name:${cleanSceneKey(sc)}`
    const label = hit?.name || sc.replace(/^@+/u, '')
    if (cleanSceneKey(sc)) {
      return { openingSceneKey: key, endingSceneKey: key, openingSceneLabel: label, endingSceneLabel: label }
    }
  }

  // 3. Fallback to scene mentions in prompt body in chronological order
  if (text && sceneAssets.length > 0) {
    const sortedScenes = [...sceneAssets].sort((a, b) => b.name.length - a.name.length)
    const hits: Array<{ pos: number; asset: Pick<ScriptVideoDeliveryAsset, 'id' | 'name' | 'kind'> }> = []
    for (const sa of sortedScenes) {
      const idx = text.indexOf(`@${sa.name}`)
      if (idx >= 0) hits.push({ pos: idx, asset: sa })
      const lastIdx = text.lastIndexOf(`@${sa.name}`)
      if (lastIdx > idx) hits.push({ pos: lastIdx, asset: sa })
    }
    if (hits.length > 0) {
      hits.sort((a, b) => a.pos - b.pos)
      const first = hits[0]!.asset
      const last = hits[hits.length - 1]!.asset
      return {
        openingSceneKey: `id:${first.id}`,
        endingSceneKey: `id:${last.id}`,
        openingSceneLabel: first.name,
        endingSceneLabel: last.name,
      }
    }
  }

  // 4. Fallback to bound scene asset IDs on the card
  const boundScenes = (card.assetIds ?? [])
    .map(id => sceneAssets.find(a => a.id === id))
    .filter((a): a is Pick<ScriptVideoDeliveryAsset, 'id' | 'name' | 'kind'> => Boolean(a))
  if (boundScenes.length > 0) {
    const first = boundScenes[0]!
    const last = boundScenes[boundScenes.length - 1]!
    return {
      openingSceneKey: `id:${first.id}`,
      endingSceneKey: `id:${last.id}`,
      openingSceneLabel: first.name,
      endingSceneLabel: last.name,
    }
  }

  return { openingSceneKey: '', endingSceneKey: '', openingSceneLabel: '', endingSceneLabel: '' }
}

export function areCardsSameSceneContinuation(
  prevCard: Pick<ScriptVideoDeliveryCard, 'prompt' | 'scene' | 'assetIds' | 'finalPromptEdit'>,
  nextCard: Pick<ScriptVideoDeliveryCard, 'prompt' | 'scene' | 'assetIds' | 'finalPromptEdit'>,
  assets: readonly Pick<ScriptVideoDeliveryAsset, 'id' | 'name' | 'kind'>[],
): boolean {
  const prevSpan = resolveCardSceneSpan(prevCard, assets)
  const nextSpan = resolveCardSceneSpan(nextCard, assets)
  return Boolean(prevSpan.endingSceneKey && nextSpan.openingSceneKey && prevSpan.endingSceneKey === nextSpan.openingSceneKey)
}

export function promptHasTailPanoramicBlocking(text: string): boolean {
  if (!text) return false
  const tailSlice = text.slice(Math.max(0, text.length - 700))
  return SAME_SCENE_TAIL_PANORAMIC_RE.test(tailSlice)
}
