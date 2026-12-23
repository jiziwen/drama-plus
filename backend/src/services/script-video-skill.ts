import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isSeedance25Model } from './seedance-models.js'
import { SAME_SCENE_TAIL_BLOCKING_GUIDANCE } from './script-video-tail-blocking.js'
import type { ScriptVideoStoryboardMode } from './script-video-storyboard-mode.js'
import type { ScriptVideoCombatTemplate } from './script-video-combat-mode.js'

export const COMBAT_CONDITIONAL_GUIDANCE = [
  '【打斗提示词按需启用判定规则（适用于所有分镜模式）】',
  '即使当前已勾选启用打斗提示词，也不得强行套用到文戏、日常对话、静景铺垫、纯过渡或无实际交手冲突的段落。',
  '请先结合本集剧本与当前段落剧情自行判断：',
  '1. 仅当当前段落确实包含打斗、交手、攻防对抗、招式/法术/武器碰撞、追逐搏斗或高燃动作对抗戏时，才启用下方打斗提示词来编排动作、攻防节奏、招式表现与运镜，并将该段 combat 标记为 true。',
  '2. 若当前段落属于文戏、对话、情绪铺垫、日常过渡或无真实打斗冲突，请完全忽略下方打斗提示词，严格只按主分镜模板创作，并将该段 combat 标记为 false。',
  '3. 若同一段中只有部分镜头涉及打斗，仅对打斗镜头应用下方打斗规则，文戏镜头保持正常叙事节奏，不要强行加戏或套用打斗格式。',
  '4. 启用打斗提示词时，只吸收其打斗编排、动作节奏、镜头张力与视觉表现规范，仍须遵守主分镜模板规定的输出结构、时长限制、台词保留和 @资产名 引用规则。',
].join('\n')

export function formatCustomCombatGuidance(
  template: Pick<ScriptVideoCombatTemplate, 'name' | 'content'>,
): string {
  return [
    COMBAT_CONDITIONAL_GUIDANCE,
    '',
    `【自定义打斗提示词：${template.name}】`,
    template.content.trim(),
  ].join('\n')
}

const FIGHT_SCENE_RE = /打斗|战斗|搏斗|激战|交手|攻防|缠斗|决斗|对决|斗法|厮杀|混战|围攻|偷袭|突袭|反杀|挥拳|出拳|踢向|反击|拔刀|挥刀|劈砍|劈向|劈开|刺向|扭打|躲闪|挥剑|出剑|拔剑|剑气|剑光|刀光|格挡|对砍|擒拿|交锋|射击|开枪|扣动扳机|斩向|击中|袭来|术法|法术|大招|绝招|必杀|轰击|炸飞|击飞|震飞|冲撞|撞飞|追杀|扑杀|扑向/u

export type ScriptVideoStage = 'outline' | 'storyboard' | 'revision'
const assetExtraction = '资产提取.md'
const source = 'references/sd25-v2.1/'
const five = source + '五维镜头优化Skill-原始参考/'
const combat = 'fight-choreography/'
const ref = combat + 'references/'
const seedance = 'references/seedance-2.5/'
const files = {
  main: 'SKILL.md',
  outline: '分段大纲.md',
  cultivation: 'cultivation/SD2.5_30秒连续3D动漫分镜第三版.txt',
  cultivationAdapter: 'cultivation/项目适配.md',
  adapter: '项目适配说明.md',
  validation: 'references/validation.md',
  rules: source + '02-当前有效总规则.txt',
  setting: source + '03-项目设定卡.md',
  template: source + '04-正式输出模板.md',
  fantasy: source + '05-高武题材模块.txt',
  romance: source + '06-校园喜剧恋爱模块.txt',
  screen: source + '07-心声与界面模块.txt',
  checklist: source + '08-交付前自检表.md',
  fiveGuide: source + '09-五维镜头优化Skill调用说明.md',
  fiveMain: five + 'SKILL.md',
  fiveCore: five + 'references/v8-core-template.md',
  sd20: five + 'references/platform-profiles/SD20-001_v1.0.md',
  sd25: five + 'references/platform-profiles/SD25-001_v1.0.md',
  hybrid: five + 'references/platform-profiles/SD25-AUTO-HYBRID_v1.0.md',
  director: five + 'references/director-modules/DIR-PR-001_v2.1.md',
  fight: combat + 'SKILL.md',
  prompt25: seedance + '片段与镜头.md',
  text25: seedance + '声音与画内文字.md',
  reference25: seedance + '参考图与视频任务.md',
  troubleshoot25: seedance + '成片问题对照.md',
}
const chapters = [
  '01-02-visual-style',
  '03-06-scene-character-effects',
  '07-01-combat-exchanges',
  '07-08-weapons-and-draw',
  '09-10-rhythm-and-outcome',
  '11-camera',
  '12-01-finisher-structure',
  '12-02-ink',
  '12-03-metal',
  '12-04-wind',
  '12-05-lightning',
  '12-06-fire',
  '12-07-ice',
  '12-08-poison',
  '12-09-cosmos',
  '12-10-crystal',
  '12-11-gravity-space',
  '12-12-chaos-fusion',
  '12-13-archery',
  '12-14-other',
  '13-close-ups',
  '14-dialogue',
  '15-16-sequences',
  '17-20-output',
]
const chapterPath = (name: string) => ref + name + '.md'
const projectAdapters = new Set([files.adapter, files.cultivationAdapter, files.validation])
const templateDirectory = fileURLToPath(
  new URL('../../workspace/skills/script-to-video/', import.meta.url),
)

function collectBuiltinCombatFiles(
  stage: ScriptVideoStage,
  text: string,
  complete?: boolean,
  includeOutputFormat = true,
): string[] {
  const names: string[] = [files.fight, chapterPath('07-01-combat-exchanges')]
  if (stage !== 'outline') {
    names.push(chapterPath('11-camera'))
    if (includeOutputFormat) names.push(chapterPath('17-20-output'))
  }
  if (/兵器|持刀|剑|拔刀|枪|长矛|棍|斩/u.test(text))
    names.push(chapterPath('07-08-weapons-and-draw'))
  if (/大招|终结技|绝招|必杀/u.test(text))
    names.push(chapterPath('12-01-finisher-structure'))
  if (includeOutputFormat && (stage === 'storyboard' || stage === 'revision' && complete)) {
    if (/特写/u.test(text)) names.push(chapterPath('13-close-ups'))
    if (/边打边说|交手时喊|边打边喊/u.test(text)) names.push(chapterPath('14-dialogue'))
    if (/多段打斗|连续打斗|追逐战/u.test(text)) names.push(chapterPath('15-16-sequences'))
    const effects: [RegExp, string][] = [
      [/水墨|墨系/u, '12-02-ink'], [/金系|金之力/u, '12-03-metal'],
      [/风系|风刃/u, '12-04-wind'], [/雷系|雷法/u, '12-05-lightning'],
      [/火系|火法/u, '12-06-fire'], [/冰系|冰法/u, '12-07-ice'],
      [/毒系|毒法/u, '12-08-poison'], [/星辰之力|宇宙系/u, '12-09-cosmos'],
      [/晶体系|晶化/u, '12-10-crystal'], [/重力场|空间系/u, '12-11-gravity-space'],
      [/混沌系|元素融合/u, '12-12-chaos-fusion'], [/弓术|箭阵/u, '12-13-archery'],
    ]
    for (const [match, chapter] of effects)
      if (match.test(text)) names.push(chapterPath(chapter))
  }
  return [...new Set(names)]
}

/** Load conditional combat guidance for custom storyboard templates (or standalone use). */
export async function loadScriptVideoCombatGuidance(context: {
  stage: ScriptVideoStage
  scene: string
  combatEnabled?: boolean
  hasCombat?: boolean
  customCombatTemplate?: Pick<ScriptVideoCombatTemplate, 'id' | 'name' | 'content'>
  complete?: boolean
}): Promise<{ instructions: string; reads: string[] } | undefined> {
  if (context.combatEnabled === false) return undefined
  if (context.customCombatTemplate?.content?.trim()) {
    return {
      instructions: formatCustomCombatGuidance(context.customCombatTemplate),
      reads: [`combat-custom:${context.customCombatTemplate.id}`],
    }
  }
  const isFight = !!context.hasCombat || FIGHT_SCENE_RE.test(context.scene)
  if (!isFight) return undefined
  // Custom templates already define their own output schema and style; inject only core fight choreography
  // without conflicting built-in output rules (17-20-output.md) or bulky auxiliary chapters.
  const combatFiles = collectBuiltinCombatFiles(context.stage, context.scene, context.complete ?? true, false)
  const loaded = await readScriptVideoSkillDocuments(combatFiles, new Set(combatFiles), true)
  return {
    instructions: [COMBAT_CONDITIONAL_GUIDANCE, '', loaded.instructions].join('\n'),
    reads: loaded.reads(),
  }
}

/** Only curated rule documents are callable. Legacy scripts, arbitrary paths and links escaping the skill are never opened. */
export async function loadScriptVideoSkill(
  stage: ScriptVideoStage,
  context: {
    scene: string
    combatEnabled?: boolean
    hasCombat?: boolean
    customCombatTemplate?: Pick<ScriptVideoCombatTemplate, 'id' | 'name' | 'content'>
    crossSegment?: boolean
    instruction?: string
    videoModel?: string
    reviewing?: boolean
    sharedOutline?: boolean
    storyboardMode?: ScriptVideoStoryboardMode
    complete?: boolean
  },
) {
  const text = context.scene
  const isFight = !!context.hasCombat || FIGHT_SCENE_RE.test(text)
  const customCombat = context.combatEnabled !== false && context.customCombatTemplate?.content?.trim()
    ? context.customCombatTemplate
    : undefined
  if (stage === 'outline' && context.sharedOutline) {
    const requested = [files.outline, files.setting]
    if (/心声|内心独白|旁白|系统|手机|屏幕|弹窗|界面|\bOS\b/iu.test(context.scene)) requested.push(files.screen)
    return readScriptVideoSkillDocuments(requested, new Set([...requested, files.screen]))
  }
  if (stage !== 'outline' && context.storyboardMode === 'cultivation' && (context.complete || !context.reviewing)) {
    const requested = [files.cultivation, files.cultivationAdapter, files.validation]
    const attachBuiltinCombat = context.combatEnabled !== false && !customCombat && isFight
    if (attachBuiltinCombat) {
      requested.push(...collectBuiltinCombatFiles(stage, text, context.complete))
    }
    const loaded = await readScriptVideoSkillDocuments(requested, new Set(requested), context.complete)
    const extras = [SAME_SCENE_TAIL_BLOCKING_GUIDANCE]
    if (customCombat) extras.push(formatCustomCombatGuidance(customCombat))
    else if (attachBuiltinCombat) extras.push(COMBAT_CONDITIONAL_GUIDANCE)
    return {
      ...loaded,
      instructions: [loaded.instructions, ...extras].join('\n\n'),
      ...(customCombat ? { reads: () => [...loaded.reads(), `combat-custom:${customCombat.id}`] } : {}),
    }
  }
  const forSeedance = !context.videoModel || isSeedance25Model(context.videoModel)
  const requested = new Set<string>([files.main, files.adapter, files.rules])
  const add = (...names: string[]) =>
    names.forEach((name) => requested.add(name))
  const writingForSeedance = forSeedance && stage !== 'outline' && (context.complete || !context.reviewing)
  const request = context.instruction || ''
  const seedanceDocs: string[] = []
  if (writingForSeedance) {
    seedanceDocs.push(files.prompt25)
    if (/对白|台词|旁白|心声|字幕|音效|[（(](?:OS|OV|VO)[）)]|[“「]|系统|圣旨|牌匾|匾额|屏幕|手机|字样|信件/iu.test(text))
      seedanceDocs.push(files.text25)
    if (/白模|多宫格|九宫格|故事板图|关键帧|首尾帧|延长视频|视频延长|续写视频|编辑视频|视频编辑|跨版本|翻译视频|视频翻译/u.test(request))
      seedanceDocs.push(files.reference25)
    if (/串[角人音色]|错配|错别字|拼写错误|解码失败|指纹[状纹]|噪[音声]|啸叫|水波纹|色差|风格不一|混[语音]|[时帧]长不一|效果不稳|(?:眼睛|瞳孔).{0,5}发光|(?:字幕|配乐|背景音乐|画幅|宽高比).{0,10}(?:失效|出现|多余|错误|错了|不对|效果差|不生效)|(?:意外|冒出|多出|还是有|仍有|出现了?).{0,5}(?:字幕|配乐|背景音乐|回音)/u.test(request))
      seedanceDocs.push(files.troubleshoot25)
    add(...seedanceDocs)
  }
  add(files.setting)
  if (stage !== 'outline') add(files.template, files.checklist, files.validation)
  if (isFight || /高武|武道|机甲|修仙/u.test(text)) add(files.fantasy)
  if (/校园|学长|校花|班主任|恋爱|谈恋爱|表白|告白/u.test(text))
    add(files.romance)
  if (/心声|内心独白|旁白|系统|手机|屏幕|弹窗|界面|\bOS\b/iu.test(text))
    add(files.screen)
  if (
    isFight ||
    context.crossSegment ||
    /复杂场景|巨物|机甲|异象|跨段|连续动作|运镜|镜头优化|五维|AUTO-HYBRID/iu.test(
      text,
    )
  ) {
    add(files.fiveGuide, files.fiveMain, files.fiveCore)
  }
  // Platform and director choices must originate from requested project settings, never a character's line.
  const requested25 = /(?:SD2[.]?5|Seedance\s*2[.]5)/iu.test(request)
  const requested20 = /(?:SD2[.]?0|Seedance\s*2[.]0)/iu.test(request)
  const hybrid = /AUTO-HYBRID/iu.test(request)
  if (requested20 && (!requested25 || !forSeedance)) add(files.sd20)
  else if (requested25 || hybrid) {
    add(files.sd25)
    if (hybrid) add(files.hybrid)
  }
  const directorRequested = /DIR-PR-001/iu.test(request)
  if (directorRequested)
    add(files.fiveGuide, files.fiveMain, files.fiveCore, files.director)
  const attachBuiltinCombat = isFight && context.combatEnabled !== false && !customCombat
  if (attachBuiltinCombat) {
    add(...collectBuiltinCombatFiles(stage, text, context.complete))
  }
  const finalize = (loaded: Awaited<ReturnType<typeof readScriptVideoSkillDocuments>>) => {
    if (stage === 'outline') return loaded
    const extras = [SAME_SCENE_TAIL_BLOCKING_GUIDANCE]
    if (customCombat) extras.push(formatCustomCombatGuidance(customCombat))
    else if (attachBuiltinCombat) extras.push(COMBAT_CONDITIONAL_GUIDANCE)
    return {
      ...loaded,
      instructions: [loaded.instructions, ...extras].join('\n\n'),
      ...(customCombat ? { reads: () => [...loaded.reads(), `combat-custom:${customCombat.id}`] } : {}),
    }
  }
  if (context.complete) return finalize(await readScriptVideoSkillDocuments(requested, requested, true))
  const allowed = new Set<string>(Object.values(files).filter(name =>
    name !== files.outline && name !== files.cultivation && name !== files.cultivationAdapter))
  for (const doc of [files.prompt25, files.text25, files.reference25, files.troubleshoot25])
    if (!seedanceDocs.includes(doc)) allowed.delete(doc)
  if (!directorRequested) allowed.delete(files.director)
  if (context.combatEnabled === false || customCombat) allowed.delete(files.fight)
  else for (const chapter of chapters) allowed.add(chapterPath(chapter))

  return finalize(await readScriptVideoSkillDocuments(requested, allowed))
}

export async function loadScriptVideoAssetSkill() {
  return (await readScriptVideoSkillDocuments([assetExtraction], new Set([assetExtraction]))).instructions
}

// Installed workspaces keep editable copies. Update the old storyboard instructions
// in the model's copy without replacing the surrounding custom guidance.
function workspaceStoryboardInstructions(name: string, text: string) {
  if (name === files.validation)
    return text.replaceAll('模型在一次回答中按已确认的主干事件顺序写完整集分镜',
      '生成正式分镜时，模型按本次请求指定的片段范围和确认的事件顺序提交 cards')
  if (name === files.adapter)
    return text.replaceAll('正式稿在一次请求中写完整集。', '生成正式分镜时，按本次请求的片段范围交付。')
      .replaceAll('按已确认大纲的顺序输出所有片段', '按生效时间表的顺序输出本次目标片段')
      .replaceAll('同一次回答里上一段的实际末镜', '上一段的实际末镜')
      .replaceAll('承上、机位、画面、对白说话人、音效和衔接都能关联资产。',
        '承上、画面、对白说话人、音效和衔接可按实际入画或发声关联资产。景别、机位和运镜保留技术描述，仅出现在这一栏的名称不关联素材，也不加 @ 引用。')
  return text
}

async function readScriptVideoSkillDocuments(requested: Iterable<string>, allowed: Set<string>, complete = false) {
  const roots = process.env.WORKSPACE_PATH
    ? [
        path.resolve(process.env.WORKSPACE_PATH, 'skills/script-to-video'),
        templateDirectory,
      ]
    : [templateDirectory]
  const documents = new Map<string, string>()
  async function readSkill(name: string) {
    if (!allowed.has(name))
      throw new Error('只能读取当前 Skill 目录中列出的参考文件')
    const existing = documents.get(name)
    if (existing !== undefined) return existing
    for (const root of complete && !projectAdapters.has(name) ? [templateDirectory] : roots) {
      try {
        const parent = await realpath(root)
        const full = await realpath(path.join(parent, name))
        if (!full.startsWith(parent + path.sep))
          throw new Error('参考资料路径超出当前 Skill')
        const text = await readFile(full, 'utf8')
        const content = root === templateDirectory ? text : workspaceStoryboardInstructions(name, text)
        documents.set(name, content)
        return content
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
      }
    }
    throw new Error('当前 Skill 所需参考文件缺失：' + name)
  }
  const snippets: string[] = []
  for (const name of requested)
    snippets.push('【' + name + '】\n' + (await readSkill(name)))
  return {
    instructions: snippets.join('\n\n'),
    allowed: [...allowed],
    readSkill,
    reads: () => [...documents.keys()],
  }
}
