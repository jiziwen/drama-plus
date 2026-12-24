import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isIndoorScenePrompt,
  prepareScriptVideoReferenceImagePrompt,
  scriptVideoAssetImagePrompt,
  stripAntiReferenceFaceClause,
  stripCharacterLayout,
  scriptVideoMidjourneySceneDescription,
  scriptVideoMidjourneyScenePrompt,
} from '../src/services/script-video-asset-image-prompt.js'

test('MJ 将场景档案压成左一右二三机位无字描述，保留空间细节并去掉通用排版说明', () => {
  const dossier = [
    '[0.画风与光影]：全局采用3D国漫仙侠，精细PBR哑光青石。',
    '[1.空间档案]：场景名：听雪楼-入门仪式台；类型：雪山露天高台；纯原创虚构环境与建筑美术设计。',
    '[2.建筑骨架]：北侧冰壁下为宽12米的青石高台，南侧九级白玉石阶落向积雪小径。',
    '[3.五方十字坐标陈设]：①西侧为青石剑碑；②东侧为霜林。',
    '[4.光影与色彩]：淡金晨光穿过冷蓝寒雾，精细PBR哑光青石。',
  ].join('\n')
  const savedPrompt = scriptVideoAssetImagePrompt('scene', dossier, '听雪楼')
  const prompt = scriptVideoMidjourneyScenePrompt(savedPrompt)

  assert.match(prompt, /同一空景的 16:9 左一右二三宫格场景设定图/u)
  assert.match(prompt, /左侧通高格约占 50% 宽，为入口一侧高空约 45° 斜俯瞰；右上格为入口向内平视正视；右下格为从深处朝入口 180° 平拍反打/u)
  assert.doesNotMatch(prompt, /90°|"FRONT"|"SIDE"|"REVERSE"|"OVERVIEW"/u)
  for (const detail of ['3D国漫仙侠', 'PBR哑光青石', '听雪楼-入门仪式台', '北侧冰壁', '宽12米', '南侧九级白玉石阶', '西侧青石剑碑', '东侧霜林', '淡金晨光穿过冷蓝寒雾']) {
    assert.ok(prompt.includes(detail), detail)
  }
  assert.doesNotMatch(prompt, /\[\d|【|场景名：|类型：|①|②|左上角仅标注|全局采用|原创虚构/u)
  assert.equal(prompt.match(/精细PBR哑光青石/gu)?.length, 1)
  assert.match(prompt, /--no text, labels, captions, people, watermarks$/u)
  assert.ok(prompt.length < savedPrompt.length)
})

test('MJ 在紧凑正文中使用语义改写，独立保留机位和原生参数', () => {
  const source = '[2.建筑骨架]：入口向南，青石高台在北侧冰壁下。'
  const savedPrompt = `${source}\n[5.四宫格多机位排版]旧版布局 --raw --stylize 30`
  assert.equal(scriptVideoMidjourneySceneDescription(savedPrompt), source)
  const preview = scriptVideoMidjourneyScenePrompt(savedPrompt, '南向入口、北侧冰壁下的青石高台')
  assert.match(preview, /左侧通高格.*右上格为入口向内平视正视.*右下格为从深处朝入口 180° 平拍反打.*南向入口、北侧冰壁下的青石高台 --raw --stylize 30 --no text, labels, captions, people, watermarks$/u)
  assert.doesNotMatch(preview, /入口向南|旧版布局|建筑骨架/u)
})

test('MJ 保留旧场景的手写描述与末尾原生参数', () => {
  const prompt = scriptVideoMidjourneyScenePrompt('西侧石拱跨度 4.5 米。暖灯落在蓝灰地砖上。 --raw --no signage')

  assert.match(prompt, /西侧石拱跨度 4\.5 米，暖灯落在蓝灰地砖上 --raw --no signage$/u)
  assert.equal(prompt.match(/--no/gu)?.length, 1)
  assert.equal(scriptVideoMidjourneyScenePrompt(prompt), prompt)
})

test('已经写好白底单体构图的道具和生物提示词直接保存', () => {
  const cloth = '擦桌布，纯白无缝背景，居中完整展示一块素色方布。画面只出现擦桌布。'
  const wolf = '灰狼，纯白无缝背景，居中单视图，全身完整入镜。仅展示灰狼本体。'
  assert.equal(scriptVideoAssetImagePrompt('prop', cloth, '擦桌布'), cloth)
  assert.equal(scriptVideoAssetImagePrompt('creature', wolf, '灰狼'), wolf)
})

test('人物三栏版式、场景左一右二三宫格与道具白底模板包含品质与无人物/无文字/无标志禁令', () => {
  const character = scriptVideoAssetImagePrompt('character', '红衣女子，冷峻眉眼，朱红暗纹长袍。')
  assert.equal(stripCharacterLayout(character), '红衣女子，冷峻眉眼，朱红暗纹长袍。')
  const group = scriptVideoAssetImagePrompt('character', character, '测试小队', true)
  assert.equal(scriptVideoAssetImagePrompt('character', group, '测试小队', true), group)
  assert.doesNotMatch(group, /三视图|角色设定参考图|其他人物/)
  assert.match(character, /双手放松空置，不持道具/u)
  assert.match(character, /0\.618 黄金人体解剖比例/u)
  assert.match(character, /三个视图均从头顶到鞋底完整入镜/u)
  assert.doesNotMatch(character, /省略头部/u)
  assert.match(character, /肤色干净自然，不参考明星或真实网红面容/u)
  assert.match(character, /官方徽章标志/u)

  const legacyNoHead = '角色设定参考图（正脸特写＋服装三视图＋细节特写）。正面和侧面省略头部。构图采用上述布局，以下描述用于角色设定和画风。\n旧角色描述。'
  assert.equal(stripCharacterLayout(legacyNoHead), '旧角色描述。')
  const upgraded = scriptVideoAssetImagePrompt('character', legacyNoHead)
  assert.match(upgraded, /0\.618 黄金人体解剖比例/u)
  assert.ok(upgraded.endsWith('\n旧角色描述。'))

  const scene = scriptVideoAssetImagePrompt('scene', '[0.画风与光影] 写实古风。\n[1.空间档案] 山林洞府。', '山林洞府-夜')
  assert.match(scene, /\[5\.三宫格多机位排版\]/u)
  assert.match(scene, /左一右二/u)
  assert.doesNotMatch(scene, /90°侧视|左上角仅标注|【山林洞府-夜-正视（朝内）】/u)
  assert.match(scene, /严禁在任何格内或左上角添加机位标签、场景名、文字说明、标题条、边框标注或可辨文字/u)
  assert.match(scene, /全场无人物、人体、剪影、镜面人影、人像照片、人形雕像、动物、标志和水印/u)

  const legacyFourGrid = '[1.空间档案] 存量旧场景。\n\n[5.四宫格多机位排版]\n存量旧版内容'
  assert.equal(scriptVideoAssetImagePrompt('scene', legacyFourGrid, '旧场景'), legacyFourGrid)

  const prop = scriptVideoAssetImagePrompt('prop', '青铜古令牌，表面刻有磨损云纹。', '令牌')
  assert.match(prop, /不分屏、不拼贴/u)
  assert.match(prop, /无额外人物、手部、其他生物、陪衬道具、剧情布景、可辨文字、标志和水印/u)
})

test('室内场景三宫格约束顶棚梁下高位俯拍不露房梁且侧墙不开门，室外场景保持开放高空视角', () => {
  const indoorPrompt = [
    '[1.空间档案]：场景名：皇帝寝宫_殿内_白天；类型：室内；',
    '[2.建筑骨架]：南门与北侧龙榻正对。',
  ].join('\n')
  assert.equal(isIndoorScenePrompt(indoorPrompt, '皇帝寝宫_殿内_白天'), true)
  const indoor = scriptVideoAssetImagePrompt('scene', indoorPrompt, '皇帝寝宫_殿内_白天')
  assert.match(indoor, /低于天花板与横梁下沿的室内空间内部/u)
  assert.match(indoor, /严禁剖顶、掀屋顶、建筑模型剖切视角或微缩沙盘感，严禁露出墙体顶断面、屋顶外沿或裸露房梁结构/u)
  assert.match(indoor, /唯一入口大门位于机位正下方背后不入画，左右两侧墙严禁开设额外门洞或通道口/u)
  assert.doesNotMatch(indoor, /90°侧视|左上角仅标注/u)

  const indoorMj = scriptVideoMidjourneyScenePrompt(indoor)
  assert.match(indoorMj, /严禁掀屋顶、剖顶或露出房梁与墙顶断面/u)
  assert.equal(scriptVideoMidjourneyScenePrompt(indoorMj), indoorMj)

  const outdoorPrompt = [
    '[1.空间档案]：场景名：皇宫校场_室外_白天；类型：室外；',
    '[2.建筑骨架]：开阔校场，南仪门对北检阅台。',
  ].join('\n')
  assert.equal(isIndoorScenePrompt(outdoorPrompt, '皇宫校场_室外_白天'), false)
  const outdoor = scriptVideoAssetImagePrompt('scene', outdoorPrompt, '皇宫校场_室外_白天')
  assert.match(outdoor, /从入口一侧或东南高空约 45° 斜俯瞰/u)
  assert.doesNotMatch(outdoor, /左右两侧墙严禁开设额外门洞|裸露房梁结构/u)
})

test('垫图生图提示词自动清理防参考面容反向词，并注入分类型 @图片1 强锁指令', () => {
  const fullCharPrompt = scriptVideoAssetImagePrompt('character', '鹅蛋脸少女，浅灰现代薄睡衣，长发披肩。')
  assert.match(fullCharPrompt, /不参考明星或真实网红面容/u)

  const cleaned = stripAntiReferenceFaceClause(fullCharPrompt)
  assert.doesNotMatch(cleaned, /不参考明星或真实网红面容/u)
  assert.match(cleaned, /肤色干净自然。画面无文字/u)

  // 单图角色垫图：自动前置 @图片1 锁脸指令并清除防参考词
  const refChar = prepareScriptVideoReferenceImagePrompt('character', fullCharPrompt, 1)
  assert.match(refChar, /^【严格参考 @图片1 锁脸与主体】/u)
  assert.doesNotMatch(refChar, /不参考明星或真实网红面容/u)
  assert.ok(refChar.includes('鹅蛋脸少女，浅灰现代薄睡衣'))

  // 单图场景垫图：自动前置 @图片1 锁定空间结构指令
  const refScene = prepareScriptVideoReferenceImagePrompt('scene', '安渔卧室雪夜氛围', 1)
  assert.match(refScene, /^【严格参考 @图片1 锁定空间结构】/u)
  assert.ok(refScene.endsWith('\n安渔卧室雪夜氛围'))

  // 多图角色垫图：前置 @图片1、@图片2
  const refMulti = prepareScriptVideoReferenceImagePrompt('character', '换穿暗玄护甲', 2)
  assert.match(refMulti, /^【严格参考 @图片1、@图片2】/u)
  assert.ok(refMulti.endsWith('\n换穿暗玄护甲'))

  // 用户已显式手写 @图片1：保留原句不重复包裹，仍剥离防参考词
  const explicit = prepareScriptVideoReferenceImagePrompt('character', '保留 @图片1 脸型，不参考明星或真实网红面容，换上红衣。', 1)
  assert.doesNotMatch(explicit, /^【严格参考/u)
  assert.doesNotMatch(explicit, /不参考明星或真实网红面容/u)
  assert.equal(explicit, '保留 @图片1 脸型，换上红衣。')

  // 空提示词（如 mj_blend）原样返回
  assert.equal(prepareScriptVideoReferenceImagePrompt('character', '', 2), '')
})
