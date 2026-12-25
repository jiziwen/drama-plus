import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import {
  assertZeroDialogueMutationBetweenPrompts,
  verifyBlockingFixFiles,
} from '../../.agents/skills/drama-plus-bridge/scripts/lib/storyboard-dialogue-lock.js'
import { validateSegmentSpatialBlocking } from '../../.agents/skills/drama-plus-bridge/scripts/lib/pack-spatial-blocking-gate.js'
import {
  resolveFolderQaGatesConfig,
  validateStage3AntiLazinessAndTailContinuity,
} from '../../.agents/skills/drama-plus-bridge/scripts/lib/pack-quality-gates.js'
import { buildDramaSkillsSyncBundle } from '../src/services/drama-skill-bridge-bundle.js'

const execFileAsync = promisify(execFile)
const REPO_ROOT = path.resolve(import.meta.dirname, '../..')
const STANDALONE_MJS = path.join(REPO_ROOT, '.agents/skills/drama-plus-bridge/runtime/drama-bridge.mjs')

test('verify-blocking-fix allows spatial/blocking continuity repairs while hard-blocking any 1-char dialogue/OS/plot mutation', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'blocking-qa-lock-'))

  try {
    // Initial draft has continuity goofs (missing spatial header, kneeling->standing jump & prop teleport in 1s tail)
    const beforeEpisode = {
      episodes: [{
        number: 1,
        title: '地牢探伤',
        segments: [
          {
            title: '第1段｜半跪看伤',
            duration: 14,
            prompt: [
              '场景：@地牢牢房_室内_夜',
              '人物：@安渔、@十七',
              '道具：@油灯',
              '[镜头1] 0.0–6.5s｜6.5s｜提灯近前｜手持中景',
              '【复合运镜】：@地牢牢房_室内_夜 内，@安渔 提着 @油灯 走近木刑架上的 @十七，心头一颤。',
              '【台词】：1.0–5.5s｜@安渔（OS）｜「这些鞭痕都是原主狠心打出来的。」',
              '[镜头2] 6.5–13.0s｜6.5s｜置灯半跪安抚｜近景俯仰',
              '【复合运镜】：@安渔 将 @油灯 轻置于青砖地面，半跪在 @十七 身前轻声安抚。',
              '【台词】：7.2–12.2s｜@安渔｜「别怕，我这就去外间找伤药。」',
              '[镜头3] 13.0–14.0s｜1.0s｜尾镜穿帮初稿｜固定机位正面全景',
              '【复合运镜】：固定机位正面全景，@安渔 站在刑架旁手里提着 @油灯。',
              '【台词】：无。',
            ].join('\n'),
          },
          {
            title: '第2段｜同场起身嘱咐',
            duration: 12,
            prompt: [
              '场景：@地牢牢房_室内_夜 → @地牢走廊_室内_夜',
              '人物：@安渔、@十七',
              '道具：@油灯',
              '空间站位基准：承接上段末态，南侧180°同轴机位；@安渔 自画左刑架左前半跪处撑膝起身端起地面 @油灯，@十七 仍受缚于画右正北木刑架。',
              '[镜头1] 0.0–6.0s｜6.0s｜起身拾灯｜中景跟拍',
              '【复合运镜】：承接上段末态，@地牢牢房_室内_夜 内半跪于画左的 @安渔 缓缓冲 @十七 点头后起身弯腰端起青砖地面的 @油灯。',
              '【台词】：1.0–5.0s｜@安渔｜「你千万别乱动牵扯伤口。」',
              '[镜头2] 6.0–12.0s｜6.0s｜推门入廊｜纵深跟移',
              '【复合运镜】：@安渔 左手端稳 @油灯 拔栓推门步入 @地牢走廊_室内_夜 朝外侧木桌快步寻去。',
              '【台词】：无。',
            ].join('\n'),
          },
        ],
      }],
    }

    // QA Subagent fixes spatial anchor & 1s tail continuity, keeping ALL 3 dialogue/OS lines 100% verbatim!
    const afterFixed = structuredClone(beforeEpisode)
    afterFixed.episodes[0]!.segments[0]!.prompt = [
      '场景：@地牢牢房_室内_夜',
      '人物：@安渔、@十七',
      '道具：@油灯',
      '空间站位基准：以 @地牢牢房_室内_夜 正北木刑架与南侧木门为主轴，锁死南侧180°机位；@安渔 位于画左由门内走向刑架左前，@十七 受缚于画右深处正北木刑架，@油灯 初由 @安渔 左手提握后置于画左青砖地面。',
      '[镜头1] 0.0–6.5s｜6.5s｜提灯近前｜南侧同轴手持中景前推',
      '【复合运镜】：机位位于 @地牢牢房_室内_夜 南侧木门内侧，画左 @安渔 左手提着 @油灯 走近画右深处正北木刑架上受缚垂首的 @十七，心头一颤。',
      '【台词】：1.0–5.5s｜@安渔（OS）｜「这些鞭痕都是原主狠心打出来的。」',
      '[镜头2] 6.5–13.0s｜6.5s｜置灯半跪安抚｜同侧中近景俯仰',
      '【复合运镜】：画左刑架左前，@安渔 将 @油灯 轻置于画左青砖地面，半跪在画右 @十七 身前轻声安抚。',
      '【台词】：7.2–12.2s｜@安渔｜「别怕，我这就去外间找伤药。」',
      '[镜头3] 13.0–14.0s｜1.0s｜同轴末态定格尾镜｜固定机位南侧同轴正面全景',
      '【复合运镜】：【承接上镜末态】固定机位南侧180°同轴正面全景（不越轴），@地牢牢房_室内_夜 内 @安渔 仍半跪于画左刑架左前原处，@十七 仍受缚垂首于画右正北木刑架，@油灯 仍置于画左青砖地面原落点，全员零走动定格。',
      '【台词】：无。',
      '【信息音频】：无。',
    ].join('\n')

    const beforePath = path.join(tmpDir, 'ep001.before-qa.json')
    const afterPath = path.join(tmpDir, 'ep001.json')
    fs.writeFileSync(beforePath, JSON.stringify(beforeEpisode, null, 2), 'utf8')
    fs.writeFileSync(afterPath, JSON.stringify(afterFixed, null, 2), 'utf8')

    // 1) Valid blocking fix passes both library call and standalone drama-bridge.mjs CLI!
    const res = verifyBlockingFixFiles({ beforePath, afterPath })
    assert.equal(res.ok, true)
    assert.equal(res.segmentCount, 2)
    assert.equal(res.verifiedDialogueLines, 3)

    const { stdout } = await execFileAsync(process.execPath, [
      STANDALONE_MJS,
      'verify-blocking-fix',
      '--before', beforePath,
      '--after', afterPath,
    ], { encoding: 'utf8' })
    const cliParsed = JSON.parse(stdout)
    assert.equal(cliParsed.ok, true)
    assert.equal(cliParsed.verifiedDialogueLines, 3)

    // 2) Changing even 1 character of dialogue ("找伤药" -> "拿伤药") MUST FAIL!
    const badOneCharPath = path.join(tmpDir, 'ep001.bad-1char.json')
    const badOneChar = structuredClone(afterFixed)
    badOneChar.episodes[0]!.segments[0]!.prompt = badOneChar.episodes[0]!.segments[0]!.prompt.replace('找伤药', '拿伤药')
    fs.writeFileSync(badOneCharPath, JSON.stringify(badOneChar, null, 2), 'utf8')
    assert.throws(
      () => verifyBlockingFixFiles({ beforePath, afterPath: badOneCharPath }),
      /剧情\/台词保护锁拦截.*第 2 句台词正文被改动/u,
    )

    // 3) Turning inner OS into spoken dialogue (dropping "（OS）") MUST FAIL!
    assert.throws(
      () => assertZeroDialogueMutationBetweenPrompts(
        '【台词】：1.0–5.0s｜@安渔（OS）｜「这些鞭痕都是原主打出来的。」',
        '【台词】：1.0–5.0s｜@安渔｜「这些鞭痕都是原主打出来的。」',
      ),
      /口播\/内心OS属性被篡改/u,
    )

    // 4) Dropping a dialogue line MUST FAIL!
    const badDropLinePath = path.join(tmpDir, 'ep001.bad-dropline.json')
    const badDropLine = structuredClone(afterFixed)
    badDropLine.episodes[0]!.segments[0]!.prompt = badDropLine.episodes[0]!.segments[0]!.prompt.replace(
      '【台词】：1.0–5.5s｜@安渔（OS）｜「这些鞭痕都是原主狠心打出来的。」',
      '【台词】：无。',
    )
    fs.writeFileSync(badDropLinePath, JSON.stringify(badDropLine, null, 2), 'utf8')
    assert.throws(
      () => verifyBlockingFixFiles({ beforePath, afterPath: badDropLinePath }),
      /台词\/OS 句数发生变化/u,
    )

    // 5) Collapsing plot shots (merging Shot 1 and Shot 2 into a single shot) MUST FAIL!
    const badCollapsePath = path.join(tmpDir, 'ep001.bad-collapse.json')
    const badCollapse = structuredClone(afterFixed)
    badCollapse.episodes[0]!.segments[1]!.prompt = [
      '场景：@地牢牢房_室内_夜 → @地牢走廊_室内_夜',
      '人物：@安渔、@十七',
      '道具：@油灯',
      '空间站位基准：南侧180°同轴机位，@安渔 画左起身端 @油灯 出门，@十七 在画右刑架。',
      '[镜头1] 0.0–12.0s｜12.0s｜起身端灯直接出门｜一镜到底跟拍',
      '【复合运镜】：@地牢牢房_室内_夜 画左 @安渔 起身端起地面 @油灯 对画右 @十七 叮嘱后直接步入 @地牢走廊_室内_夜。',
      '【台词】：1.0–5.0s｜@安渔｜「你千万别乱动牵扯伤口。」',
    ].join('\n')
    fs.writeFileSync(badCollapsePath, JSON.stringify(badCollapse, null, 2), 'utf8')
    assert.throws(
      () => verifyBlockingFixFiles({ beforePath, afterPath: badCollapsePath }),
      /原有剧情镜头被删减合并/u,
    )

    // 6) Vague blocking clichés from Section 1 of 《AI视频人物站位与空间调度 Skill》 MUST BE BLOCKED
    const vagueErrors = validateSegmentSpatialBlocking({
      segLabel: '第1集第1段',
      prompt: '空间站位基准：画左门边。两个人站在一起说话，一个人站在旁边看着他们，几个人面对面，两个人进行交谈，画面持续十秒钟以上。',
      shots: [],
    })
    assert.ok(vagueErrors.some(e => e.includes('禁用模糊描述')), 'Vague spatial clichés must be rejected')

    // 7) Remote sync bundle automatically distributes qa-gates.json, spatial-blocking-director-skill.md & storyboard-continuity-qa-agent.md
    const bundle = await buildDramaSkillsSyncBundle(REPO_ROOT)
    const syncedPaths = bundle.files.map(f => f.relPath)
    assert.ok(syncedPaths.includes('.agents/qa-gates.json'))
    assert.ok(syncedPaths.includes('.agents/skills/drama-plus-bridge/references/spatial-blocking-director-skill.md'))
    assert.ok(syncedPaths.includes('.agents/skills/drama-plus-bridge/references/storyboard-continuity-qa-agent.md'))

    // 8) Per-folder sandbox isolation: Folder B (default strict) blocks custom no-1s-tail style, while Folder A (locally tuned qa-gates.json) passes!
    const folderA = path.join(tmpDir, 'folder-A-custom')
    const folderB = path.join(tmpDir, 'folder-B-strict')
    fs.mkdirSync(path.join(folderA, '.agents'), { recursive: true })
    fs.mkdirSync(path.join(folderB, '.agents'), { recursive: true })
    fs.writeFileSync(path.join(folderA, '.agents', 'qa-gates.json'), JSON.stringify({
      antiLaziness: true,
      spatialBlockingAnchor: false,
      forbidVagueBlocking: false,
      tailOneSecondContinuity: false,
    }), 'utf8')
    fs.writeFileSync(path.join(folderB, '.agents', 'qa-gates.json'), fs.readFileSync(path.join(REPO_ROOT, '.agents/qa-gates.json'), 'utf8'))

    const colleagueCustomEps = [{
      number: 1,
      title: '同事自定义卡点风格（同场不拆1秒全景）',
      script: '',
      segments: [
        {
          title: '第1段',
          duration: 10,
          prompt: '场景：@客栈_室内_夜\n[镜头1] 0.0–5.0s｜5.0s｜推门对视｜中景平拍\n@林墨 推门走进 @客栈_室内_夜 凝视桌前众人，昏黄烛火微微摇晃映亮冷峻眉眼、湿透肩头与深色衣摆水汽。\n[镜头2] 5.0–10.0s｜5.0s｜眼神特写卡点｜面部极特写\n极特写缓推向 @林墨 骤然收缩的瞳孔与紧抿唇角，烛芯爆出一粒细碎火星定格收尾。',
        },
        {
          title: '第2段',
          duration: 10,
          prompt: '场景：@客栈_室内_夜\n[镜头1] 0.0–5.0s｜5.0s｜拍案而起｜中景仰拍\n@客栈_室内_夜 内掌柜猛地拍案站起怒视着大门口方向，木桌上粗瓷茶盏剧烈震动溅出细碎水花。\n[镜头2] 5.0–10.0s｜5.0s｜按剑冷笑｜近景微推\n@林墨 按住腰间青铜剑柄冷笑一声纹丝不动，门外夜雨敲击木檐声愈发急促低沉。',
        },
      ],
    }]

    const strictGatesB = resolveFolderQaGatesConfig({ cwd: folderB })
    const customGatesA = resolveFolderQaGatesConfig({ cwd: folderA })
    assert.ok(
      validateStage3AntiLazinessAndTailContinuity(colleagueCustomEps, { gates: strictGatesB }).errors.length > 0,
      'Fresh strict Folder B must enforce spatial & 1s tail continuity gates',
    )
    assert.equal(
      validateStage3AntiLazinessAndTailContinuity(colleagueCustomEps, { gates: customGatesA }).errors.length,
      0,
      'Locally tuned Folder A must pass smoothly according to its own .agents/qa-gates.json',
    )
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
