export const HEADER_FIELDS = [
  '场次',
  '标题',
  '场景',
  '天气/环境',
  '人物',
  '道具',
  '生物',
  '群众',
  '音色',
  '【台词字数】',
] as const

export const ALLOWED_SCENE_TIMES = ['下雪白天', '夜', '白天', '雪夜'] as const
export const ALLOWED_SCENE_TIME_SET = new Set<string>(ALLOWED_SCENE_TIMES)

export const ALLOWED_PROP_STATES = ['撕裂状态', '断裂状态', '碎裂状态'] as const
export const ALLOWED_PROP_STATE_SET = new Set<string>(ALLOWED_PROP_STATES)

export const FORBIDDEN_OUTFIT_WORDS = [
  '褶皱', '病弱', '破损', '破烂', '染血', '带血', '带伤', '断袖', '受伤', '狼狈', '湿透',
] as const

export const FORBIDDEN_OFFSCREEN_CAST = ['系统', '旁白', '画外音', '信息音轨'] as const

export const FORBIDDEN_FIXED_FURNISHINGS = [
  '龙椅', '凤椅', '宝座', '台阶', '丹陛', '盘龙柱', '巨柱', '屏风', '御案',
  '条案', '挂画', '壁画', '牌匾', '匾额', '雕花木窗', '木窗', '殿门', '床榻', '龙榻',
] as const

export const FORBIDDEN_DURATION_RE = /(?:总体时长|本场预计时长|预计总时长|预计时长|^\s*(?:\*\*)?时长(?:\*\*)?\s*[：:])/u
export const FORBIDDEN_INFO_PLACEHOLDERS = ['指定人物', '某人', '相关角色', '仅屏幕显示', '仅显示，无人朗读', '无人朗读'] as const
export const FORBIDDEN_VOICE_SUBSTR = ['屏幕', '画面', '字幕', '告示', '招牌'] as const

export const EPISODE_LINE_RE = /^(?:#{1,6}\s*)?第\s*(\d+)\s*集(.*)$/u
export const SCENE_COUNT_RE = /^【总场次数】\s*[：:]\s*(\d+)\s*$/u
export const BARE_SCENE_COUNT_RE = /^总场次数\s*[：:]\s*\d+\s*$/u
export const HEADER_LINE_RE = /^\*\*([^*]+)\*\*[：:]\s*(.+?)\s*$/u
export const SCENE_ID_RE = /^(\d+)-(\d{2,})$/u
export const VOICE_ITEM_RE = /^([^=＝、，,\s]+)[=＝]⏱️\[([^\]]+)\][｜|](\d+岁)$/u
export const DIALOGUE_LINE_RE = /^△\s*([^：:\r\n]+?)[：:]\s*(.+)$/u
export const UNMARKED_SPEAKER_RE = /^[\u4e00-\u9fffA-Za-z0-9_]{1,24}(?:（[^）]{1,20}）|\([^)]{1,20}\))?[：:]\s*\S+/u
export const MIXED_SPEECH_PROSE_RE = /(?:说道|问道|答道|喊道|吼道|冷笑道|怒道|低声道|喃喃道)[：:，,]?\s*[“「『]/u
export const DIVIDER_LINE = '='.repeat(60)

export interface AssetRegistrySummary {
  characters: Set<string>
  scenes: Map<string, string>
  props: Set<string>
  creatures: Set<string>
  crowds: Set<string>
  voices: Map<string, string>
  episodeSceneCounts: Map<number, number>
}

export function createAssetRegistrySummary(): AssetRegistrySummary {
  return {
    characters: new Set<string>(),
    scenes: new Map<string, string>(),
    props: new Set<string>(),
    creatures: new Set<string>(),
    crowds: new Set<string>(),
    voices: new Map<string, string>(),
    episodeSceneCounts: new Map<number, number>(),
  }
}

export function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

export function splitScriptItems(val: string): string[] {
  const v = val.trim()
  if (!v || v === '无' || v === '暂无' || v === '-') return []
  return v
    .split(/[、，,](?![^（([]*[）)\]])/gu)
    .map(item => item.trim())
    .filter(Boolean)
}

export function countSpokenChars(text: string): number {
  const matches = text.match(/[0-9A-Za-z\u4e00-\u9fff]/gu)
  return matches ? matches.length : 0
}

export function stripUnquotedParens(text: string): string {
  const quoteRe = /“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|《[^》]*》/gu
  const quotes: Array<[number, number]> = []
  for (const m of text.matchAll(quoteRe)) {
    const start = m.index ?? 0
    quotes.push([start, start + m[0].length])
  }
  return text.replace(/（[^）]*）|\([^)]*\)/gu, (match, offset: number) => {
    const end = offset + match.length
    if (quotes.some(([qs, qe]) => qs <= offset && end <= qe)) {
      return match
    }
    return ''
  })
}

export function checkNoAssetSuffixInSpeech(
  segment: string,
  lineNo: number,
  castByBase: Map<string, string[]>,
  creatureByBase: Map<string, string[]>,
  errFn: (lineNo: number, msg: string) => void,
): void {
  const bases = [...castByBase.keys(), ...creatureByBase.keys()]
  for (const base of bases) {
    const re = new RegExp(`${escapeRegExp(base)}_`, 'u')
    if (re.test(segment)) {
      errFn(lineNo, `口播台词、引号或屏幕文字内严禁泄露资产后缀 \`${base}_...\`: \`${segment}\``)
    }
  }
}

export function checkNarrationAssets(
  line: string,
  lineNo: number,
  castByBase: Map<string, string[]>,
  castFullSet: Set<string>,
  propItems: string[],
  creatureItems: string[],
  errFn: (lineNo: number, msg: string) => void,
): void {
  let masked = line
    .replace(/“[^”]*”|「[^」]*」|『[^』]*』|"[^"]*"|《[^》]*》/gu, '')
    .replace(/【[^】]*】/gu, '')
  const tokens = [...castFullSet, ...propItems, ...creatureItems].sort((a, b) => b.length - a.length)
  for (const tok of tokens) {
    if (!tok) continue
    masked = masked.split(tok).join(' '.repeat(tok.length))
  }
  for (const [base, fullOpts] of castByBase.entries()) {
    const bareRe = new RegExp(`(?<![\\u4e00-\\u9fffA-Za-z0-9_])${escapeRegExp(base)}(?!_)`, 'u')
    if (bareRe.test(masked)) {
      errFn(lineNo, `正文/承接叙述中的在场人物 \`${base}\` 未绑定资产名 [${fullOpts.map(o => `'${o}'`).join(', ')}]: \`${line}\``)
    }
  }
}
