import { scriptVideoCharacterBase } from './script-video-asset-identity.js'
import { hasScriptVideoInnerOs } from './script-video-inner-os.js'

export interface ProseDialogueAsset {
  id: string
  name: string
  kind?: string
  originalName?: string
  sourcePath?: string
  assetIdentity?: string
  aliases?: string[]
  isCrowd?: boolean
  voiceAudio?: { url: string; name: string }
  voiceMode?: string
  voiceProfile?: { gender?: string }
  voiceDescription?: { text?: string }
  imagePrompt?: string
}

export interface ProseDialogueMention {
  id: string
  name: string
  start: number
  end: number
  usage: 'visual' | 'speaker' | 'audio' | 'context'
  manualAudioId?: string
  declaredAudioId?: string
}

export interface ProseSpeakerBinding {
  /** Character offset in `body` right before `：` (or opening quote when colonless) for inline voice injection. */
  insertAt: number
  /** Resolved voice-capable character/creature asset ID. */
  characterId: string
  /** Optional explicit audio asset ID declared for this character. */
  audioId?: string
  /** Whether this utterance is an inner monologue / OS. */
  isInnerOs: boolean
  /** Preview of quoted speech for diagnostics/testing. */
  quotePreview: string
}

type Gender = 'female' | 'male'

const STAGE_HEADING_ONLY_RE = /^[ \t]*(?:\*{0,2})(?:第[一二三四五六七八九十\d]+阶段|阶段[一二三四五六七八九十\d]+)(?:\*{0,2})[ \t]*[：:]?[ \t]*$/u
const STAGE_HEADING_PREFIX_RE = /^[ \t]*(?:\*{0,2})(?:第[一二三四五六七八九十\d]+阶段|阶段[一二三四五六七八九十\d]+)(?:\*{0,2})[ \t]*[：:]/u
const STRUCTURED_DIALOGUE_PREFIX_RE = /^[ \t]*(?:[-*+][ \t]+)?(?:\*{1,2})?(?:对白[ \t]*[／/][ \t]*音效|对白|台词|画外音)(?:\*{1,2})?[ \t]*[：:]/u
const CAMERA_FOCUS_TO_RE = /(?:画面|镜头|特写|近景|中景|全景|焦点|机位)[^，,。！？；;\r\n]{0,6}给到?[ \t]*$/u
const EXTERNAL_SPEAKER_LABEL_RE = /^(?:广播|系统(?:面板|提示|播报|通知|语音|音)?|字幕|公告|通知|旁白|画外音|屏幕|机械音|电子音|提示音)(?:[ \t]*(?:（[^）\r\n]*）|\([^)\r\n]*\)|【[^】\r\n]*】))*[ \t]*$/u
const BARE_UNMATCHED_SPEAKER_LABEL_RE = /^[\p{Script=Han}A-Za-z0-9_·・-]{1,12}(?:[ \t]*(?:（[^）\r\n]*）|\([^)\r\n]*\)|【[^】\r\n]*】))*[ \t]*$/u
const PROSE_SPEECH_VERB_HINT_RE = /(?:说|问|道|答|喊|叫|唤|叹|笑|辩|应|喃喃|低语|自语|追问|反问|开口|插话|打断|脱口|默念|暗想|暗道|暗忖|心想|旁白|独白|心声|嘀咕|嘟囔|拍板|应诺|发问|轻声|低声|软声|哑声|柔声|急声|哽咽|嗓音|声音|话音|语调|语气|呈现|流淌|落下|落进|钩子|回道|补道|接道)/u
const OS_CUE_RE = /内心(?:旁白|独白|声音|话语|[ \t]*O\.?S\.?)|心声|心音|画外(?:音|独白|旁白)|旁白(?:呈现|响起|落下|流淌|道|说)|心(?:里|底|中|下|头|内)[^，,。！？；;\r\n]{0,8}(?:暗想|暗道|暗忖|默念|想着?|盘算|嘀咕|念叨|嘟囔|想道|思忖|响起|涌起|闪过|道)|暗自(?:嘀咕|想着?|思忖|默念|道)|暗想|暗道|暗忖|默念|腹诽|(?:^|[^\p{L}])(?:O\.?S\.?|V\.?O\.?)(?=$|[^\p{L}])/iu
const QUOTE_LEADING_OS_RE = /^[ \t]*(?:[（(【\[][ \t]*(?:O\.?S\.?|V\.?O\.?|内心(?:独白|旁白|OS)?|心声|画外音)[ \t]*[）)\]】])/iu
const NON_SPEECH_LEAD_RE = /(?:核心是|主题是|写着|写有|显示(?:着|出)?|字幕|屏幕(?:显示|浮现|出现)|标题|牌匾|门牌|看板|横幅|字样|意思是|意为|所谓|名为|叫做|称作)[ \t]*$/u
const SILENT_NON_OS_CLAUSE_RE = /(?:无声(?:地|的)?(?:张口|翕动|做口型|吐出|说|道|唤|动了动唇)|只动口型|用口型|嘴唇无声|不出声|未出声|没有出声)/u
const ONOMATOPOEIA_RE = /^(?:咔嚓|咔哒|吱呀|咯吱|嘎吱|噗嗤|汪汪|汪|喵|嗷|呜呜|呜|咚咚|咚|砰|啪嗒|啪|哒哒|扑通|咕噜|轰隆|叮当|叮|哐当|哗啦|沙沙|簌簌|滴答|呼呼|唰|嗤|嘶|哈哈|呵呵|哼|切|啧|咦|哎呀|啊|嗯|唔)+[！!。.~～…]*$/u

const QUOTE_CLOSER: Record<string, string> = {
  '“': '”',
  '「': '」',
  '『': '』',
  '"': '"',
}

// Tier A: Immediate object-taking preposition/verb right before `@X` (allows only short deictic or <=10 char adjective prefix, never a full locative participle like `端坐在小矮凳上的`)
const PRE_OBJECT_IMMEDIATE_RE = /(?:(?:向|朝|冲|对|对着|朝向|面向|望向|看向|盯向|凑向|迎向|扑向|靠向|贴向|追向|递向|走近|靠近|贴近|凑近|给|替|帮|把|将|被|让|令|使|叫|连同|同|与|和|跟|距|离|替着|帮着)[ \t]*(?:着|住|到|进|入|上|过|向)?|(?:看着|望着|盯着|瞧着|偷瞧着|凝望着|凝视着|注视着|瞥着|瞄着|斜睨着|端详着|打量着|揽住|扣住|握住|攥住|拉住|拽住|牵住|抱住|拥住|回抱住|按住|扶住|托住|护住|挡住|堵住|推开|松开|避开|撤离|远离|离开|放开|贴在|贴上|扶在|按在|靠在|倚在|抵住|擦过|轻咬|咬住|吻住|回吻住|回吻|亲吻|轻吻|扑进|带入|带进|按进|拥进|拥入|裹住|撞入|撞进|映着|听见|听到|听着|看见|看到|瞥见|望见|瞧见|发现|注意到|想起|想到|念着|记起|惹|弄疼|轻薄|委屈|欺负|瞒着|骗|追上|跟上|拦住|拉回|牵回|揉了揉|摸了摸|拍了拍|勾住|环抱着|抱着|拥着|朝屋内)[ \t]*(?:了|着|过|住|到|起|下|回)?)[ \t]*(?:眼前|身旁|身前|身后|怀里|怀中|半步外|近在咫尺|偏左|偏右|那位|那个|这位|这个|对面的?|[^，,。！？；;在上下里中旁边的\r\n]{0,10}的)?[ \t]*$/u

// Tier B: Transitive target verb / disposition preposition taking a long attributive `...的 @X` object
const LONG_OBJECT_VERB_RE = /(把|将|递向|望向|看向|朝向|面向|迎向|扑向|凑向|凝望着|凝视着|注视着|偷瞧着|望着|看着|盯着|打量着|端详着|映着|听见|听到|看见|看到|瞥见|抱住|拥住|回抱住|揽住|扣住|握住|扶住|按住|护住|推开|裹住|带入|带进|按进|拥进|拥入|撞入|撞进)/gu
const SUBJECT_PARTICIPLE_PRONOUN_RE = /^[ \t]*(?:他|她|它|对方|他们|她们|两人|众人)[ \t]*的[ \t]*$/u

// `在 @X ... 的注视下/怀里/面前` — @X is a spatial/background reference, not the clause subject
const IN_LOCATIVE_OPEN_RE = /(?:^|[，,；;。！？\s])在[ \t]*$/u
const IN_LOCATIVE_CLOSE_RE = /^[^，,。！？；;\r\n]{0,20}(?:的?(?:注视下|目光下|视线里|怀里|怀抱里|身前|身后|身旁|身侧|面前|眼前|耳畔|眼底|手下|臂弯里))/u

// Possessive speech noun after @X => @X IS the speaker (`@十七 的嗓音：“...”`)
const POSSESSIVE_SPEECH_AFTER_RE = /^[ \t]*的?[ \t]*(?:[^，,。！？；;：:\r\n]{0,12}?(?:嗓音|声音|声线|话音|话语|语调|语气|内心旁白|内心独白|内心OS|心声|低唤|轻唤|低语|呢喃|回答|回应|笑声|哽咽声|哭声|喊声|叫声))/iu

// Possessive body/state after @X when preceded by a verb/clause => @X is target/object
const POSSESSIVE_TARGET_AFTER_RE = /^[ \t]*的?[ \t]*(?:神色|眼神|表情|反应|视线|目光|脸|小脸|侧脸|耳垂|耳尖|耳根|唇|唇瓣|薄唇|肩|肩头|胸口|胸膛|腰|纤腰|腰际|腰身|手|双手|手腕|手指|指尖|掌心|后脑|额头|额角|衣襟|衣袖|身影|背影|呼吸|心跳|温度|体温|名字|误解|话|脑袋)/u

// Speech verbs allowing colonless prose quotes (e.g. `脱口而出“我不去！”`, `低声说“小心”`)
const COLONLESS_SPEECH_LEAD_RE = /(?:说道|问道|答道|喊道|叫道|唤道|笑道|冷笑道|叹道|骂道|喝道|辩道|应道|补道|接道|暗道|暗忖|轻声说|低声说|软声说|哑声说|柔声说|轻声问|低声问|急声问|急声道|脱口而出|低唤|轻唤|低喊|轻喊|怒喝|急辩|拍板|应诺|低语|呢喃|喃喃|自语|自言自语|嘀咕|嘟囔|念叨|追问|反问|插话|接话|回应|回答|默念|暗想|心想|心里想|心里念|心底想|心底默念|腹诽|内心独白(?:呈现)?|内心旁白(?:呈现)?|心声|说了句|问了句|补了句|补了一句|回了一句|说了一句|问了一句|喊了声|叫了声|唤了声|应了声|应了一声|低唤了一句|轻唤了一句)[ \t]*(?:一声|一句|道)?[ \t]*$/u

// Past-tense recap guard so colonless quotes like `刚颤声低唤出“阿、阿渔……”` are never misread as new speech
const PAST_RECAP_GUARD_RE = /(?:刚|刚刚|刚才|方才|先前|此前|之前|已经|想起|想到|听见|听到|听出|记得|回想起|方才听见|那声|那句|刚才那句|方才那句|先前那句)[ \t]*[^，,。！？；;\r\n]{0,12}$/u

// Post-attributed speech cue after a sentence-leading quote (`“别走！”@霍熠 急声喊道。`)
const POST_SPEECH_VERB_RE = /(?:说|问|道|答|喊|叫|唤|叹|笑|辩|应|喃喃|低语|自语|追问|反问|开口|插话|打断|脱口|低唤|轻唤|默念|暗想|心想|OS|心声|内心独白|内心旁白)/iu

// Pronoun in object/possessive position (NOT clause subject)
const NON_SUBJECT_PRONOUN_BEFORE_RE = /(?:的|在|于|向|朝|冲|对|给|替|帮|把|将|被|让|令|使|叫|同|与|和|跟|距|离|看|望|盯|瞧|偷瞧|凝望|凝视|注视|瞥|瞄|揽住|扣住|握住|攥住|拉住|拽住|牵住|抱住|拥住|回抱住|按住|扶住|托住|护住|推开|松开|避开|撤离|贴在|贴上|扶在|按在|靠在|倚在|抵住|擦过|轻咬|咬住|吻住|回吻|亲吻|轻吻|带入|带进|按进|拥进|裹住|撞入|映着|听见|听到|看见|看到|瞥见|惹|弄疼|轻薄|委屈|欺负|追上|跟上|贴近|靠近|凑近|落进|递向|指向|望着|看着|勾住|摸|碰|捏|拍|揉|搂|扯|问|答|哄|逗|怕|等|陪|送|迎|挡|救)[ \t]*(?:了|着|过|住|进|入|上|向|开|起|下|回)?[ \t]*$/u
const POSSESSIVE_PRONOUN_AFTER_RE = /^[ \t]*的[ \t]*(?!嗓音|声音|声线|话音|话语|语调|语气|内心旁白|内心独白|内心OS|心声)/iu
const SUBJECT_PRONOUN_CLAUSE_START_RE = /^[ \t]*(?:(?:此时|此刻|随后|随即|然而|可是?|却|但|只见|一边|于是|接着|忽然|突然|终于|同时|偏偏|甚至|竟然|竟|还是|连忙|立刻|马上|急忙|紧接着|下一刻|片刻后|半晌|说完|闻言|见状|见此|话音落下|这一刻|就在|而)[ \t]*)*$/u

function isVoiceCapableKind(kind?: string): boolean {
  return kind === 'character' || kind === 'creature'
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

function inferAssetGender(asset: ProseDialogueAsset): Gender | undefined {
  const profileGender = String(asset.voiceProfile?.gender || '').trim().toLowerCase()
  if (/^(?:f|female|女|女性)$/.test(profileGender)) return 'female'
  if (/^(?:m|male|男|男性)$/.test(profileGender)) return 'male'

  const voiceText = `${String(asset.voiceDescription?.text || '')} ${String(asset.voiceAudio?.name || '')}`
  const hasFemaleVoice = /女声|少女|御姐|萝莉|青年女|女音|甜软女/u.test(voiceText)
  const hasMaleVoice = /男声|少年|青年男|大叔|男音|低沉男|温润男/u.test(voiceText)
  if (hasFemaleVoice && !hasMaleVoice) return 'female'
  if (hasMaleVoice && !hasFemaleVoice) return 'male'

  const promptText = String(asset.imagePrompt || '').slice(0, 220)
  const hasFemaleImg = /女性|女子|少女|姑娘|女主|年轻女|襦裙|婚纱|长裙/u.test(promptText)
  const hasMaleImg = /男性|男子|少年|男主|青年男|英俊男|腹肌/u.test(promptText)
  if (hasFemaleImg && !hasMaleImg) return 'female'
  if (hasMaleImg && !hasFemaleImg) return 'male'

  const name = asset.name || ''
  const hasFemaleName = /襦裙|婚纱|睡裙|少女|女装|夫人|娘娘|小姐|公主|姑娘|阿姨|大娘|婆/u.test(name)
  const hasMaleName = /短打|长衫|西装|锦袍|盔甲|战甲|公子|少爷|王爷|皇帝|将军|暗卫|先生|大叔/u.test(name)
  if (hasFemaleName && !hasMaleName) return 'female'
  if (hasMaleName && !hasFemaleName) return 'male'

  return undefined
}

interface ActorOccurrence {
  start: number
  end: number
  id: string
  baseName: string
  gender?: Gender
  role: 'subject' | 'object'
}

interface FoundQuote {
  /** Exact offset where inline voice cue `（音色参考@音频N）` should be inserted. */
  insertAt: number
  quoteStart: number
  quoteEnd: number
  innerText: string
  leadIn: string
  isInnerOs: boolean
  postAttributed?: boolean
  postText?: string
  postStart?: number
}

function findMatchingQuoteClose(text: string, openIdx: number): number {
  const openCh = text[openIdx]!
  const closeCh = QUOTE_CLOSER[openCh]
  if (!closeCh) return -1
  for (let i = openIdx + 1; i < text.length; i++) {
    if (text[i] === '\n' || text[i] === '\r') return -1
    if (text[i] === closeCh) return i
  }
  return -1
}

function classifyActorRole(text: string, start: number, end: number, sentenceStart: number): 'subject' | 'object' {
  const beforeInSentence = text.slice(sentenceStart, start)
  const lastBreak = Math.max(
    beforeInSentence.lastIndexOf('，'),
    beforeInSentence.lastIndexOf(','),
    beforeInSentence.lastIndexOf('；'),
    beforeInSentence.lastIndexOf(';'),
    beforeInSentence.lastIndexOf('——'),
  )
  const beforeClause = lastBreak >= 0 ? beforeInSentence.slice(lastBreak + 1) : beforeInSentence
  const afterRest = text.slice(end, Math.min(text.length, end + 40))
  const afterBreak = afterRest.search(/[，,。！？；;：:\r\n]/u)
  const afterClause = afterBreak >= 0 ? afterRest.slice(0, afterBreak) : afterRest

  // `@角色 的嗓音 / 内心旁白` is explicitly a speaker subject
  if (POSSESSIVE_SPEECH_AFTER_RE.test(afterClause)) return 'subject'

  // `在 @角色 ... 的注视下/怀里` is a background/object frame
  if (IN_LOCATIVE_OPEN_RE.test(beforeClause) && IN_LOCATIVE_CLOSE_RE.test(afterRest)) return 'object'

  // Camera framing phrases like `画面特写给到 @霍熠` / `镜头给到 @十七` introduce the subject, never an object
  if (CAMERA_FOCUS_TO_RE.test(beforeClause)) return 'subject'

  // Tier A: Immediate object-taking preposition or transitive target verb right before `@X`
  if (PRE_OBJECT_IMMEDIATE_RE.test(beforeClause)) return 'object'

  // Tier B: Long attributive `...的 @X` that is the object of a transitive verb / disposition preposition earlier in the sentence
  if (/的[ \t]*$/u.test(beforeClause)) {
    let lastMatch: { verb: string; index: number; end: number } | undefined
    for (const m of beforeInSentence.matchAll(LONG_OBJECT_VERB_RE)) {
      lastMatch = { verb: m[1]!, index: m.index!, end: m.index! + m[0].length }
    }
    if (lastMatch && beforeInSentence.length - lastMatch.end <= 96) {
      const beforeVerb = beforeInSentence.slice(0, lastMatch.index).trim()
      const betweenVerbAndActor = beforeInSentence.slice(lastMatch.end)
      // Reject sentence-initial subject participles like `环抱着她的 @十七` / `望着他的 @安渔`
      const isSubjectParticiple = !beforeVerb && SUBJECT_PARTICIPLE_PRONOUN_RE.test(betweenVerbAndActor)
      if (!isSubjectParticiple && (beforeVerb.length > 0 || /^(?:把|将|递向|望向|看向|朝向|面向)$/u.test(lastMatch.verb))) {
        return 'object'
      }
    }
  }

  // Preceded by non-empty clause + followed by possessed body/state (`... @安渔 的神色 / 的手腕`)
  if (beforeClause.trim().length > 0 && POSSESSIVE_TARGET_AFTER_RE.test(afterClause)) return 'object'

  return 'subject'
}

function findLastSubjectPronoun(text: string, from: number, to: number): { offset: number; gender: Gender } | undefined {
  let found: { offset: number; gender: Gender } | undefined
  const slice = text.slice(from, to)
  for (const m of slice.matchAll(/[她他]/gu)) {
    const rel = m.index!
    const abs = from + rel
    const before = slice.slice(Math.max(0, rel - 20), rel)
    const after = slice.slice(rel + 1, rel + 6)
    if (POSSESSIVE_PRONOUN_AFTER_RE.test(after)) continue
    if (NON_SUBJECT_PRONOUN_BEFORE_RE.test(before)) continue
    const clauseTail = before.split(/[，,。！？；;——\r\n]/u).at(-1) || ''
    if (!SUBJECT_PRONOUN_CLAUSE_START_RE.test(clauseTail)) {
      continue
    }
    found = { offset: abs, gender: m[0] === '她' ? 'female' : 'male' }
  }
  return found
}

function collectSentenceQuotes(
  line: string,
  lineStart: number,
  existingSpeakersOnLine: readonly ProseDialogueMention[],
  inlineVoiceMarkerSpans: ReadonlyArray<{ start: number; end: number }> = [],
): FoundQuote[] {
  const quotes: FoundQuote[] = []
  let i = 0
  while (i < line.length) {
    const ch = line[i]!
    if (!(ch in QUOTE_CLOSER)) {
      i++
      continue
    }
    const closeIdx = findMatchingQuoteClose(line, i)
    if (closeIdx < 0) {
      i++
      continue
    }
    const innerText = line.slice(i + 1, closeIdx)
    const absQuoteStart = lineStart + i
    const absQuoteEnd = lineStart + closeIdx + 1

    // Skip empty or pure onomatopoeia quotes
    if (!innerText.trim() || ONOMATOPOEIA_RE.test(innerText.trim())) {
      i = closeIdx + 1
      continue
    }

    // Look backward on the line before opening quote (skipping optional parenthetical stage direction right before quote)
    let beforeQuoteIdx = i
    while (beforeQuoteIdx > 0 && /[ \t]/.test(line[beforeQuoteIdx - 1]!)) beforeQuoteIdx--
    // Allow optional `（轻声）` / `(OS)` right between colon and opening quote
    let scanBack = beforeQuoteIdx
    while (scanBack > 0 && /[）)\]】]/.test(line[scanBack - 1]!)) {
      const closer = line[scanBack - 1]!
      const opener = closer === '）' ? '（' : closer === ')' ? '(' : closer === '】' ? '【' : '['
      const openPos = line.lastIndexOf(opener, scanBack - 2)
      if (openPos < 0 || scanBack - openPos > 32) break
      scanBack = openPos
      while (scanBack > 0 && /[ \t]/.test(line[scanBack - 1]!)) scanBack--
    }

    const hasColon = scanBack > 0 && (line[scanBack - 1] === '：' || line[scanBack - 1] === ':')
    const colonIdx = hasColon ? scanBack - 1 : -1

    // Find current sentence start on this line (skipping any leading closing quote from a previous turn `。”`)
    const prevSentBreak = Math.max(
      line.lastIndexOf('。', Math.max(0, i - 1)),
      line.lastIndexOf('！', Math.max(0, i - 1)),
      line.lastIndexOf('？', Math.max(0, i - 1)),
      line.lastIndexOf('!', Math.max(0, i - 1)),
      line.lastIndexOf('?', Math.max(0, i - 1)),
    )
    let sentStart = prevSentBreak >= 0 ? prevSentBreak + 1 : 0
    while (sentStart < i && /[”」』" \t]/.test(line[sentStart]!)) sentStart++
    const leadIn = line.slice(sentStart, hasColon ? colonIdx : i)
    // For OS vs silent checks on a second quote within the same sentence, only inspect text after the previous closing quote
    const lastQuoteEndBefore = quotes.length > 0 ? Math.max(sentStart, quotes[quotes.length - 1]!.quoteEnd - lineStart) : sentStart
    const localLeadIn = line.slice(lastQuoteEndBefore, hasColon ? colonIdx : i)

    // Skip if already handled by existing DIALOGUE_SPEAKER_FOLLOW or an inline voice marker `【对白/OS/旁白：@角色】` on this colon
    if (hasColon) {
      const absColon = lineStart + colonIdx
      const alreadyBoundBySpeaker = existingSpeakersOnLine.some(
        sp => sp.end <= absColon && absColon - sp.end <= 60 && !/[。！？；;“”「」『』"：:]/u.test(line.slice(Math.max(0, sp.end - lineStart), colonIdx)),
      )
      const alreadyBoundByMarker = inlineVoiceMarkerSpans.some(
        m => m.end <= absColon && absColon - m.end <= 16 && /^[ \t]*$/u.test(line.slice(Math.max(0, m.end - lineStart), colonIdx)),
      )
      if (alreadyBoundBySpeaker || alreadyBoundByMarker) {
        i = closeIdx + 1
        continue
      }
      if (NON_SPEECH_LEAD_RE.test(localLeadIn)) {
        i = closeIdx + 1
        continue
      }
      const betweenColonAndQuote = line.slice(colonIdx + 1, i)
      const isInnerOs = OS_CUE_RE.test(localLeadIn)
        || hasScriptVideoInnerOs(localLeadIn)
        || OS_CUE_RE.test(betweenColonAndQuote)
        || QUOTE_LEADING_OS_RE.test(innerText)
      const leadInImmediateClause = localLeadIn.split(/[，,；;——]/u).at(-1) || ''
      if (!isInnerOs && SILENT_NON_OS_CLAUSE_RE.test(leadInImmediateClause)) {
        i = closeIdx + 1
        continue
      }
      quotes.push({
        insertAt: absColon,
        quoteStart: absQuoteStart,
        quoteEnd: absQuoteEnd,
        innerText,
        leadIn,
        isInnerOs,
      })
      i = closeIdx + 1
      continue
    }

    // Skip colonless quote immediately preceded by an explicit inline voice marker (`【对白：@角色】“你好”`)
    if (inlineVoiceMarkerSpans.some(
      m => m.end <= absQuoteStart && absQuoteStart - m.end <= 16 && /^[ \t]*$/u.test(line.slice(Math.max(0, m.end - lineStart), i)),
    )) {
      i = closeIdx + 1
      continue
    }

    // Pattern 2: Colonless explicit speech/OS verb right before quote (not past recap)
    if (COLONLESS_SPEECH_LEAD_RE.test(leadIn) && !PAST_RECAP_GUARD_RE.test(leadIn)) {
      const isInnerOs = OS_CUE_RE.test(leadIn) || hasScriptVideoInnerOs(leadIn) || QUOTE_LEADING_OS_RE.test(innerText)
      quotes.push({
        insertAt: absQuoteStart,
        quoteStart: absQuoteStart,
        quoteEnd: absQuoteEnd,
        innerText,
        leadIn,
        isInnerOs,
      })
      i = closeIdx + 1
      continue
    }

    // Pattern 3: Post-attributed quote starting a sentence (`“别走！”@霍熠 喊道。`)
    if (!leadIn.trim()) {
      const afterSlice = line.slice(closeIdx + 1)
      const endBreak = afterSlice.search(/[。！？\r\n]/u)
      const postText = (endBreak >= 0 ? afterSlice.slice(0, endBreak) : afterSlice).slice(0, 36)
      if (postText.trim() && POST_SPEECH_VERB_RE.test(postText)) {
        const isInnerOs = OS_CUE_RE.test(postText) || hasScriptVideoInnerOs(postText) || QUOTE_LEADING_OS_RE.test(innerText)
        quotes.push({
          insertAt: absQuoteStart,
          quoteStart: absQuoteStart,
          quoteEnd: absQuoteEnd,
          innerText,
          leadIn: '',
          isInnerOs,
          postAttributed: true,
          postText,
          postStart: absQuoteEnd,
        })
      } else if (!afterSlice.trim() && i === line.search(/\S/u) && [...innerText.trim()].length >= 2) {
        // Pattern 4: Standalone dialogue line (`“愿意……我愿意！”`)
        const isInnerOs = QUOTE_LEADING_OS_RE.test(innerText)
        quotes.push({
          insertAt: absQuoteStart,
          quoteStart: absQuoteStart,
          quoteEnd: absQuoteEnd,
          innerText,
          leadIn: '',
          isInnerOs,
        })
      }
    }

    i = closeIdx + 1
  }
  return quotes
}

/**
 * Scan prose continuous-performance lines (e.g. 老唐 30s 四阶段连续表演) for dialogue & OS quotes
 * that were not already matched by structured `【配音指令】` / `【台词】` / adjacent-colon patterns.
 * Returns exact speaker bindings so both `reference-guide` and `inline` delivery modes attach
 * character reference voice audio (`@音频N`) reliably.
 */
export function scanProseDialogueAttributions<A extends ProseDialogueAsset>(params: {
  body: string
  mentions: readonly ProseDialogueMention[]
  byId: ReadonlyMap<string, A>
  excluded: ReadonlySet<string>
  declaredAudioByCharacterId: ReadonlyMap<string, string>
  nonDialogueLineRe: RegExp
  dubbingLineRe: RegExp
  bracketedDialogueLineRe: RegExp
  inlineVoiceMarkerSpans?: ReadonlyArray<{ start: number; end: number }>
}): ProseSpeakerBinding[] {
  const {
    body,
    mentions,
    byId,
    excluded,
    declaredAudioByCharacterId,
    nonDialogueLineRe,
    dubbingLineRe,
    bracketedDialogueLineRe,
    inlineVoiceMarkerSpans = [],
  } = params

  // 1. Collect all active voice-capable character/creature assets appearing in this card
  const activeCharMap = new Map<string, { asset: A; baseName: string; gender?: Gender }>()
  const baseToAssetIds = new Map<string, string[]>()
  const aliasToAssetIds = new Map<string, string[]>()

  for (const m of mentions) {
    if (m.usage === 'audio' || excluded.has(m.id)) continue
    const asset = byId.get(m.id)
    if (!asset || !isVoiceCapableKind(asset.kind)) continue
    if (!activeCharMap.has(asset.id)) {
      const baseName = scriptVideoCharacterBase(asset).replace(/V\d+$/u, '').trim() || asset.name.trim()
      const gender = inferAssetGender(asset)
      activeCharMap.set(asset.id, { asset, baseName, gender })
      const list = baseToAssetIds.get(baseName) ?? []
      if (!list.includes(asset.id)) list.push(asset.id)
      baseToAssetIds.set(baseName, list)
      for (const rawAlias of asset.aliases ?? []) {
        const alias = rawAlias.trim()
        if (alias.length >= 2) {
          const al = aliasToAssetIds.get(alias) ?? []
          if (!al.includes(asset.id)) al.push(asset.id)
          aliasToAssetIds.set(alias, al)
        }
      }
    }
  }

  if (activeCharMap.size === 0) return []

  const nonCrowdCharacters = [...activeCharMap.values()].filter(
    entry => entry.asset.kind === 'character' && !entry.asset.isCrowd,
  )
  const fallbackUniqueChar = nonCrowdCharacters.length === 1
    ? nonCrowdCharacters[0]
    : activeCharMap.size === 1
      ? [...activeCharMap.values()][0]
      : undefined

  // Build bare base-name matcher for prose where user wrote `十七` or `安渔` without `@`
  const bareBaseTerms = [...new Set([...baseToAssetIds.keys(), ...aliasToAssetIds.keys()])]
    .filter(term => [...term].length >= 2)
    .sort((a, b) => b.length - a.length)
  const bareBaseRe = bareBaseTerms.length
    ? new RegExp(bareBaseTerms.map(escapeRegExp).join('|'), 'gu')
    : undefined

  const bindings: ProseSpeakerBinding[] = []
  const lastCostumeByBase = new Map<string, string>()

  // Pre-seed last costume order from initial mentions (e.g. `人物：` header)
  for (const m of mentions) {
    const info = activeCharMap.get(m.id)
    if (info && !lastCostumeByBase.has(info.baseName)) {
      lastCostumeByBase.set(info.baseName, info.asset.id)
    }
  }

  let cardLastSubject: { id: string; baseName: string; gender?: Gender } | undefined
  let stageLastSubject: { id: string; baseName: string; gender?: Gender } | undefined
  const stageLastByGender: Partial<Record<Gender, { id: string; baseName: string; gender?: Gender }>> = {}

  const resolveByBase = (term: string): { id: string; baseName: string; gender?: Gender } | undefined => {
    const ids = baseToAssetIds.get(term) ?? aliasToAssetIds.get(term)
    if (!ids?.length) return undefined
    if (ids.length === 1) {
      const entry = activeCharMap.get(ids[0]!)
      return entry ? { id: entry.asset.id, baseName: entry.baseName, gender: entry.gender } : undefined
    }
    const base = activeCharMap.get(ids[0]!)?.baseName
    const preferredId = (base && lastCostumeByBase.get(base)) || ids[0]!
    const entry = activeCharMap.get(preferredId)
    return entry ? { id: entry.asset.id, baseName: entry.baseName, gender: entry.gender } : undefined
  }

  const uniqueCharByGender = (gender: Gender): { id: string; baseName: string; gender?: Gender } | undefined => {
    const matches = nonCrowdCharacters.filter(entry => entry.gender === gender)
    // If all matches share the same base character (e.g. 2 costumes of 十七), pick the active costume
    const distinctBases = new Set(matches.map(e => e.baseName))
    if (distinctBases.size === 1 && matches.length >= 1) {
      const base = matches[0]!.baseName
      const activeId = lastCostumeByBase.get(base) ?? matches[0]!.asset.id
      const entry = activeCharMap.get(activeId) ?? matches[0]!
      return { id: entry.asset.id, baseName: entry.baseName, gender: entry.gender }
    }
    // Elimination deduction for 2-character scenes where one character has opposite known gender and the other has unknown gender
    const opposite: Gender = gender === 'female' ? 'male' : 'female'
    const allDistinctBases = new Set(nonCrowdCharacters.map(e => e.baseName))
    if (matches.length === 0 && allDistinctBases.size === 2) {
      const unknownEntries = nonCrowdCharacters.filter(entry => !entry.gender)
      const oppositeEntries = nonCrowdCharacters.filter(entry => entry.gender === opposite)
      const unknownBases = new Set(unknownEntries.map(e => e.baseName))
      if (unknownBases.size === 1 && oppositeEntries.length >= 1) {
        const base = unknownEntries[0]!.baseName
        const activeId = lastCostumeByBase.get(base) ?? unknownEntries[0]!.asset.id
        const entry = activeCharMap.get(activeId) ?? unknownEntries[0]!
        return { id: entry.asset.id, baseName: entry.baseName, gender }
      }
    }
    return undefined
  }

  for (const lineMatch of body.matchAll(/[^\r\n]+/gu)) {
    const line = lineMatch[0]
    const lineStart = lineMatch.index!
    const lineEnd = lineStart + line.length

    if (STAGE_HEADING_ONLY_RE.test(line)) {
      stageLastSubject = undefined
      continue
    }
    if (STAGE_HEADING_PREFIX_RE.test(line)) {
      stageLastSubject = undefined
    }

    // Track costume updates even on metadata/action lines, but never emit prose dialogue on metadata lines
    const lineMentions = mentions.filter(m => m.start >= lineStart && m.end <= lineEnd)
    for (const m of lineMentions) {
      const info = activeCharMap.get(m.id)
      if (info) lastCostumeByBase.set(info.baseName, info.asset.id)
    }

    if (
      nonDialogueLineRe.test(line)
      || dubbingLineRe.test(line)
      || bracketedDialogueLineRe.test(line)
      || STRUCTURED_DIALOGUE_PREFIX_RE.test(line)
    ) {
      continue
    }

    const existingSpeakersOnLine = lineMentions.filter(m => m.usage === 'speaker')

    // Collect character actor occurrences on this line (explicit mentions + bare base names outside quotes)
    const quoteSpansOnLine: Array<[number, number]> = []
    for (const qm of line.matchAll(/“[^”\r\n]*”|「[^」\r\n]*」|『[^』\r\n]*』|"[^"\r\n]*"/gu)) {
      quoteSpansOnLine.push([lineStart + qm.index!, lineStart + qm.index! + qm[0].length])
    }
    const inLineQuote = (absPos: number) => quoteSpansOnLine.some(([s, e]) => absPos >= s && absPos < e)

    const lineActors: ActorOccurrence[] = []
    const occupied: Array<[number, number]> = []

    // Sentence boundaries on this line: outside-quote sentence terminators PLUS quote-final terminators (`。”` / `！”` / `？”` / `……”`)
    const sentenceStarts = [lineStart]
    for (const sm of line.matchAll(/[。！？!?]/gu)) {
      const absPos = lineStart + sm.index!
      if (!inLineQuote(absPos)) sentenceStarts.push(absPos + 1)
    }
    for (const [qStart, qEnd] of quoteSpansOnLine) {
      const innerLastChar = body[qEnd - 2] || ''
      const afterQuoteChar = body[qEnd] || ''
      if (/[。！？!?…]/u.test(innerLastChar) && !/[，,、]/u.test(afterQuoteChar)) {
        sentenceStarts.push(qEnd)
      }
    }
    sentenceStarts.sort((a, b) => a - b)
    const sentenceStartFor = (absPos: number) => {
      let s = lineStart
      for (const cand of sentenceStarts) {
        if (cand <= absPos) s = cand
        else break
      }
      return s
    }

    for (const m of lineMentions) {
      if (m.usage === 'audio') continue
      const info = activeCharMap.get(m.id)
      if (!info) continue
      const role = classifyActorRole(body, m.start, m.end, sentenceStartFor(m.start))
      lineActors.push({
        start: m.start,
        end: m.end,
        id: info.asset.id,
        baseName: info.baseName,
        gender: info.gender,
        role,
      })
      occupied.push([m.start, m.end])
    }

    if (bareBaseRe) {
      for (const bm of line.matchAll(bareBaseRe)) {
        const absStart = lineStart + bm.index!
        const absEnd = absStart + bm[0].length
        if (inLineQuote(absStart)) continue
        if (occupied.some(([s, e]) => absStart < e && absEnd > s)) continue
        const resolved = resolveByBase(bm[0])
        if (!resolved) continue
        const role = classifyActorRole(body, absStart, absEnd, sentenceStartFor(absStart))
        lineActors.push({
          start: absStart,
          end: absEnd,
          id: resolved.id,
          baseName: resolved.baseName,
          gender: resolved.gender,
          role,
        })
        occupied.push([absStart, absEnd])
      }
    }

    lineActors.sort((a, b) => a.start - b.start)

    // Find all prose quotes on this line
    const lineMarkers = inlineVoiceMarkerSpans.filter(m => m.start >= lineStart && m.end <= lineEnd)
    const quotes = collectSentenceQuotes(line, lineStart, existingSpeakersOnLine, lineMarkers)

    // Walk line chronologically so subject updates from earlier sentences feed later sentences/quotes
    let actorCursor = 0
    const advanceActorsUntil = (limitOffset: number) => {
      while (actorCursor < lineActors.length && lineActors[actorCursor]!.end <= limitOffset) {
        const actor = lineActors[actorCursor]!
        lastCostumeByBase.set(actor.baseName, actor.id)
        const ref = { id: actor.id, baseName: actor.baseName, gender: actor.gender }
        if (actor.gender) stageLastByGender[actor.gender] = ref
        if (actor.role === 'subject') {
          stageLastSubject = ref
          cardLastSubject = ref
        }
        actorCursor++
      }
    }

    for (const quote of quotes) {
      advanceActorsUntil(quote.quoteStart)

      let chosen: { id: string; baseName: string; gender?: Gender } | undefined

      if (quote.postAttributed && quote.postStart !== undefined && quote.postText) {
        const postEnd = quote.postStart + quote.postText.length
        const postActors = lineActors.filter(a => a.start >= quote.postStart! && a.end <= postEnd)
        const postSubj = postActors.find(a => a.role === 'subject') ?? postActors[0]
        if (postSubj) {
          chosen = { id: postSubj.id, baseName: postSubj.baseName, gender: postSubj.gender }
        } else {
          const postPronoun = findLastSubjectPronoun(body, quote.postStart, postEnd)
          if (postPronoun) {
            chosen = stageLastByGender[postPronoun.gender] ?? uniqueCharByGender(postPronoun.gender)
          }
        }
      }

      if (!chosen) {
        const sentStart = sentenceStartFor(quote.quoteStart)
        const sentActors = lineActors.filter(a => a.start >= sentStart && a.end <= quote.quoteStart)
        const lastSentSubject = [...sentActors].reverse().find(a => a.role === 'subject')
        const lastSentPronoun = findLastSubjectPronoun(body, sentStart, quote.quoteStart)

        if (lastSentSubject && (!lastSentPronoun || lastSentSubject.start > lastSentPronoun.offset)) {
          chosen = { id: lastSentSubject.id, baseName: lastSentSubject.baseName, gender: lastSentSubject.gender }
        } else if (lastSentPronoun) {
          const baseCandidate = lastSentSubject
            ? { id: lastSentSubject.id, baseName: lastSentSubject.baseName, gender: lastSentSubject.gender }
            : stageLastSubject ?? cardLastSubject
          if (baseCandidate?.gender === lastSentPronoun.gender) {
            chosen = baseCandidate
          } else {
            chosen = stageLastByGender[lastSentPronoun.gender]
              ?? uniqueCharByGender(lastSentPronoun.gender)
              ?? (baseCandidate && !baseCandidate.gender ? baseCandidate : undefined)
              ?? baseCandidate
          }
        } else if (lastSentSubject) {
          chosen = { id: lastSentSubject.id, baseName: lastSentSubject.baseName, gender: lastSentSubject.gender }
        } else {
          // Do NOT hijack an explicit external/unmatched speaker label (e.g. `广播：“...”`, `系统面板（OV）：“...”`, `巡夜人：“...”`)
          const leadTrim = quote.leadIn.trim()
          const isExternalOrUnmatchedLabel = leadTrim.length > 0 && (
            EXTERNAL_SPEAKER_LABEL_RE.test(leadTrim)
            || (BARE_UNMATCHED_SPEAKER_LABEL_RE.test(leadTrim) && !PROSE_SPEECH_VERB_HINT_RE.test(leadTrim))
          )
          if (!isExternalOrUnmatchedLabel) {
            chosen = stageLastSubject ?? cardLastSubject ?? (fallbackUniqueChar
              ? { id: fallbackUniqueChar.asset.id, baseName: fallbackUniqueChar.baseName, gender: fallbackUniqueChar.gender }
              : undefined)
          }
        }
      }

      // Self-vocative guard on spoken (non-OS) 2-person dialogue:
      // If resolved speaker's own base name is addressed as vocative at the start of the quote (e.g. `“阿渔，不可。”`),
      // and there is another active speaking character, prefer the other character.
      if (chosen && !quote.isInnerOs && nonCrowdCharacters.length === 2) {
        const vocativeRe = new RegExp(`^[\\s]*${escapeRegExp(chosen.baseName)}[，,、！!？?]`, 'u')
        if (vocativeRe.test(quote.innerText)) {
          const other = nonCrowdCharacters.find(entry => entry.baseName !== chosen!.baseName)
          if (other) {
            const activeId = lastCostumeByBase.get(other.baseName) ?? other.asset.id
            const entry = activeCharMap.get(activeId) ?? other
            chosen = { id: entry.asset.id, baseName: entry.baseName, gender: entry.gender }
          }
        }
      }

      if (chosen) {
        const activeId = lastCostumeByBase.get(chosen.baseName) ?? chosen.id
        const audioId = declaredAudioByCharacterId.get(activeId) ?? declaredAudioByCharacterId.get(chosen.id)
        bindings.push({
          insertAt: quote.insertAt,
          characterId: activeId,
          ...(audioId ? { audioId } : {}),
          isInnerOs: quote.isInnerOs,
          quotePreview: quote.innerText.slice(0, 24),
        })
      }
    }

    advanceActorsUntil(lineEnd)
  }

  return bindings
}
