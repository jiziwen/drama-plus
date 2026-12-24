// Existing asset prompts may already start with the previous generated layout.
const previousCharacterLayout = [
  '角色设定参考图（正脸特写＋三视图）。左侧是正脸特写，完整展示头部和肩部。右侧按正面、90 度侧面、背面排列三张等高全身图，头顶和脚底对齐。',
  '四个视图是同一角色的同一套造型，面容、发型、体型、服装和配饰一致。面部表情中性，全身采用自然 A 字站姿。纯白背景，柔和均匀的光线。画面无文字、水印或其他人物。',
  '构图以以上布局为准，以下描述用于角色设定和画风。',
  '',
].join('\n')

const characterLayoutTitle = '角色设定参考图（正脸特写＋服装三视图＋细节特写）。'
const characterLayoutClosing = '构图采用上述布局，以下描述用于角色设定和画风。'
const characterLayout = [
  characterLayoutTitle + '16:9 横向构图，纯白无缝背景，柔和均匀的棚拍光。',
  '左侧约占 32%，为正面头部与肩胸肖像特写。完整展示头顶、面容、发型、已有发饰和服装真实领口层次，角色表情中性。',
  '中部约占 54%，从左到右并排展示严格正面、严格 90 度侧面、严格 180 度背面三个完整全身视图。三个视图均从头顶到鞋底完整入镜，完整保留头部、面容、发型、服装与鞋靴。',
  '三个全身视图严格遵循经典 0.618 黄金人体解剖比例（约 7.5–8 头身影视演员挺拔身姿）：肩宽自然适中（约两头至两头半宽，头肩比例协调）；腰线/腰带位于全身黄金分割点（头顶至腰线占总身高约 38%，腰线至鞋底占总身高约 62%）；胯部/裆线位于全身总高度正中 50%（上半身与下肢等长）；自然垂臂时手腕齐平胯部、指尖落在大腿中上段（明显高于膝盖），大腿与小腿修长匀称有力。',
  '三个全身视图上下预留充足纯白留白（人物总高约占画布高度的 75%–80%，头顶与鞋底均不贴画布边缘），三幅全身严格等比例同身高，发髻顶端、肩线与鞋底基线齐平于同一水平线；自然放松站姿，双臂自然垂落，双手放松空置，不持道具。同一角色的五官、体型、服装和配饰（古装交领统一传统右衽，穿着者左襟压右襟，从观众视角呈小写 y 字形向右腋掩合）在不同视角完全一致。',
  '最右侧约占 14%，从上到下排列三个矩形细节特写，格间以窄白色留白分隔。依次优先展示发型或发饰、肩部或领口的结构与工艺、腰部结构或配饰。按角色已有设定选取辨识细节。',
  '保持各栏服装的颜色、材质、纹样和配饰一致。肤色干净自然，不参考明星或真实网红面容。画面无文字、标签、水印、官方徽章标志或其他人物。' + characterLayoutClosing,
].join('\n')

const sceneLayoutHeading = '[5.三宫格多机位排版]'
const sceneDetailHeadings = /\[(?:0[.．]\s*画风与光影|1[.．]\s*空间档案|2[.．]\s*(?:建筑骨架|空间坐标系[^\]\n]*)|3[.．]\s*(?:五方十字坐标陈设|陈设锚点[^\]\n]*)|4[.．]\s*光影与色彩)\][ \t]*[:：]?/gu
const sceneLayoutStart = /\[5[.．]\s*(?:四宫格|三宫格|三视角|三视图)?多机位排版\]/u
const explicitOutdoorTypePattern = /类型\s*[:：]\s*(?:室外|户外|露天|自然环境|半开放|庭院|广场|街道|山林)/u
const explicitIndoorTypePattern = /类型\s*[:：]\s*[^；。\n]*?(?:室内|殿内|房内|舱内|密室|地宫|牢房|死牢)/u
const outdoorSceneCuePattern = /(?:室外|户外|露天|大殿外|殿外|宫外|府外|城外|广场|校场|外长廊|长廊|庭院|院落|花园|御道|街道|街巷|山林|山谷|荒野|渡口|码头|竹林|城门外)/u
const indoorSceneCuePattern = /(?:室内|殿内|大殿内|宫内|寝宫|寝殿|房内|客房|书房|书斋|大堂|正堂|偏殿|正殿|厅内|天牢|牢房|石室|密室|地牢|帐内|营帐|客栈|酒楼|茶楼|车厢|船舱|洞府)/u

export function isIndoorScenePrompt(prompt: string, name?: string): boolean {
  const combined = `${name ?? ''}\n${prompt}`
  if (explicitOutdoorTypePattern.test(prompt)) return false
  if (explicitIndoorTypePattern.test(prompt)) {
    // 部分剧本场头标“室内”但实际写的是露天庭院/长廊，优先按空间结构判断
    if (/(?:经庭院|越庭院|俯全院|露天庭院|庭院平拍)/u.test(prompt)) return false
    return true
  }
  if (outdoorSceneCuePattern.test(name ?? '')) return false
  if (indoorSceneCuePattern.test(combined) && !outdoorSceneCuePattern.test(prompt)) return true
  return /(?:四壁|围墙内|高顶|殿门|房门|宫殿内|殿内)/u.test(prompt) && !outdoorSceneCuePattern.test(name ?? '')
}
const midjourneyParameterStart = /(?:^|\s)(?=--[a-z][a-z-]*(?:\s|$))/iu
const previousMidjourneySceneLayout = '同一空景的 2×2 场景设定图，等格、相同布局与光照，以入口或主通道为轴。'
  + '四格短标题：左上入口向内正视 "FRONT"，右上从左侧 90° 平视 "SIDE"，左下朝入口 180° 反打 "REVERSE"，右下 45° 全局俯视 "OVERVIEW"。'
const midjourneySceneLayoutOutdoor = '同一空景的 16:9 左一右二三宫格场景设定图，细线分隔、相同布局与光照，以入口或主通道为轴，画内无任何角标或文字说明。'
  + '左侧通高格约占 50% 宽，为入口一侧高空约 45° 斜俯瞰；右上格为入口向内平视正视；右下格为从深处朝入口 180° 平拍反打。'
const midjourneySceneLayoutIndoor = '同一空景的 16:9 左一右二三宫格场景设定图，细线分隔、相同布局与光照，以唯一入口为主轴，画内无任何角标或文字说明。'
  + '左侧通高格约占 50% 宽，为室内入口侧顶棚与横梁下方高位约 35°–45° 广角斜俯拍（完整封闭室内空间，严禁掀屋顶、剖顶或露出房梁与墙顶断面）；右上格为入口向内平视正视；右下格为从深处朝入口 180° 平拍反打。'
const knownMidjourneySceneLayouts = [
  midjourneySceneLayoutIndoor,
  midjourneySceneLayoutOutdoor,
  previousMidjourneySceneLayout,
] as const

export function scriptVideoMidjourneySceneDescription(prompt: string): string {
  prompt = prompt.trimStart()
  for (const layout of knownMidjourneySceneLayouts) {
    if (prompt.startsWith(layout)) {
      prompt = prompt.slice(layout.length).trimStart()
      break
    }
  }
  const parameterStart = prompt.search(midjourneyParameterStart)
  const description = parameterStart === -1 ? prompt : prompt.slice(0, parameterStart)
  return description.split(sceneLayoutStart, 1)[0].trim()
}

function compactMidjourneySceneDescription(description: string): string {
  const phrases = description.replace(sceneDetailHeadings, '\n')
    .split(/[，。；;\r\n]+|,(?!\d)/u)
    .map(part => part.trim()
      .replace(/^[①-⑳]\s*/u, '')
      .replace(/^(?:场景名|类型|时代|制式)\s*[:：]\s*/u, '')
      .replace(/^(?:全局采用|整体采用|画面呈现出?|场景为)\s*/u, '')
      .replace(/^([东西南北]侧|中央|正中)(?:为|是)/u, '$1'))
    .filter(part => part && !/^(?:纯)?原创虚构环境(?:与建筑美术设计)?$/u.test(part))
  return [...new Set(phrases)].join('，')
}

export function scriptVideoMidjourneyScenePrompt(prompt: string, rewrittenDescription?: string): string {
  const parameterStart = prompt.search(midjourneyParameterStart)
  const parameters = parameterStart === -1 ? '' : prompt.slice(parameterStart).trim().replace(/\s+/gu, ' ')
  const rawDescription = scriptVideoMidjourneySceneDescription(prompt)
  const details = rewrittenDescription?.trim() || compactMidjourneySceneDescription(rawDescription)
  const layout = isIndoorScenePrompt(rawDescription) ? midjourneySceneLayoutIndoor : midjourneySceneLayoutOutdoor
  const exclusions = /(?:^|\s)--no(?:\s|$)/iu.test(parameters) ? '' : '--no text, labels, captions, people, watermarks'
  return [layout, details, parameters, exclusions].filter(Boolean).join(' ')
}

const crowdLayout = '群众群像参考图，16:9 横向构图，纯白无缝背景，柔和均匀光线。按描述人数正面全身自然错落站立，头顶至鞋底完整入镜，真实自然 6.5–7 头身比例，互不遮挡。每个人的长相、身形和服饰有辨识度，双手空置自然垂落。单幅画面，不分栏，不做局部特写。'

/** 只移除系统生成的固定布局，保留用户或模板写的内容。 */
export function stripCharacterLayout(prompt: string) {
  for (const prefix of [characterLayout + '\n', previousCharacterLayout]) {
    if (prompt.startsWith(prefix)) return prompt.slice(prefix.length)
  }
  if (prompt.startsWith(characterLayoutTitle)) {
    const layoutEnd = prompt.indexOf(characterLayoutClosing)
    if (layoutEnd !== -1) return prompt.slice(layoutEnd + characterLayoutClosing.length).trimStart()
  }
  return prompt
}

export function upgradeLegacyCharacterLayout(kind: string, prompt: string, isCrowd = false): string {
  if (kind !== 'character' || isCrowd) return prompt
  if (!prompt.startsWith(characterLayoutTitle) && !prompt.startsWith(previousCharacterLayout)) return prompt
  return scriptVideoAssetImagePrompt(kind, prompt, undefined, false)
}

const antiReferenceFaceClause = /(?:[，,、；;]\s*)?不参考(?:任何)?(?:明星|真实|网红|真人)(?:[或、/／及与]?(?:明星|真实|网红|真人))*(?:的)?(?:面容|长相|容貌|脸部|脸)(?=[。，,；;！？!\s]|$)/gu
const explicitReferenceTag = /@(?:图片|图像)[\t ]*\d+|\{\{(?:res|node):/u

/** 垫图生图时清理“不参考明星或真实网红面容”等反向排斥词，避免模型误判为排斥参考图人物五官。 */
export function stripAntiReferenceFaceClause(prompt: string): string {
  return prompt
    .replace(antiReferenceFaceClause, '')
    .replace(/[，,、]\s*(?=[。；;！？!])/gu, '')
    .replace(/([。；;])\s*\1+/gu, '$1')
    .replace(/^\s*[，,、；;。]+/gmu, '')
    .trim()
}

/**
 * 为资产垫图（含关联底图 baseAssetId、垫图生成子资产、主图垫图）组装高优先级一致性锁定提示词：
 * - 自动清理反向排斥参考脸的句段；
 * - 若用户未显式写 @图片1，自动按资产类型前置 @图片1（及多图 @图片2…）强锁脸/锁空间/锁主体指令，
 *   让即梦/LibTV 走正文占位符强绑定（prompt_placeholder），同时压过长文描述中的泛化外貌词。
 */
export function prepareScriptVideoReferenceImagePrompt(
  kind: string,
  prompt: string,
  referenceCount: number,
  isCrowd = false,
): string {
  const trimmed = prompt.trim()
  if (!trimmed || referenceCount <= 0) return prompt
  const cleaned = stripAntiReferenceFaceClause(trimmed)
  if (!cleaned) return trimmed
  if (explicitReferenceTag.test(cleaned)) return cleaned
  const tags = Array.from({ length: referenceCount }, (_, i) => `@图片${i + 1}`).join('、')
  let directive: string
  if (referenceCount === 1) {
    if (kind === 'character' && !isCrowd) {
      directive = '【严格参考 @图片1 锁脸与主体】完全保留 @图片1 中同一人物的五官、脸型、神态、肤色、年龄感、体型比例与整体画风，严禁换脸或重绘成其他人；若后文外貌文字与 @图片1 冲突，一律以 @图片1 为准，仅按以下要求调整服饰、状态、配饰或构图：'
    } else if (kind === 'character') {
      directive = '【严格参考 @图片1】保持 @图片1 中群像人物长相、服装基调与画风一致，仅按以下要求调整状态与细节：'
    } else if (kind === 'scene') {
      directive = '【严格参考 @图片1 锁定空间结构】完全保留 @图片1 的三宫格机位构图、建筑骨架、门窗出入口方位、固定陈设布局、透视尺度与画风，严禁改建户型或移动固定陈设；仅按以下要求调整时段、光线、天气或局部状态：'
    } else {
      directive = '【严格参考 @图片1 锁定主体】完全保留 @图片1 的主体外形轮廓、结构比例、核心材质与画风，仅按以下要求调整状态或局部细节：'
    }
  } else if (kind === 'character' && !isCrowd) {
    directive = `【严格参考 ${tags}】以 @图片1 为核心人物基准，完全锁定 @图片1 的五官、脸型、神态、年龄感与体型比例（严禁换脸），综合其余参考图元素，按以下要求生成：`
  } else if (kind === 'scene') {
    directive = `【严格参考 ${tags}】以 @图片1 为核心空间基准，锁定其主体建筑结构、方位与画风，综合其余参考图元素，按以下要求生成：`
  } else {
    directive = `【严格参考 ${tags}】以 @图片1 为核心主体基准，保留其外形结构与画风，综合其余参考图元素，按以下要求生成：`
  }
  return `${directive}\n${cleaned}`
}

export function scriptVideoAssetImagePrompt(kind: string, prompt: string, name?: string, isCrowd = false): string {
  if (kind === 'character' && isCrowd) {
    const body = stripCharacterLayout(prompt)
    return !body || body.startsWith(crowdLayout) ? body : crowdLayout + '\n' + body
  }
  if (!prompt.trim()) return prompt
  if (kind === 'prop' || kind === 'creature') {
    if (/白(?:色)?(?:无缝)?背景|白底/u.test(prompt) && /居中/u.test(prompt) && /完整(?:展示|入镜|入画)|(?:全身|本体)完整/u.test(prompt)
      && /(?:只|仅)(?:出现|展示|呈现)|无(?:额外)?人物/u.test(prompt)) return prompt
    const subject = kind === 'prop' ? '道具' : '生物'
    const display = kind === 'prop' ? '清晰呈现材质与外形' : '保持自然体态与比例'
    return `${subject}单体参考图。纯白无缝背景，居中以单一视角完整展示${name ? `「${name}」` : '本体'}，${display}。`
      + '画面只出现该资产及其固有部件，不分屏、不拼贴，无额外人物、手部、其他生物、陪衬道具、剧情布景、可辨文字、标志和水印。以下描述只用于本体外观与画风。\n'
      + prompt
  }
  if (kind === 'scene') {
    if (sceneLayoutStart.test(prompt)) return prompt
    const indoor = isIndoorScenePrompt(prompt, name)
    return [
      prompt,
      '',
      sceneLayoutHeading,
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
  if (kind !== 'character' || prompt.startsWith(characterLayout)) return prompt
  const description = stripCharacterLayout(prompt)
  return characterLayout + '\n' + description
}
