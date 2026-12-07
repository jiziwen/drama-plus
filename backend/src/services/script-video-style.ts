/** Browser fallback copied from workspace/skills/script-to-video/references/项目风格前缀原文.txt.
 * The running server reads the source through script-video-style-source.ts.
 * JS template literals normalize physical line endings; restore the original CRLF.
 * The shared module runs in the browser as well as the backend, without filesystem access. */
type ScriptVideoCustomStyleId = `custom-${string}`
export type ScriptVideoBuiltinStyleId = 'cool' | 'warm' | 'empty'

export type ScriptVideoStylePreset = {
  id: ScriptVideoBuiltinStyleId | 'custom' | ScriptVideoCustomStyleId
  name: string
  prefix: string
}
export const SCRIPT_VIDEO_DEFAULT_STYLE_ID: ScriptVideoBuiltinStyleId = 'empty'
export const SCRIPT_VIDEO_CUSTOM_STYLE_LIMIT = 50
export const SCRIPT_VIDEO_CUSTOM_STYLE_NAME_LIMIT = 60

export function isScriptVideoBuiltinStyleId(value: unknown): value is ScriptVideoBuiltinStyleId {
  return value === 'cool' || value === 'warm' || value === 'empty'
}

export function isScriptVideoCustomStyleId(value: unknown): value is ScriptVideoCustomStyleId {
  return typeof value === 'string' && /^custom-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(value)
}
const cool = `冷色调

全局核心要求复核确认画面风格：电影级写实人像、低调戏剧光人像、伦勃朗光人像、硬调肖像
相机 / 镜头参数全画幅高像素机身、85mm/105mm 中长焦定焦、f/1.4 大光圈、8K RAW、眼部对焦、超浅景深

画质规格8K 超高清、无损 RAW、高动态范围、14bit 色深、焦点锐利、焦外柔焦、皮肤细节还原

色调倾向暖色调、电影 LUT 调色、暗色系、冷暖对比。

具体内容（需根据角色外观服装去生成）（需根据风格参考去生成）不许出现文字，不许出现字幕，不许出现背景音乐，不要出现重复的人物，只有音效，和角色台词：

3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，HDR高动态范围成像，细节极度丰富真实，整体画面明亮通透，曝光充足偏高但高光不死白，色彩干净通透，高饱和自然，画面清晰锐利，真实高级游戏CG质感。需要有皮肤纹理。

整体画面清爽、明亮、通透、干净。

人物皮肤触发高级次表面散射SSS，皮肤内部透出温润半透明红晕，带自然血色与生命感，肤质细腻真实，血肉感饱满但不恐怖，面部光影柔和立体，角色具有高品质3A游戏CG人物质感。

具体内容（需根据角色外观服装去生成）（需根据风格参考去生成）不许出现文字，不许出现字幕，不许出现背景音乐，只有音效，和角色台词：

影调：低调，高反差影调，蓝灰低饱和调色，暗部压黑但保留细节，具体内容，不许出现字幕，禁止生成背景音乐，禁止生成环境氛围音，仅保留对白和必要的物理音效








`.replaceAll('\n', '\r\n')
const warm = `暖色调

全局核心要求复核确认画面为3D漫剧风格：电影级写实人像、低调戏剧光人像、伦勃朗光人像、硬调肖像
相机 / 镜头参数全画幅高像素机身、85mm/105mm 中长焦定焦、f/1.4 大光圈、8K RAW、眼部对焦、超浅景深
光影质感Chiaroscuro 明暗对比、高反差硬光、侧前方主光、弱轮廓光、低调布光、深邃阴影、硬光质感
画质规格8K 超高清、无损 RAW、高动态范围、14bit 色深、焦点锐利、焦外柔焦、皮肤细节还原
色调倾向暖色调、甜宠剧电影 LUT 调色、清爽明亮、干净通透、自然高饱和、低油腻感、轻微冷暖对比、肤色自然红润、整体色彩高级柔和。

具体内容（需根据角色外观服装去生成）（需根据风格参考去生成）不许出现文字，不许出现字幕，不许出现背景音乐，不要出现重复的人物，只有必要物理音效和角色台词：

3A游戏CG渲染风格，虚幻引擎5级画面质感，电影级光影表现，HDR高动态范围成像，细节极度丰富真实，整体画面明亮通透，曝光充足偏高但高光不死白，色彩干净通透，高饱和自然，画面清晰锐利，真实高级游戏CG质感。

画面带有柔和泛光与轻微发光感，空气中有干净细腻的氛围感，远景空气透视自然，空间纵深强。清晰自然方向光照射，形成柔和但明确的光影层次，体积光轻微可见，光线穿过室内窗边、街道阳光、咖啡厅玻璃或城市夜景灯光，增强现代浪漫感和电影感。

整体画面清爽、明亮、通透、干净、甜美、高级、有恋爱氛围。

人物皮肤触发高级次表面散射SSS，皮肤内部透出温润半透明红晕，带自然血色与生命感，肤质细腻真实，血肉感饱满但不恐怖，面部光影柔和立体，角色具有高品质3A游戏CG人物质感。

图片画风影调参考。
具体内容（需根据角色外观服装去生成）（需根据风格参考去生成）禁止出现文字，禁止出现字幕，禁止出现背景音乐，只有必要物理音效和角色台词

影调：现代甜宠3D漫剧明亮高质感影调，清爽通透，柔和高反差但不压黑，暗部保留充足细节，白天场景保持明亮自然日光，禁止生成黑夜感，室内场景保持干净柔和补光，夜晚场景使用城市灯光、暖色室内光或霓虹反射增强浪漫氛围，人物面部必须清晰可见。具体内容，不许出现字幕，禁止生成背景音乐，禁止生成环境氛围音，仅保留对白和必要的物理音效。

禁止出现文字，禁止出现字幕，禁止出现背景音乐，只有必要物理音效和角色台词

`.replaceAll('\n', '\r\n')

export const SCRIPT_VIDEO_STYLE_PRESETS: ReadonlyArray<Readonly<ScriptVideoStylePreset>> =
  Object.freeze([
    Object.freeze({ id: 'cool', name: '冷色调', prefix: cool }),
    Object.freeze({ id: 'warm', name: '暖色调', prefix: warm }),
    Object.freeze({ id: 'empty', name: '空模板', prefix: '' }),
  ])

export function getScriptVideoStylePreset(id: string): ScriptVideoStylePreset | undefined {
  const preset = SCRIPT_VIDEO_STYLE_PRESETS.find((p) => p.id === id)
  return preset ? { ...preset } : undefined
}

export function isScriptVideoStylePreset(value: unknown): value is ScriptVideoStylePreset {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const obj = value as Record<string, unknown>
  const builtinWithPrefix = obj.id === 'cool' || obj.id === 'warm'
  const builtinEmpty = obj.id === 'empty'
  const namedCustom = isScriptVideoCustomStyleId(obj.id)
  return (
    (builtinWithPrefix || builtinEmpty || obj.id === 'custom' || namedCustom) &&
    typeof obj.name === 'string' &&
    !!obj.name.trim() &&
    typeof obj.prefix === 'string' &&
    (!builtinWithPrefix || obj.prefix.length > 0) &&
    (!builtinEmpty || obj.prefix.length === 0) &&
    obj.prefix.length <= 20000 &&
    (!namedCustom || obj.name.length <= SCRIPT_VIDEO_CUSTOM_STYLE_NAME_LIMIT)
  )
}

export function formatScriptVideoStylePreset(preset: ScriptVideoStylePreset): string {
  return preset.prefix
}

/** The source heading names a UI choice. Only the instructions inside the
 * selected section belong in a text-model request or a video prompt. */
export function scriptVideoPromptStylePrefix(preset: ScriptVideoStylePreset): string {
  const text = preset.prefix.trim()
  const firstLine = text.split(/\r\n|[\r\n]/u, 1)[0]
  return firstLine.trim() === preset.name.trim() ? text.slice(firstLine.length).trim() : text
}

function scriptVideoStyleCandidates(
  presets: readonly (ScriptVideoStylePreset | undefined)[],
  grade?: (prefix: string) => string,
) {
  return [...presets, ...SCRIPT_VIDEO_STYLE_PRESETS].flatMap(style => {
    if (!style) return []
    const instructions = scriptVideoPromptStylePrefix(style)
    return [style.prefix.trim(), instructions, grade?.(instructions)?.trim()].flatMap(prefix => {
      if (!prefix) return []
      const lf = prefix.replace(/\r\n|\r/gu, '\n')
      return [...new Set([prefix, lf, lf.replaceAll('\n', '\r\n')])].map(text => ({ name: style.name, text }))
    })
  }).sort((a, b) => b.text.length - a.text.length)
}

/** Locate a known style section without changing any of the authored prompt. */
export function splitScriptVideoPromptStyle(
  prompt: string,
  preset?: ScriptVideoStylePreset,
  grade?: (prefix: string) => string,
) {
  const candidates = scriptVideoStyleCandidates([preset], grade)
  const style = candidates.find(({ text }) => prompt.startsWith(text) &&
    (prompt.length === text.length || /^[^\S\r\n]*[\r\n]/u.test(prompt.slice(text.length))))
  if (!style) return { body: prompt, prefix: '', style: undefined }
  const rest = prompt.slice(style.text.length)
  const separator = /^(?:[^\S\r\n]*(?:\r\n|[\r\n]))+/u.exec(rest)?.[0] || ''
  return { body: rest.slice(separator.length), prefix: style.text + separator, style }
}

/** A saved final prompt can have material and lighting instructions before its style. */
export function replaceScriptVideoFinalPromptStyle(
  prompt: string,
  preset: ScriptVideoStylePreset,
  previous: ScriptVideoStylePreset | undefined,
  grade: (prefix: string) => string,
) {
  const bodyStart = /^[ \t]*(?:(?:前镜回顾|←承上[^：:\r\n]*|场景|人物|总时长|独立生成|本段事件|画面与动作|对白)[ \t]*[：:]|镜头[ \t]*\d+[ \t]*(?:[（(：:]|\r?$)|【\s*\d)/mu.exec(prompt)?.index ?? prompt.length
  const candidates = scriptVideoStyleCandidates([previous, preset], grade)
  for (const { text } of candidates) {
    const index = prompt.indexOf(text)
    const end = index + text.length
    if (index < 0 || index > bodyStart ||
        (index > 0 && !/[\r\n]/u.test(prompt[index - 1])) ||
        (end < prompt.length && !/^[^\S\r\n]*[\r\n]/u.test(prompt.slice(end)))) continue
    const lineBreak = /\r\n|[\r\n]/u.exec(text)?.[0] ?? /\r\n|[\r\n]/u.exec(prompt)?.[0] ?? '\n'
    const replacement = grade(scriptVideoPromptStylePrefix(preset)).trim().replace(/\r\n|[\r\n]/gu, lineBreak)
    if (!replacement) {
      const before = prompt.slice(0, index)
      const after = prompt.slice(end).replace(/^(?:[^\S\r\n]*(?:\r\n|[\r\n]))+/u, '')
      return before
        ? before.replace(/(?:[^\S\r\n]*(?:\r\n|[\r\n]))+$/u, '') + (after ? lineBreak + lineBreak + after : '')
        : after
    }
    return prompt.slice(0, index) + replacement + prompt.slice(end)
  }
  if (previous && !scriptVideoPromptStylePrefix(previous)) {
    const lineBreak = /\r\n|[\r\n]/u.exec(prompt)?.[0] ?? '\n'
    const replacement = grade(scriptVideoPromptStylePrefix(preset)).trim().replace(/\r\n|[\r\n]/gu, lineBreak)
    if (replacement) {
      const head = prompt.slice(0, bodyStart).replace(/(?:[^\S\r\n]*(?:\r\n|[\r\n]))+$/u, '')
      const tail = prompt.slice(bodyStart).replace(/^(?:[^\S\r\n]*(?:\r\n|[\r\n]))+/u, '')
      return (head ? head + lineBreak + lineBreak : '') + replacement + (tail ? lineBreak + lineBreak + tail : '')
    }
  }
  return prompt
}

export function hasScriptVideoPromptBody(prompt?: string, preset?: ScriptVideoStylePreset) {
  return !!prompt && !!splitScriptVideoPromptStyle(prompt, preset).body.trim()
}

export function styleVisualSpecs(
  preset: ScriptVideoStylePreset,
  delivery?: { aspectRatio?: string; resolution?: string; videoModel?: string },
) {
  return [
    delivery?.aspectRatio,
    delivery?.resolution,
    delivery?.videoModel,
    '项目预设：' + preset.name,
  ]
    .filter(Boolean)
    .join('，')
}
