import assert from 'node:assert/strict'
import test from 'node:test'
import { crc32 } from 'node:zlib'
import type { PreviewAsset, PreviewCard } from '../app/utils/scriptVideoPreview'
import { exportPreviewPackage, portableDeliveryCard } from '../app/utils/scriptVideoPreviewExport'

const first = 'e521ea8a-94ee-4afb-a274-aca4af696425'
const second = '753e075f-32d0-4c89-9471-ea9846707814'
const videos = [
  { name: '走位:雨中.MP4', url: `/static/uploads/${first}.MP4` },
  { name: '侧面.mov', url: `/static/uploads/${second}.mov` },
]
const assets: PreviewAsset[] = [
  { id: 'a', name: '阿梨', kind: 'character', image: 'data:image/png;base64,AQID',
    voiceAudio: { url: 'data:audio/wav;base64,BAUG', name: '梨.wav' } },
]
const card: PreviewCard = {
  id: 'c', title: '雨', duration: 5, summary: '阿梨跑过小巷。', combat: false, status: 'draft', version: 1,
  assetIds: ['a'], referenceVideos: videos,
  shots: [{ id: '1', duration: 5, camera: '跟随', action: '阿梨跑过小巷。', dialogue: '阿梨：“跑。”' }],
  prompt: '镜头 01（0–5秒）\n画面与动作：@阿梨跑过小巷。\n对白／音效：阿梨：“跑。”',
}
const delivery = {
  provider: 'jimeng', model: 'jimeng-seedance-2.6', promptMode: 'reference-guide' as const, blackVideoReference: true,
  continuation: { previousCardId: 'prev', previousTaskId: 3, imageUrl: 'data:image/jpeg;base64,CgsM', mode: 'reference' as const },
}

async function readEntries(blob: Blob) {
  const archive = Buffer.from(await blob.arrayBuffer())
  const files = new Map<string, Buffer>()
  let offset = 0
  while (archive.readUInt32LE(offset) === 0x04034b50) {
    const size = archive.readUInt32LE(offset + 18)
    const nameEnd = offset + 30 + archive.readUInt16LE(offset + 26)
    const start = nameEnd + archive.readUInt16LE(offset + 28)
    const content = archive.subarray(start, start + size)
    assert.equal(crc32(content), archive.readUInt32LE(offset + 14))
    files.set(archive.toString('utf8', offset + 30, nameEnd), content)
    offset = start + size
  }
  assert.equal(archive.readUInt32LE(archive.length - 6), offset)
  return files
}

test('即梦交付包按图片、视频、音频统一编号，JSON 使用包内文件名', async t => {
  let zip: Blob | undefined
  t.mock.method(URL, 'createObjectURL', (blob: Blob) => { zip = blob; return 'blob:archive' })
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'document')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { createElement: () => ({ click() {} }) } })
  t.after(() => { if (saved) Object.defineProperty(globalThis, 'document', saved); else Reflect.deleteProperty(globalThis, 'document') })
  const fetchData = globalThis.fetch
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    if (url.startsWith('data:')) return fetchData(url)
    const index = videos.findIndex(video => video.url === url)
    assert.ok(index >= 0)
    return new Response('clip' + index)
  })
  await exportPreviewPackage([card], assets, '片段.zip', { delivery })
  assert.ok(zip)
  const files = await readEntries(zip)
  const json = files.get('分镜数据.json')!.toString()
  const manifest = JSON.parse(json).cards[0]
  const markdown = files.get('分镜脚本.md')!.toString()
  assert.doesNotMatch(json + markdown, /static\/uploads|黑屏占位视频/u)
  assert.equal(manifest.prompt, files.get('片段01/视频提示词.txt')!.toString())
  assert.ok(markdown.includes(manifest.prompt))
  for (const [i, file] of ['视频3-走位-雨中.mp4', '视频4-侧面.mov'].entries()) {
    const tag = '@视频' + (i + 3)
    assert.equal(manifest.referenceVideos[i].file, file)
    assert.equal(manifest.referenceVideos[i].tag, tag)
    assert.equal(files.get('片段01/' + file)!.toString(), 'clip' + i)
    assert.ok(markdown.includes(tag + '　' + videos[i]!.name))
    assert.ok(manifest.prompt.includes(tag))
  }
  assert.ok(files.has('片段01/音频5-阿梨.wav'))
  assert.ok(manifest.prompt.includes('@音频5'))
  assert.match(files.get('片段01/角色声音参考.txt')!.toString(), /音频5：阿梨/u)
})

test('LibTV 2.6 系列交付按素材类型分别编号，参考图和尾帧不影响视频与音频序号', () => {
  for (const model of ['star-video2.6', 'star-video2.6-flash']) {
    const exported = portableDeliveryCard(card, assets, { ...delivery, provider: 'libtv', model })
    assert.deepEqual(exported.referenceVideos?.map(video => video.tag), ['@视频1', '@视频2'])
    for (const tag of ['@图片1', '@图片2', '@视频1', '@视频2', '@音频1']) {
      assert.ok(exported.prompt.includes(tag), exported.prompt)
    }
    assert.doesNotMatch(exported.prompt, /@视频3|@音频5|黑屏占位视频/)
  }
})

test('已编辑视频引用导出时保留关联并去除上传标识', () => {
  const finalPromptEdit = {
    text: '参考@视频4的镜头运动。', bodyOnly: true as const,
    references: [{ tag: '@视频4', key: 'video:' + second, name: '侧面.mov' }],
  }
  const exported = portableDeliveryCard({ ...card, finalPromptEdit }, assets, delivery)
  assert.ok(!JSON.stringify(exported).includes(second))
  assert.equal(exported.finalPromptEdit!.references[0]!.key, exported.referenceVideos![1]!.key)
  assert.equal(finalPromptEdit.references[0]!.key, 'video:' + second)
})

test('即梦参考视频无法读取时停止交付，避免生成缺少附件的文件', async t => {
  const fetchData = globalThis.fetch
  t.mock.method(globalThis, 'fetch', (url: string) => url.startsWith('data:') ? fetchData(url) : new Response(null, { status: 404 }))
  await assert.rejects(exportPreviewPackage([card], assets, '片段.zip', { delivery }), /参考视频读取失败：走位/u)
})

test('导出只读取当前应用的参考视频，拒绝外部链接', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('不应访问外部链接') })
  const invalid = { ...card, referenceVideos: [{ name: '外部视频', url: 'https://example.com/clip.mp4' }] }
  await assert.rejects(exportPreviewPackage([invalid], assets, '片段.zip', { delivery }), /已上传/u)
  assert.equal(fetch.mock.callCount(), 0)
})
