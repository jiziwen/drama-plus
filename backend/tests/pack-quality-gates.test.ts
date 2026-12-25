import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import {
  assertPackPassesAllGatesBeforePush,
  validateStage1EpisodesGate,
  validateStage2AssetsGate,
  validateStage3StoryboardsGate,
} from '../../.agents/skills/drama-plus-bridge/scripts/lib/pack-gates.js'

test('Anti-laziness gates block compressed scripts, missing/thin assets, and dropped △ storyboard dialogues', () => {
  // 1) Stage 1: blocks lazy summary phrases & novel over-compression (< 50% of novel slice)
  assert.throws(
    () => validateStage1EpisodesGate([{
      number: 1,
      title: '偷懒概括剧本',
      script: '第1集：偷懒\n**场次**：1-01\n**场景**：客栈_室内_夜\n安渔走进客栈坐下，两人寒暄了几句便各自散去休息了，夜色渐深灯火摇曳无话。',
      segments: [],
    }]),
    /偷懒概括套话/u,
  )

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'novel-fidelity-gate-'))
  try {
    fs.mkdirSync(path.join(tmpDir, 'episodes_src'), { recursive: true })
    const longNovel = [
      '夜深人静，冰冷潮湿的青砖地牢里弥漫着铁锈与泥土的气息。安渔小心翼翼端着昏黄油灯走下木梯，每一步都踩得极轻。',
      '她推开最里间那扇厚重的旧木门，反手将粗木门栓插好，这才转身望向被黑铁锁链锁在木架上的暗卫十七。',
      '“别怕，我不是来用刑的，我这就去外间帮你找止血的伤药。”安渔压低声音轻声说道。',
      '十七垂着头一动不动，凌乱湿透的黑发遮住了眉眼，只有锁链随着他极力克制的呼吸发出一声极轻的金属轻响。',
      '“你撑住一会儿，千万别乱动牵扯到伤口。”安渔又叮嘱了一句，匆匆转身朝走廊外侧的木桌方向寻去。',
      '走廊两侧四间青砖牢房空空荡荡，唯有大水缸里的静水映出一豆摇曳孤灯，她在角落旧木箱里翻出三只装着细白药粉的小瓷瓶。',
      '“太好了，这应该就是书中写的金疮止血药粉！”她松了一口气，攥紧三只小瓷瓶快步折返最里间牢房。',
    ].join('\n')
    fs.writeFileSync(path.join(tmpDir, 'episodes_src', 'ep0001.txt'), longNovel, 'utf8')

    // Compressed < 50% script gets blocked!
    assert.throws(
      () => validateStage1EpisodesGate(
        [{
          number: 1,
          title: '缩水稿',
          script: '第1集：缩水稿\n**场次**：1-01\n**场景**：地牢\n安渔进地牢看了一眼受伤的十七，转身去外面找了伤药回来准备给他上药。',
          segments: [],
        }],
        { workDir: tmpDir },
      ),
      /疑似大幅删减压缩原著/u,
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }

  // 2) Stage 2: blocks thin asset labels & omitted script-header assets
  assert.throws(
    () => validateStage2AssetsGate([
      { name: '安渔_粗布常服', kind: 'character', imagePrompt: '穿粗布衣服的清秀古代少女全身三视图，白底柔光设定图。' },
    ]),
    /生图提示词过于简略/u,
  )

  assert.throws(
    () => validateStage2AssetsGate(
      [
        {
          name: '安渔_粗布常服',
          kind: 'character',
          imagePrompt: '16:9纯白无缝背景古装清秀少女全身三视图，身着浅灰蓝粗麻交领右衽短襦与深灰长裙，黑发挽低髻插旧木簪，干爽哑光肤质。',
        },
      ],
      {
        scriptText: '**场次**：1-01\n**场景**：地牢牢房_室内_夜\n**人物**：安渔_粗布常服\n**道具**：油灯、小瓷瓶\n安渔提着油灯走入牢房查看伤势。',
      },
    ),
    /剧本场头声明的出场资产有 3 项被漏提/u,
  )

  // 3) Stage 3: blocks dropped △ dialogue/OS lines from script
  assert.throws(
    () => validateStage3StoryboardsGate([{
      number: 1,
      title: '吃台词测试',
      script: [
        '第1集：吃台词测试',
        '**场次**：1-01',
        '安渔提灯走入幽暗青砖牢房，望着刑架上的十七满眼心疼。',
        '△安渔_粗布常服（OS）：这些鞭痕都是原主打出来的。',
        '△安渔_粗布常服：别怕，我这就去给你找金疮药。',
      ].join('\n'),
      segments: [{
        title: '第1段',
        duration: 12,
        prompt: [
          '场景：@地牢牢房_室内_夜',
          '[镜头1] 0.0–6.0s｜6.0s｜提灯入牢｜手持中景跟拍',
          '【复合运镜】：@地牢牢房_室内_夜 内，@安渔_粗布常服 端着 @油灯 走近深处木质刑架，昏黄暖光映亮青砖墙。',
          '【台词】：无。',
          '[镜头2] 6.0–12.0s｜6.0s｜轻声安慰｜面部近景',
          '【复合运镜】：近景拍 @安渔_粗布常服 轻声开口说话，神情温和克制。',
          '【台词】：6.5–11.0s｜@安渔_粗布常服｜「别怕，我这就去给你找金疮药。」',
        ].join('\n'),
      }],
    }]),
    /分镜偷删了剧本台词\/OS/u,
  )
})

test('Bidirectional last-1-second tail shot gate: A->B followed by B requires 1s tail shot; A->B followed by A or C forbids mechanical 1s tail freeze', () => {
  const sceneAssets = [
    {
      name: '牢房A_室内_夜',
      kind: 'scene' as const,
      imagePrompt: '16:9左一右二三宫格设定图，古代地下潮湿青砖密闭牢房空镜，中央竖立深褐旧木刑架与钉墙铁链，潮湿青石地板带暗色水渍，极低照度深靛蓝昏暗夜色与门缝微弱暖光。',
    },
    {
      name: '走廊B_室内_夜',
      kind: 'scene' as const,
      imagePrompt: '16:9左一右二三宫格设定图，古代地下狭长青砖拱顶走廊空镜，左右两侧对称排列四扇厚重旧木牢门，近端旧木桌摆微燃油灯与大水缸，极低照度深蓝黑夜色。',
    },
    {
      name: '杂物房C_室内_夜',
      kind: 'scene' as const,
      imagePrompt: '16:9左一右二三宫格设定图，古代民宅简陋土坯泥墙杂物房空镜，右手墙边整齐码放齐腰高干木柴垛与竹筐麻袋，左后角铺旧木板与破草席暗门，深夜极低照度实拍。',
    },
  ]

  const segAtoB_without1s = {
    title: '第1段｜前A后B（无1秒尾镜）',
    duration: 14,
    prompt: [
      '场景：@牢房A_室内_夜 （0.0–7.0s）→ @走廊B_室内_夜 （7.0–14.0s）',
      '[镜头1] 0.0–4.5s｜4.5s｜牢房探看｜中景推镜',
      '【复合运镜】：@牢房A_室内_夜 内，@安渔 提灯查看刑架后转身拔开木栓准备出门。',
      '【台词】：无。',
      '[镜头2] 4.5–9.0s｜4.5s｜推门出牢｜过肩跟拍',
      '【复合运镜】：@安渔 跨出 @牢房A_室内_夜 厚木牢门，反手将门虚掩留出窄缝。',
      '【台词】：无。',
      '[镜头3] 9.0–14.0s｜5.0s｜走廊寻药｜手持近景跟移',
      '【复合运镜】：切入 @走廊B_室内_夜 ，手持近景紧跟 @安渔 沿青砖拱顶走廊快步走向旧木桌翻找。',
      '【台词】：无。',
    ].join('\n'),
  }

  const segAtoB_with1s = {
    title: '第1段｜前A后B（含1秒走廊B全景站位尾镜）',
    duration: 14,
    prompt: [
      '场景：@牢房A_室内_夜 （0.0–7.0s）→ @走廊B_室内_夜 （7.0–14.0s）',
      '[镜头1] 0.0–5.0s｜5.0s｜牢房拔栓｜中景跟拍',
      '【复合运镜】：@牢房A_室内_夜 内，@安渔 提灯转身拔开木栓推门走出。',
      '【台词】：无。',
      '[镜头2] 5.0–13.0s｜8.0s｜步入走廊｜纵深跟移',
      '【复合运镜】：切入 @走廊B_室内_夜 ，跟拍 @安渔 提灯走至旧木桌旁停步低头翻找。',
      '【台词】：无。',
      '[镜头3] 13.0–14.0s｜1.0s｜走廊同轴末态尾帧｜固定机位同轴微俯视全景定格',
      '【复合运镜】：【承接上镜末态】固定机位同轴微俯视全景（不越轴），@走廊B_室内_夜 内 @安渔 仍保持低头原姿位于画左旧木桌左侧零走动定格，完整锁死空间坐标与朝向。',
      '【台词】：无。',
      '【信息音频】：无。',
    ].join('\n'),
  }

  const nextSegOpensInB = {
    title: '第2段｜开场在B',
    duration: 12,
    prompt: [
      '场景：@走廊B_室内_夜',
      '[镜头1] 0.0–6.0s｜6.0s｜水缸照影｜中近景横移',
      '【复合运镜】：承接上段站位，@走廊B_室内_夜 内 @安渔 从旧木桌旁端灯走向对面大陶水缸俯身照看水面。',
      '【台词】：无。',
      '[镜头2] 6.0–12.0s｜6.0s｜开箱取药｜俯拍特写',
      '【复合运镜】：@安渔 蹲在 @走廊B_室内_夜 左前角打开旧木箱取出三只小瓷瓶。',
      '【台词】：无。',
    ].join('\n'),
  }

  const nextSegOpensInA = {
    title: '第2段｜开场切回A',
    duration: 12,
    prompt: [
      '场景：@牢房A_室内_夜',
      '[镜头1] 0.0–6.0s｜6.0s｜牢内暗卫｜近景微推',
      '【复合运镜】：切回 @牢房A_室内_夜 内，被铁链锁在刑架上的 @十七 缓缓睁开沉邃双眼望向门缝微光。',
      '【台词】：无。',
      '[镜头2] 6.0–12.0s｜6.0s｜指节收紧｜手部特写',
      '【复合运镜】：@牢房A_室内_夜 昏暗中，@十七 垂在铁链间的粗糙指节微微收紧。',
      '【台词】：无。',
    ].join('\n'),
  }

  const nextSegOpensInC = {
    title: '第2段｜开场切去C',
    duration: 12,
    prompt: [
      '场景：@杂物房C_室内_夜',
      '[镜头1] 0.0–6.0s｜6.0s｜掀起暗门｜低机位中景',
      '【复合运镜】：切入上方 @杂物房C_室内_夜 ，左后角草席木板被轻轻顶开一道缝隙，@安渔 探身观察动静。',
      '【台词】：无。',
      '[镜头2] 6.0–12.0s｜6.0s｜轻步踏出｜手持跟拍',
      '【复合运镜】：@杂物房C_室内_夜 内，@安渔 跨出暗道轻手合回木板盖好草席。',
      '【台词】：无。',
    ].join('\n'),
  }

  // Case 1: Seg1 is A->B, Seg2 opens in B -> WITHOUT 1s tail shot MUST FAIL!
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: sceneAssets,
      episodes: [{ number: 1, title: '测试', script: '', segments: [segAtoB_without1s, nextSegOpensInB] }],
    }),
    /结尾场景为「@走廊B_室内_夜」.*最后一镜必须单拆为约 1 秒/u,
  )

  // Case 2: Seg1 is A->B, Seg2 opens in B -> WITH 1s tail shot MUST PASS!
  assert.doesNotThrow(() => assertPackPassesAllGatesBeforePush({
    schema: 'drama-pack-v1',
    assets: sceneAssets,
    episodes: [{ number: 1, title: '测试', script: '', segments: [segAtoB_with1s, nextSegOpensInB] }],
  }))

  // Case 3: Seg1 is A->B, Seg2 opens in A or C -> WITHOUT 1s tail shot MUST PASS!
  assert.doesNotThrow(() => assertPackPassesAllGatesBeforePush({
    schema: 'drama-pack-v1',
    assets: sceneAssets,
    episodes: [{ number: 1, title: '测试', script: '', segments: [segAtoB_without1s, nextSegOpensInA] }],
  }))
  assert.doesNotThrow(() => assertPackPassesAllGatesBeforePush({
    schema: 'drama-pack-v1',
    assets: sceneAssets,
    episodes: [{ number: 1, title: '测试', script: '', segments: [segAtoB_without1s, nextSegOpensInC] }],
  }))

  // Case 4: Seg1 is A->B, Seg2 opens in A or C -> WITH mechanical 1s tail anchor MUST FAIL (forbid lazy over-insertion)!
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: sceneAssets,
      episodes: [{ number: 1, title: '测试', script: '', segments: [segAtoB_with1s, nextSegOpensInA] }],
    }),
    /非同场景连戏.*不需要最后 1 秒全景站位尾帧/u,
  )
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: sceneAssets,
      episodes: [{ number: 1, title: '测试', script: '', segments: [segAtoB_with1s, nextSegOpensInC] }],
    }),
    /非同场景连戏.*不需要最后 1 秒全景站位尾帧/u,
  )
})

test('Spatial reference blocking & last-1-second zero-jump gate catches missing coordinates, vague tail prose, axis flip, posture reset, dropped person, and prop teleport', () => {
  const baseAssets = [
    {
      name: '地牢牢房_室内_夜',
      kind: 'scene' as const,
      imagePrompt: '16:9左一右二三宫格设定图，古代地下潮湿青砖密闭牢房空镜，正北深处竖立深褐旧木刑架与铁链，南侧唯一厚重木牢门，极低照度深靛蓝昏暗夜色。',
    },
  ]

  const nextSameCellSeg = {
    title: '第2段｜同牢房承接递药',
    duration: 12,
    prompt: [
      '场景：@地牢牢房_室内_夜',
      '人物：@安渔、@十七',
      '道具：@油灯',
      '空间站位基准：承接上段末态，以 @地牢牢房_室内_夜 正北木刑架为主轴、南侧180°同轴机位；@安渔 仍半跪于画左刑架左前，@十七 仍受缚于画右刑架，@油灯 置于画左青砖地面。',
      '[镜头1] 0.0–6.0s｜6.0s｜俯身取瓶｜中近景微推',
      '【复合运镜】：承接上段末态，@地牢牢房_室内_夜 画左青砖地面 @油灯 暖光映照下，仍半跪于刑架左前的 @安渔 从怀中摸出小瓷瓶望向画右 @十七。',
      '【台词】：无。',
      '[镜头2] 6.0–12.0s｜6.0s｜拔塞闻药｜手部与面部特写',
      '【复合运镜】：近景拍 @安渔 拔开木塞轻声安抚深处刑架上的 @十七，地面 @油灯 火苗微晃。',
      '【台词】：无。',
    ].join('\n'),
  }

  // 1) Missing asset spatial reference coordinates (only names @assets with zero landmarks/left-right/camera side) -> BLOCKED
  assert.throws(
    () => validateStage3StoryboardsGate([{
      number: 1,
      title: '无站位测试',
      script: '',
      segments: [{
        title: '第1段｜无任何空间坐标',
        duration: 12,
        prompt: [
          '场景：@地牢牢房_室内_夜',
          '人物：@安渔、@十七',
          '[镜头1] 0.0–6.0s｜6.0s｜看着对方｜中景平拍',
          '【复合运镜】：@地牢牢房_室内_夜 里，@安渔 看着受了重伤的 @十七 心里十分难受，眉头紧锁神情担忧。',
          '【台词】：无。',
          '[镜头2] 6.0–12.0s｜6.0s｜低头沉默｜面部特写',
          '【复合运镜】：特写拍 @十七 垂下眼帘沉默不语，呼吸沉重克制，气氛压抑凝重。',
          '【台词】：无。',
        ].join('\n'),
      }],
    }]),
    /缺少资产参考站位与空间坐标锚定/u,
  )

  // 2) Declared @道具 in header without specifying hand/placement in blocking or shots -> BLOCKED
  assert.throws(
    () => validateStage3StoryboardsGate([{
      number: 1,
      title: '漏道具落点',
      script: '',
      segments: [{
        title: '第1段｜道具悬空未写位置',
        duration: 12,
        prompt: [
          '场景：@地牢牢房_室内_夜',
          '人物：@安渔、@十七',
          '道具：@油灯',
          '空间站位基准：机位位于南侧门内180°轴线，@安渔 在画左，@十七 在画右深处刑架。',
          '[镜头1] 0.0–6.0s｜6.0s｜走近刑架｜中景前推',
          '【复合运镜】：@地牢牢房_室内_夜 内，画左 @安渔 缓步走近画右深处刑架上的 @十七 仔细查看伤势。',
          '【台词】：无。',
          '[镜头2] 6.0–12.0s｜6.0s｜心疼凝望｜过肩近景',
          '【复合运镜】：过左后肩拍 @安渔 凝视深处刑架上垂首的 @十七，神色心疼克制。',
          '【台词】：无。',
        ].join('\n'),
      }],
    }]),
    /头部声明了道具「@油灯」.*未交代/u,
  )

  const makeSeg1WithCustomTail = (tailBody: string) => ({
    title: '第1段｜半跪置灯查看',
    duration: 13,
    prompt: [
      '场景：@地牢牢房_室内_夜',
      '人物：@安渔、@十七',
      '道具：@油灯',
      '空间站位基准：以 @地牢牢房_室内_夜 正北木刑架与南侧木门为主轴，锁死南侧180°机位；@安渔 由画左门内走近刑架左前，@十七 受缚于画右深处木刑架，@油灯 初由 @安渔 左手提握后置于画左青砖地面。',
      '[镜头1] 0.0–6.0s｜6.0s｜提灯近前｜中景跟拍',
      '【复合运镜】：机位位于南侧门内，画左 @安渔 左手提着 @油灯 走近画右正北木刑架上受缚垂首的 @十七。',
      '【台词】：无。',
      '[镜头2] 6.0–12.0s｜6.0s｜置灯半跪｜中近景俯拍',
      '【复合运镜】：@地牢牢房_室内_夜 刑架左前，@安渔 将 @油灯 轻置于画左青砖地面，半跪在 @十七 身前仰头查看伤痕。',
      '【台词】：无。',
      '[镜头3] 12.0–13.0s｜1.0s｜末秒全景尾镜｜固定机位同轴正面全景',
      tailBody,
      '【台词】：无。',
      '【信息音频】：无。',
    ].join('\n'),
  })

  // 3) Vague generic 1s tail prose without inheriting previous shot end-state -> BLOCKED
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: baseAssets,
      episodes: [{
        number: 1,
        title: '测试',
        script: '',
        segments: [
          makeSeg1WithCustomTail('【复合运镜】：固定机位正面全景，清晰拍全 @地牢牢房_室内_夜 内两人的相对空间站位与朝向。'),
          nextSameCellSeg,
        ],
      }],
    }),
    /未显式锁死上一镜末态/u,
  )

  // 4) 1s tail shot flips 180° camera axis (反打) -> BLOCKED
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: baseAssets,
      episodes: [{
        number: 1,
        title: '测试',
        script: '',
        segments: [
          makeSeg1WithCustomTail('【复合运镜】：【承接上镜末态】切至刑架后方反打正面全景，@安渔 仍半跪于画右刑架前，@十七 仍受缚于画左，@油灯 仍置于青砖地面。'),
          nextSameCellSeg,
        ],
      }],
    }),
    /严禁切换反打或越轴机位/u,
  )

  // 5) Posture reset trap: @安渔 was 半跪 in Shot 2, but 1s tail shot writes "站在" -> BLOCKED
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: baseAssets,
      episodes: [{
        number: 1,
        title: '测试',
        script: '',
        segments: [
          makeSeg1WithCustomTail('【复合运镜】：【承接上镜末态】固定机位同轴正面全景，@安渔 站在画左刑架旁，@十七 仍受缚于画右木刑架，@油灯 仍置于画左青砖地面。'),
          nextSameCellSeg,
        ],
      }],
    }),
    /末秒姿态突变穿帮.*@安渔/u,
  )

  // 6) Dropped in-scene character: @十七 was in Shot 2, omitted in 1s panoramic tail shot -> BLOCKED
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: baseAssets,
      episodes: [{
        number: 1,
        title: '测试',
        script: '',
        segments: [
          makeSeg1WithCustomTail('【复合运镜】：【承接上镜末态】固定机位同轴正面全景，@地牢牢房_室内_夜 内 @安渔 仍半跪于画左刑架前，@油灯 仍置于画左青砖地面。'),
          nextSameCellSeg,
        ],
      }],
    }),
    /上一镜仍在场的「@十七」在最后 1 秒全景尾镜中未交代位置/u,
  )

  // 7) Prop teleport trap: @油灯 was placed on the floor in Shot 2, but 1s tail shot writes "左手提着 @油灯" -> BLOCKED
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: baseAssets,
      episodes: [{
        number: 1,
        title: '测试',
        script: '',
        segments: [
          makeSeg1WithCustomTail('【复合运镜】：【承接上镜末态】固定机位同轴正面全景，@安渔 仍半跪于画左刑架前且左手提着 @油灯，@十七 仍受缚于画右木刑架。'),
          nextSameCellSeg,
        ],
      }],
    }),
    /末秒道具位置跳变.*@油灯/u,
  )

  // 8) Valid same-axis state-locked 1s tail shot + matching next segment opening -> PASSES!
  const validSeg1 = makeSeg1WithCustomTail(
    '【复合运镜】：【承接上镜末态】固定机位南侧同轴正面全景（不越轴），@地牢牢房_室内_夜 内 @安渔 仍半跪于画左刑架左前仰头，@十七 仍受缚垂首于画右正北木刑架，@油灯 仍置于画左青砖地面原处，全员零走动定格。',
  )
  assert.doesNotThrow(() => assertPackPassesAllGatesBeforePush({
    schema: 'drama-pack-v1',
    assets: baseAssets,
    episodes: [{
      number: 1,
      title: '测试',
      script: '',
      segments: [validSeg1, nextSameCellSeg],
    }],
  }))

  // 9) Cross-segment handoff jump: Seg 1 ends 半跪 in 1s tail shot, Seg 2 Shot 1 jumps straight to "站在门边" without rising -> BLOCKED!
  const jumpingNextSeg = {
    ...nextSameCellSeg,
    prompt: [
      '场景：@地牢牢房_室内_夜',
      '人物：@安渔、@十七',
      '道具：@油灯',
      '空间站位基准：@地牢牢房_室内_夜 南侧180°机位，@安渔 站在画左门边，@十七 在画右刑架，@油灯 在地面。',
      '[镜头1] 0.0–6.0s｜6.0s｜门边回望｜中景平拍',
      '【复合运镜】：@地牢牢房_室内_夜 内，@安渔 站在画左木门边回望画右刑架上的 @十七，地面摆着 @油灯。',
      '【台词】：无。',
      '[镜头2] 6.0–12.0s｜6.0s｜轻声叮嘱｜近景微推',
      '【复合运镜】：近景拍画左门边 @安渔 对深处 @十七 轻声叮嘱，青砖地面 @油灯 微亮。',
      '【台词】：无。',
    ].join('\n'),
  }
  assert.throws(
    () => assertPackPassesAllGatesBeforePush({
      schema: 'drama-pack-v1',
      assets: baseAssets,
      episodes: [{
        number: 1,
        title: '测试',
        script: '',
        segments: [validSeg1, jumpingNextSeg],
      }],
    }),
    /跨段首尾站位穿帮/u,
  )
})
