import assert from 'node:assert/strict'
import test from 'node:test'
import {
  isIndoorScenePrompt,
  scriptVideoAssetImagePrompt,
  scriptVideoMidjourneySceneDescription,
  scriptVideoMidjourneyScenePrompt,
} from '../src/services/script-video-asset-image-prompt.js'

test('MJ 将场景档案压成四机位画面描述，保留空间细节并去掉通用排版说明', () => {
  const dossier = [
    '[0.画风与光影]：全局采用3D国漫仙侠，精细PBR哑光青石。',
    '[1.空间档案]：场景名：听雪楼-入门仪式台；类型：雪山露天高台；纯原创虚构环境与建筑美术设计。',
    '[2.建筑骨架]：北侧冰壁下为宽12米的青石高台，南侧九级白玉石阶落向积雪小径。',
    '[3.五方十字坐标陈设]：①西侧为青石剑碑；②东侧为霜林。',
    '[4.光影与色彩]：淡金晨光穿过冷蓝寒雾，精细PBR哑光青石。',
  ].join('\n')
  const savedPrompt = scriptVideoAssetImagePrompt('scene', dossier, '听雪楼')
  const prompt = scriptVideoMidjourneyScenePrompt(savedPrompt)

  assert.match(prompt, /同一空景的 2×2 场景设定图/u)
  assert.match(prompt, /左上入口向内正视 "FRONT"，右上从左侧 90° 平视 "SIDE"，左下朝入口 180° 反打 "REVERSE"，右下 45° 全局俯视 "OVERVIEW"/u)
  for (const detail of ['3D国漫仙侠', 'PBR哑光青石', '听雪楼-入门仪式台', '北侧冰壁', '宽12米', '南侧九级白玉石阶', '西侧青石剑碑', '东侧霜林', '淡金晨光穿过冷蓝寒雾']) {
    assert.ok(prompt.includes(detail), detail)
  }
  assert.doesNotMatch(prompt, /\[\d|【|场景名：|类型：|①|②|左上角仅标注|全局采用|原创虚构/u)
  assert.equal(prompt.match(/精细PBR哑光青石/gu)?.length, 1)
  assert.match(prompt, /--no people, watermarks$/u)
  assert.ok(prompt.length < savedPrompt.length)
})

test('MJ 在紧凑正文中使用语义改写，独立保留机位和原生参数', () => {
  const source = '[2.建筑骨架]：入口向南，青石高台在北侧冰壁下。'
  const savedPrompt = `${source}\n[5.四宫格多机位排版]旧版布局 --raw --stylize 30`
  assert.equal(scriptVideoMidjourneySceneDescription(savedPrompt), source)
  const preview = scriptVideoMidjourneyScenePrompt(savedPrompt, '南向入口、北侧冰壁下的青石高台')
  assert.match(preview, /"FRONT".*"OVERVIEW".*南向入口、北侧冰壁下的青石高台 --raw --stylize 30 --no people, watermarks$/u)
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

test('人物三栏版式、场景四宫格与道具白底模板包含文件 1 的品质与无人物/无标志禁令', () => {
  const character = scriptVideoAssetImagePrompt('character', '红衣女子，冷峻眉眼，朱红暗纹长袍。')
  assert.match(character, /双手放松空置，不持道具/u)
  assert.match(character, /肤色干净自然，不参考明星或真实网红面容/u)
  assert.match(character, /官方徽章标志/u)

  const scene = scriptVideoAssetImagePrompt('scene', '[0.画风与光影] 写实古风。\n[1.空间档案] 山林洞府。', '山林洞府-夜')
  assert.match(scene, /\[5\.四宫格多机位排版\]/u)
  assert.match(scene, /无人物、人体、剪影、镜面人影、人像照片、人形雕像、动物、可辨文字、标志和水印/u)

  const prop = scriptVideoAssetImagePrompt('prop', '青铜古令牌，表面刻有磨损云纹。', '令牌')
  assert.match(prop, /不分屏、不拼贴/u)
  assert.match(prop, /无额外人物、手部、其他生物、陪衬道具、剧情布景、可辨文字、标志和水印/u)
})

test('室内场景四宫格采用方案 A 约束侧墙不开门且 45° 俯视不强塞入口，室外场景保持开放视角', () => {
  const indoorPrompt = [
    '[1.空间档案]：场景名：皇帝寝宫_殿内_白天；类型：室内；',
    '[2.建筑骨架]：南门与北侧龙榻正对。',
  ].join('\n')
  assert.equal(isIndoorScenePrompt(indoorPrompt, '皇帝寝宫_殿内_白天'), true)
  const indoor = scriptVideoAssetImagePrompt('scene', indoorPrompt, '皇帝寝宫_殿内_白天')
  assert.match(indoor, /严禁在侧墙上开设入口门洞/u)
  assert.match(indoor, /唯一入口大门位于机位正下方背后不入画，左右两侧墙严禁开设额外门洞或通道口/u)

  const outdoorPrompt = [
    '[1.空间档案]：场景名：皇宫校场_室外_白天；类型：室外；',
    '[2.建筑骨架]：开阔校场，南仪门对北检阅台。',
  ].join('\n')
  assert.equal(isIndoorScenePrompt(outdoorPrompt, '皇宫校场_室外_白天'), false)
  const outdoor = scriptVideoAssetImagePrompt('scene', outdoorPrompt, '皇宫校场_室外_白天')
  assert.match(outdoor, /从入口一侧或东南高空约 45° 斜俯瞰/u)
  assert.doesNotMatch(outdoor, /左右两侧墙严禁开设额外门洞/u)
})
