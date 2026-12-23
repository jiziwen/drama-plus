// ============================================================================
// 阶段 2（drama-asset-pack 专属）：0.618 黄金比例全身三视图、左一右二场景三宫格、
// 白底单体道具模板与按资产类型智能画风过滤规则（可直接修改并 push-skill 同步网页）
// ============================================================================

export const CHARACTER_LAYOUT_TITLE = '角色设定参考图（正脸特写＋服装三视图＋细节特写）。'
export const CHARACTER_LAYOUT_CLOSING = '构图采用上述布局，以下描述用于角色设定和画风。'

export const CHARACTER_THREE_VIEW_LAYOUT = [
  `${CHARACTER_LAYOUT_TITLE}16:9 横向构图，纯白无缝背景，柔和均匀的棚拍光。`,
  '左侧约占 32%，为正面头部与肩胸肖像特写。完整展示头顶、面容、发型、已有发饰和服装真实领口层次，角色表情中性。',
  '中部约占 54%，从左到右并排展示严格正面、严格 90 度侧面、严格 180 度背面三个完整全身视图。三个视图均从头顶到鞋底完整入镜，完整保留头部、面容、发型、服装与鞋靴。',
  '三个全身视图严格遵循经典 0.618 黄金人体解剖比例（约 7.5–8 头身影视演员挺拔身姿）：肩宽自然适中（约两头至两头半宽，头肩比例协调）；腰线/腰带位于全身黄金分割点（头顶至腰线占总身高约 38%，腰线至鞋底占总身高约 62%）；胯部/裆线位于全身总高度正中 50%（上半身与下肢等长）；自然垂臂时手腕齐平胯部、指尖落在大腿中上段（明显高于膝盖），大腿与小腿修长匀称有力。',
  '三个全身视图上下预留充足纯白留白（人物总高约占画布高度的 75%–80%，头顶与鞋底均不贴画布边缘），三幅全身严格等比例同身高，发髻顶端、肩线与鞋底基线齐平于同一水平线；自然放松站姿，双臂自然垂落，双手放松空置，不持道具。同一角色的五官、体型、服装和配饰（古装交领统一传统右衽，穿着者左襟压右襟，从观众视角呈小写 y 字形向右腋掩合）在不同视角完全一致。',
  '最右侧约占 14%，从上到下排列三个矩形细节特写，格间以窄白色留白分隔。依次优先展示发型或发饰、肩部或领口的结构与工艺、腰部结构或配饰。按角色已有设定选取辨识细节。',
  `保持各栏服装的颜色、材质、纹样和配饰一致。肤色干净自然，不参考明星或真实网红面容。画面无文字、标签、水印、官方徽章标志或其他人物。${CHARACTER_LAYOUT_CLOSING}`,
].join('\n')

const PREVIOUS_CHARACTER_LAYOUT = [
  '角色设定参考图（正脸特写＋三视图）。左侧是正脸特写，完整展示头部和肩部。右侧按正面、90 度侧面、背面排列三张等高全身图，头顶和脚底对齐。',
  '四个视图是同一角色的同一套造型，面容、发型、体型、服装和配饰一致。面部表情中性，全身采用自然 A 字站姿。纯白背景，柔和均匀的光线。画面无文字、水印或其他人物。',
  '构图以以上布局为准，以下描述用于角色设定和画风。',
  '',
].join('\n')

export const CROWD_GROUP_LAYOUT =
  '群众群像参考图，16:9 横向构图，纯白无缝背景，柔和均匀光线。按描述人数正面全身自然错落站立，头顶至鞋底完整入镜，真实自然 6.5–7 头身比例，互不遮挡。每个人的长相、身形和服饰有辨识度，双手空置自然垂落。单幅画面，不分栏，不做局部特写。'

const SCENE_LAYOUT_HEADING = '[5.三宫格多机位排版]'
const SCENE_LAYOUT_START_RE = /\[5[.．]\s*(?:四宫格|三宫格|三视角|三视图)?多机位排版\]/u
const EXPLICIT_OUTDOOR_RE = /类型\s*[:：]\s*(?:室外|户外|露天|自然环境|半开放|庭院|广场|街道|山林)/u
const EXPLICIT_INDOOR_RE = /类型\s*[:：]\s*[^；。\n]*?(?:室内|殿内|房内|舱内|密室|地宫|牢房|死牢)/u
const OUTDOOR_CUE_RE = /(?:室外|户外|露天|大殿外|殿外|宫外|府外|城外|广场|校场|外长廊|长廊|庭院|院落|花园|御道|街道|街巷|山林|山谷|荒野|渡口|码头|竹林|城门外)/u
const INDOOR_CUE_RE = /(?:室内|殿内|大殿内|宫内|寝宫|寝殿|房内|客房|书房|书斋|大堂|正堂|偏殿|正殿|厅内|天牢|牢房|石室|密室|地牢|帐内|营帐|客栈|酒楼|茶楼|车厢|船舱|洞府)/u

export function isIndoorScenePrompt(prompt, name) {
  const combined = `${name ?? ''}\n${prompt}`
  if (EXPLICIT_OUTDOOR_RE.test(prompt)) return false
  if (EXPLICIT_INDOOR_RE.test(prompt)) {
    if (/(?:经庭院|越庭院|俯全院|露天庭院|庭院平拍)/u.test(prompt)) return false
    return true
  }
  if (OUTDOOR_CUE_RE.test(name ?? '')) return false
  if (INDOOR_CUE_RE.test(combined) && !OUTDOOR_CUE_RE.test(prompt)) return true
  return /(?:四壁|围墙内|高顶|殿门|房门|宫殿内|殿内)/u.test(prompt) && !OUTDOOR_CUE_RE.test(name ?? '')
}

export function stripCharacterLayout(prompt) {
  for (const prefix of [`${CHARACTER_THREE_VIEW_LAYOUT}\n`, PREVIOUS_CHARACTER_LAYOUT]) {
    if (prompt.startsWith(prefix)) return prompt.slice(prefix.length)
  }
  if (prompt.startsWith(CHARACTER_LAYOUT_TITLE)) {
    const layoutEnd = prompt.indexOf(CHARACTER_LAYOUT_CLOSING)
    if (layoutEnd !== -1) return prompt.slice(layoutEnd + CHARACTER_LAYOUT_CLOSING.length).trimStart()
  }
  return prompt
}

export function buildStandardAssetImagePrompt(kind, prompt, name, isCrowd = false) {
  if (kind === 'character' && isCrowd) {
    const body = stripCharacterLayout(prompt)
    return !body || body.startsWith(CROWD_GROUP_LAYOUT) ? body : `${CROWD_GROUP_LAYOUT}\n${body}`
  }
  if (!String(prompt || '').trim()) return prompt
  if (kind === 'prop' || kind === 'creature') {
    if (
      /白(?:色)?(?:无缝)?背景|白底/u.test(prompt)
      && /居中/u.test(prompt)
      && /完整(?:展示|入镜|入画)|(?:全身|本体)完整/u.test(prompt)
      && /(?:只|仅)(?:出现|展示|呈现)|无(?:额外)?人物/u.test(prompt)
    ) {
      return prompt
    }
    const subject = kind === 'prop' ? '道具' : '生物'
    const display = kind === 'prop' ? '清晰呈现材质与外形' : '保持自然体态与比例'
    return `${subject}单体参考图。纯白无缝背景，居中以单一视角完整展示${name ? `「${name}」` : '本体'}，${display}。`
      + '画面只出现该资产及其固有部件，不分屏、不拼贴，无额外人物、手部、其他生物、陪衬道具、剧情布景、可辨文字、标志和水印。以下描述只用于本体外观与画风。\n'
      + prompt
  }
  if (kind === 'scene') {
    if (SCENE_LAYOUT_START_RE.test(prompt)) return prompt
    const indoor = isIndoorScenePrompt(prompt, name)
    return [
      prompt,
      '',
      SCENE_LAYOUT_HEADING,
      '一张 16:9 横向场景设定图，分为「左一右二」三宫格（仅用细线分隔），三幅都是同一三维空间的固定机位空镜。以场景档案定义的入口、空间主轴和固定地标为准；开放空间以主要通道的进入方向作为入口基准。',
      indoor
        ? '左侧通高格（约占画幅左半 50% 宽、通高，接近 1:1 画幅）：室内高位斜俯拍。机位严格位于完整封闭的室内入口侧上方、低于天花板与横梁下沿的室内空间内部，以广角向下约 35°–45° 斜俯拍，完整呈现深处主墙、中央动线与左右两侧立面；画面上方若带到顶面仅呈现正常的完整室内天花板与吊灯，严禁剖顶、掀屋顶、建筑模型剖切视角或微缩沙盘感，严禁露出墙体顶断面、屋顶外沿或裸露房梁结构；唯一入口大门位于机位正下方背后不入画，左右两侧墙严禁开设额外门洞或通道口。'
        : '左侧通高格（约占画幅左半 50% 宽、通高，接近 1:1 画幅）：高空斜俯拍。从入口一侧或东南高空约 45° 斜俯瞰，完整呈现整体地形边界、核心结构、中轴动线与出入口方位，各区空间关系保持一致。',
      indoor
        ? '右上格（约占右半宽上半高，标准 16:9 横屏）：入口向内平视正视。从唯一入口内侧沿主轴向内平视，前景交代中轴动线，中景交代核心空间，远景正对深处主墙与主景，左右交代两侧立面。'
        : '右上格（约占右半宽上半高，标准 16:9 横屏）：入口向内平视正视。从入口或主通道沿主轴向内平视，前景交代通道和动线，中景交代核心空间，远景交代边界或地标。',
      indoor
        ? '右下格（约占右半宽下半高，标准 16:9 横屏）：朝入口 180° 平拍反打。从场景深处主景前方向唯一入口沿主轴 180° 反拍，正前清晰交代入口大门全貌与中轴地面，原左手墙陈设在画面右侧、原右手墙陈设在画面左侧，位于机位身后的深处主景本格不出现，建筑、地标和通道的实际位置一致。'
        : '右下格（约占右半宽下半高，标准 16:9 横屏）：朝入口 180° 平拍反打。从场景深处沿主轴朝入口反拍，原左手边景物在画面右侧、原右手边景物在画面左侧，位于机位身后的深处主景本格不出现，建筑、地标和通道的实际位置一致。',
      '三格沿用同一地点、同一时刻，唯一出入口方位、结构、尺度、陈设位置、材质、光源方向和天气严格一致，只变化机位。画面为纯净无字空镜，严禁在任何格内或左上角添加机位标签、场景名、文字说明、标题条、边框标注或可辨文字；全场无人物、人体、剪影、镜面人影、人像照片、人形雕像、动物、标志和水印。',
    ].join('\n')
  }
  if (kind !== 'character' || prompt.startsWith(CHARACTER_THREE_VIEW_LAYOUT)) return prompt
  const description = stripCharacterLayout(prompt)
  return `${CHARACTER_THREE_VIEW_LAYOUT}\n${description}`
}

// ----------------------------------------------------------------------------
// 按资产类别智能过滤全局画风词（剔除 4200K/5500K/白平衡/浅景深，防止空镜/道具混入人皮毛孔词）
// ----------------------------------------------------------------------------

const META_WRAPPER_RE = /具体内容（需根据[^）]*）（需根据[^）]*）[^：:\r\n]*[：:]?/gu
const LINE_LABEL_PREFIX_RE = /^(?:全局核心要求复核确认画面(?:风格|为)|相机\s*\/\s*镜头参数|光影质感|画质规格|色调倾向|影调)\s*[：:]?\s*/u

const UNIVERSAL_STATIC_DROP_RE = new RegExp([
  '^\\d+\\s*帧', '全程无背景音乐', '(?:禁止(?:生成|出现)|不许出现|避免)(?:背景音乐|环境氛围音|字幕|文字)',
  '无字幕', '不要出现重复的人物', '只有(?:必要物理)?音效', '仅保留对白', '(?:^|和)角色台词$', '^具体内容$', '^图片画风影调参考$',
  '\\b[1-9]\\d{3,4}\\s*[kK]\\b', '白平衡', '色温', 'white\\s*balance', 'color\\s*temperature',
  'f\\/\\d+(?:\\.\\d+)?\\s*大光圈', '超浅景深', '浅景深', '焦外柔焦', '眼部对焦', '\\d+mm(?:\\/\\d+mm)?\\s*中长焦定焦',
  '漫反射散射光', '均匀散射光', '曝光(?:均匀|充足|偏高|偏低)', '(?:高|低)曝光', '明亮通透', '清爽明亮', '清爽通透', '^明亮$',
  '明亮高质感', '整体画面清爽', '禁止生成黑夜感', '暗部保留充足细节', '(?:白天|室内|夜晚)场景(?:保持|使用)',
  '自然日光', '街道阳光', '光线穿过室内窗边', '现代浪漫感', '正午', '暖阳', '城市夜景灯光', '咖啡厅玻璃', '霓虹反射',
  'natural\\s+daylight', 'nostalgic\\s+warm\\s+glow', 'light\\s+airy\\s+atmosphere', 'dramatic\\s+anime\\s+key\\s+lighting',
  '低调戏剧光', '伦勃朗光', '硬调肖像', 'Chiaroscuro', '高反差硬光', '侧前方主光', '弱轮廓光', '低调布光', '深邃阴影',
  '硬光质感', '暗部压黑', '柔和高反差但不压黑', '画面带有柔和泛光', '清晰自然方向光照射', '体积光轻微可见',
  '(?:暖|冷)色调', '电影\\s*LUT\\s*调色', '蓝灰低饱和调色', '^暗色系$', '冷暖对比', '恋爱氛围',
].join('|'), 'iu')

const HUMAN_PORTRAIT_DROP_RE = new RegExp([
  '人物皮肤', '角色皮肤', '皮肤(?:覆|纹理|触发|内部|细节)', '哑光定妆', '散粉感', '真实肌理', '细微毛孔', '毛孔细节',
  '肤质细腻', '肤色', '血肉感', '自然血色', '发丝', '自然黑发', '微表情', '面部(?:光影|干爽)', '无泪痕',
  '人物面部', '写实人像', '单反定妆照', '人物质感', '布料动力学', 'character\\s+design', 'large-eyed',
].join('|'), 'iu')

const ISOLATED_OBJECT_ENV_DROP_RE = new RegExp([
  '^16:9\\s*画幅$', '暗部(?:层次|黑位)扎实', '高光轻柔收束', '实拍纪实(?:电影)?氛围', '远景空气透视', '空间纵深强',
  '空气中有干净细腻的氛围感', 'painted\\s+backgrounds', 'hand-painted.*backgrounds', 'storybook\\s+atmosphere', 'background\\s+art\\s+quality',
].join('|'), 'iu')

const NIGHT_OR_DARK_NAME_RE = /(?:^|[_｜|\-\s·])(?:夜|夜间|深夜|子夜|雪夜|雨夜|凌晨)(?:$|[_｜|\-\s·])|(?:夜景|黑夜|地牢|死牢|天牢|密室|地宫)/u
const NIGHT_OR_DARK_DESC_RE = /(?:深夜|子夜|黑夜|纯黑如墨|极低照度|深靛蓝|暗夜)/u

export function isNightOrDarkSceneAsset(opts) {
  const header = `${opts.name ?? ''} ${opts.assetIdentity ?? ''}`
  if (NIGHT_OR_DARK_NAME_RE.test(header)) return true
  return Boolean(opts.description && NIGHT_OR_DARK_DESC_RE.test(opts.description))
}

function rewriteMixedClauseForNonCharacter(clause, kind) {
  let out = clause
    .replace(/未修图(?:影视剧|古装剧组)?单反定妆照(?:与)?/gu, '')
    .replace(
      /保留人物与服(?:饰|化道)固有色/gu,
      kind === 'scene' ? '保留建筑与环境器物固有色' : kind === 'prop' ? '保留器物固有色' : '保留生物固有色',
    )
    .replace(
      /超精致\s*3D\s*建模人物/gu,
      kind === 'scene' ? '超精致 3D 场景建模' : kind === 'prop' ? '超精致 3D 器物建模' : '超精致 3D 生物建模',
    )
  if (kind === 'scene') {
    out = out
      .replace(/棉麻布料垂坠与(?=.+器物)/gu, '')
      .replace(/金属兵刃带(?=.+旧化质感)/gu, '金属与器物带')
  } else if (kind === 'prop') {
    out = out.replace(/棉麻布料垂坠与(?=.+器物)/gu, '')
  }
  return out.trim()
}

export function adaptStylePrefixForAsset(stylePrefix, opts) {
  const raw = String(stylePrefix ?? '').trim()
  if (!raw) return ''
  const usesAsciiPunct = !/[，。；]/u.test(raw) && /,\s/u.test(raw)
  const cleanedBlock = raw.replace(META_WRAPPER_RE, '\n')
  const rawClauses = cleanedBlock
    .split(/[\r\n]+/u)
    .map(line => line.trim().replace(LINE_LABEL_PREFIX_RE, ''))
    .flatMap(line => line.split(/[，；。]+|,\s+|;\s+|\.\s+/u))

  const kept = []
  const seen = new Set()

  for (const piece of rawClauses) {
    let clause = piece.trim().replace(/^[、，,;；.。：:\s]+|[、，,;；.。\s]+$/gu, '')
    if (!clause) continue
    if (opts.kind !== 'character') {
      clause = rewriteMixedClauseForNonCharacter(clause, opts.kind)
      if (!clause) continue
    }
    if (clause.includes('、') && !/(?:织物|皮毛|器物|材质|纹理)/u.test(clause)) {
      const subKept = clause
        .split('、')
        .map(s => s.trim())
        .filter(s => s && !UNIVERSAL_STATIC_DROP_RE.test(s) && (opts.kind === 'character' || !HUMAN_PORTRAIT_DROP_RE.test(s)))
      clause = subKept.join('、')
      if (!clause) continue
    }
    if (UNIVERSAL_STATIC_DROP_RE.test(clause)) continue
    if (opts.kind !== 'character' && HUMAN_PORTRAIT_DROP_RE.test(clause)) continue
    if ((opts.kind === 'prop' || opts.kind === 'creature') && ISOLATED_OBJECT_ENV_DROP_RE.test(clause)) continue

    const dedupeKey = clause.toLowerCase()
    if (seen.has(dedupeKey)) continue
    seen.add(dedupeKey)
    kept.push(clause)
  }

  if (!kept.length) return ''
  return usesAsciiPunct ? kept.join(', ') : `${kept.join('，')}。`
}

export function sanitizeExtractedAssetPrompt(kind, prompt, name, assetIdentity) {
  let out = String(prompt || '').trim()
  if (!out) return out
  if (kind === 'scene') {
    out = out.replace(/^(\[0[.．]\s*画风与光影\]\s*[:：]?\s*)([^\r\n]+)/mu, (_all, tag, body) => {
      const hasEmptyShotTail = /纯空镜/u.test(body)
      const adapted = adaptStylePrefixForAsset(body.replace(/[，,、\s]*纯空镜[。.]?/gu, ''), {
        kind: 'scene', name, assetIdentity, description: out,
      }).replace(/[。.]$/u, '')
      const core = adapted || '沿用项目画风媒介质感'
      return `${tag}${hasEmptyShotTail ? `${core}，纯空镜。` : `${core}。`}`
    })
    if (isNightOrDarkSceneAsset({ name, assetIdentity, description: out })) {
      out = out
        .replace(/[1-9]\d{3,4}\s*[kK]\s*正午[^，,；;。\r\n]*[，,；;]?/gu, '')
        .replace(/正午(?:清澈)?(?:浅暖白)?日光[，,；;]?/gu, '')
        .replace(/白天场景保持明亮自然日光[，,]?\s*禁止生成黑夜感[，,；;。]?/gu, '')
    }
  }
  return out
}

export function mergeAdaptedStyleIntoAssetPrompt(stylePrefix, opts) {
  const sanitizedDesc = sanitizeExtractedAssetPrompt(opts.kind, opts.description, opts.name, opts.assetIdentity)
  const adapted = adaptStylePrefixForAsset(stylePrefix, opts)
  if (!adapted) return sanitizedDesc
  const adaptedCore = adapted.replace(/[。.]$/u, '').trim()
  const firstClause = adaptedCore.split(/[，,]/u)[0]?.trim() || ''
  if (sanitizedDesc.includes(adaptedCore) || (firstClause.length >= 6 && sanitizedDesc.includes(firstClause))) {
    return sanitizedDesc
  }
  if (opts.kind === 'scene') {
    if (/^\[0[.．]\s*画风/mu.test(sanitizedDesc)) return sanitizedDesc
    if (/^\[1[.．]\s*空间档案\]/mu.test(sanitizedDesc)) {
      return `[0.画风与光影] ${adaptedCore}，纯空镜。\n${sanitizedDesc}`
    }
  }
  return `${adapted}\n${sanitizedDesc}`
}
