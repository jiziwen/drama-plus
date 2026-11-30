import assert from 'node:assert/strict'
import test from 'node:test'
import { planScriptVideoEpisodeAssets } from '../src/services/script-video-asset-plan.js'
import type { ScriptVideoAsset, ScriptVideoCard, ScriptVideoShot } from '../src/services/script-video-types.js'
const shot = (id: string, action: string, visualAssetIds: string[] = [], speakerAssetIds: string[] = []): ScriptVideoShot => ({ id, action, dialogue: '', camera: '中景', duration: 3, visualAssetIds, speakerAssetIds })
const card = (scene: string, shots: ScriptVideoShot[]): ScriptVideoCard => ({ id: 'part', title: '片段', summary: '片段', duration: shots.length * 3, assetIds: [], shots, prompt: '', status: 'draft', combat: false, version: 1, sourceSceneIds: [scene], scene: `场次 ${scene}` })
const character = (script: string, id: string, name: string, quote: string, sceneId: string, episodeNumber: number, aliases: string[] = []): ScriptVideoAsset => ({ id, name, kind: 'character', subjectId: id, aliases, occurrences: [{ label: name, quote, offset: script.indexOf(quote), sceneId, episodeNumber, sourceTitle: '原稿' }] })
const missing = (result: ReturnType<typeof planScriptVideoEpisodeAssets>, name: string) => result.issues.some(issue => issue.code === 'ASSET_PLAN_MISSING' && issue.name === name)

test('组合人物栏要求同场原句及每个独立成员入画，缺人、证据无效或数量不符均阻断', () => {
 const script = '31-01\n人物：五名灰衣魔修\n△领头者一敲桌子。\n△另外四人立即起身。\n△五人被绑成一排。'
 const assets = [character(script,'leader','边城领头魔修','领头者一敲桌子','31-01',31),character(script,'short','边城矮个魔修','另外四人立即起身','31-01',31),character(script,'three','边城另外三名灰衣魔修','五人被绑成一排','31-01',31)]
 const s=shot('s','@边城领头魔修、@边城矮个魔修、@边城另外三名灰衣魔修同坐。',['leader','short','three'])
 const run=(list=assets,current=s)=>planScriptVideoEpisodeAssets({script,episodeNumber:31,assets:list,cards:[card('31-01',[current])],allowedAssetIds:list.map(a=>a.id)})
 assert.equal(missing(run(),'五名灰衣魔修'),false)
 assert.equal(missing(run(assets,{...s,visualAssetIds:['leader','short'],speakerAssetIds:['three']}),'五名灰衣魔修'),true)
 assert.equal(missing(run(assets.map(a=>a.id==='three'?{...a,occurrences:[{...a.occurrences![0],offset:0}]}:a)),'五名灰衣魔修'),true)
 assert.equal(missing(run(assets.filter(a=>a.id!=='short')),'五名灰衣魔修'),true)
 const extra=[...assets,character(script,'extra','边城额外魔修','另外四人立即起身','31-01',31)]
 assert.equal(missing(run(extra,{...s,visualAssetIds:[...s.visualAssetIds!,'extra']}),'五名灰衣魔修'),true)
})

test('两家掌柜分别入画，一个掌柜不能代表组合', () => {
 const script='32-03\n人物：两家点心铺掌柜\n△第一掌柜包点心。\n△第二掌柜撇嘴。'
 const assets=[character(script,'a','武治第一点心铺掌柜','第一掌柜包点心','32-03',32),character(script,'b','武治第二点心铺掌柜','第二掌柜撇嘴','32-03',32)]
 const s=shot('s','@武治第一点心铺掌柜 与 @武治第二点心铺掌柜。',['a','b'])
 const run=(current:ScriptVideoShot)=>planScriptVideoEpisodeAssets({script,episodeNumber:32,assets,cards:[card('32-03',[current])],allowedAssetIds:['a','b']})
 assert.equal(missing(run(s),'两家点心铺掌柜'),false)
 assert.equal(missing(run({...s,visualAssetIds:['a']}),'两家点心铺掌柜'),true)
})

test('独立主体共用别名需要分别取证和绑定，逐镜模糊称呼仍报歧义',()=>{
 const script='23-01\n人物：行人\n△行人提着空油罐。\n行人（VO）：卖油翁来了！\n行人：是个卖油老翁。'
 const assets=[character(script,'visual','买油行人','行人提着空油罐','23-01',23,['行人']),character(script,'voice','开场行人画外声','行人（VO）：卖油翁来了！','23-01',23,['行人'])]
 const shots=[shot('a','@买油行人提着空油罐。',['visual']),shot('b','街巷空镜。',[],['voice'])]
 const run=(input:ScriptVideoShot[])=>planScriptVideoEpisodeAssets({script,episodeNumber:23,assets,cards:[card('23-01',input)],allowedAssetIds:['visual','voice']})
 assert.equal(missing(run(shots),'行人'),false)
 assert.equal(missing(run([shots[0]]),'行人'),true)
 assert.ok(run([...shots,shot('ambiguous','@行人回头。')]).issues.some(issue=>issue.code==='ASSET_PLAN_AMBIGUOUS'&&issue.name==='行人'))
})

test('不同场次的同名群体按同场证据分别绑定，不要求另一场的人凭空出现',()=>{
 const script='43-01\n人物：百姓\n△摊前百姓围观。\n43-04\n人物：百姓\n△街上百姓往来。'
 const assets=[character(script,'crowd','汤摊围观百姓','摊前百姓围观','43-01',43,['百姓']),character(script,'street','朝歌往来百姓','街上百姓往来','43-04',43,['百姓'])]
 const first=card('43-01',[shot('a','@汤摊围观百姓围观。',['crowd'])]);const second={...card('43-04',[shot('b','@朝歌往来百姓往来。',['street'])]),id:'second'}
 const run=(cards:ScriptVideoCard[])=>planScriptVideoEpisodeAssets({script,episodeNumber:43,assets,cards,allowedAssetIds:['crowd','street']})
 assert.equal(missing(run([first,second]),'百姓'),false)
 assert.equal(missing(run([first,{...second,shots:[shot('b','无人入画。')]}]),'百姓'),true)
 // A binding without matching scene evidence must never certify the cast.
 const wrong={...first,shots:[shot('a','@朝歌往来百姓围观。',['street'])]}
 assert.equal(missing(run([wrong,second]),'百姓'),true)
})

test('人物栏标记的VO无实际声画时无需凭空增加；有声或提及则仍阻断',()=>{
 const run=(text:string)=>planScriptVideoEpisodeAssets({script:`25-01\n人物：青槐、太阴魔帝_残魂声音（VO）\n△青槐盘膝吐纳。\n${text}`,episodeNumber:25,assets:[{id:'qing',name:'青槐',kind:'character'}]})
 assert.equal(missing(run('青槐：我练成了。'),'太阴魔帝_残魂声音'),false)
 assert.equal(missing(run('太阴魔帝_残魂声音（VO）：我醒了。'),'太阴魔帝_残魂声音'),true)
 assert.equal(missing(run('△太阴魔帝在耳边传来笑声。'),'太阴魔帝_残魂声音'),true)
 assert.equal(missing(run('△耳边传来陌生声音。'),'太阴魔帝_残魂声音'),true)
 const place = (action:string) => planScriptVideoEpisodeAssets({script:`25-01\n场景：北域·太阴魔帝秘藏，日，内\n人物：青槐、太阴魔帝_残魂声音（VO）\n△青槐盘膝吐纳。\n${action}`,episodeNumber:25,assets:[{id:'qing',name:'青槐',kind:'character'}]})
 assert.equal(missing(place('青槐：我练成了。'),'太阴魔帝_残魂声音'),false)
 assert.equal(missing(place('太阴魔帝_残魂声音（VO）：我醒了。'),'太阴魔帝_残魂声音'),true)
 assert.equal(missing(place('△太阴魔帝在耳边传来笑声。'),'太阴魔帝_残魂声音'),true)
})
