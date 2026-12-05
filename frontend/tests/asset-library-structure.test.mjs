import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {runInNewContext} from 'node:vm'
import {thumbOf} from '../app/composables/useMedia.ts'
const read=p=>readFileSync(new URL('../app/'+p,import.meta.url),'utf8')
const gallery=read('pages/assets.vue'),home=read('pages/index.vue')

test('stored image display resolves a thumbnail without rewriting the original path', () => {
  const path = 'static/uploads/一 张.PNG'
  const thumbnail = '/api/v1/storage/thumbnail?path=' + encodeURIComponent(path)
  assert.equal(thumbOf('/static/uploads/一%20张.PNG?v=4'), thumbnail)
  assert.equal(thumbOf(path), thumbnail)
  assert.equal(thumbOf(thumbnail), thumbnail)
  assert.equal(thumbOf('/static/uploads/existing_thumb.webp'), '/static/uploads/existing_thumb.webp')
  assert.equal(thumbOf('https://external.example/static/uploads/example.png'), 'https://external.example/static/uploads/example.png')
})
test('home page links directly to script-to-video projects without legacy story archive routes',()=>{
 assert.match(home,/scriptVideoProjectAPI\.listHome\(\)/)
 assert.match(home,/scriptVideoProjectAPI\.create\(/)
 assert.match(home,/scriptVideoProjectAPI\.del\(/)
 assert.match(home,/\/script-to-video\?project=/)
 assert.doesNotMatch(home,/\/drama\//)
})
test('gallery binds to script-to-video projects and opens editor modal instead of legacy archive',()=>{
 assert.match(gallery,/galleryAssetAPI\.projects\(\)/)
 assert.match(gallery,/await galleryAssetAPI\.list\(id\)/)
 for(const type of ['characters','scenes','props'])assert.ok(gallery.includes("key: '"+type+"'"))
 assert.match(gallery,/\/script-to-video\?project=/)
 assert.doesNotMatch(gallery,/\/drama\//)
 assert.match(gallery, /:src="thumbnailOf\(asset\)"[^>]*loading="lazy"/)
 assert.match(gallery, /imagePreview\?\.open\(imageOf\(asset\), asset\.name/)
})

test('novel and downmarket cards defer originals until the reader opens them', () => {
  const novel = read('pages/novel-to-script.vue')
  const downmarket = read('components/DownmarketDramaAsset.vue')
  for (const page of [novel, downmarket]) {
    assert.match(page, /:src="thumbOf\(asset\.image\)"[^>]*loading="lazy"/)
  }
  assert.match(novel, /:href="asset\.image" target="_blank"/)
  assert.match(downmarket, /v-if="previewOpen && asset\.image" :src="asset\.image"/)
})

test('画廊将取图中断显示为待取回，并提供原任务的取图按钮', () => {
  const start = gallery.indexOf('function assetStatus(')
  const end = gallery.indexOf('function messageOf(', start)
  const script = gallery.slice(start, end).replace('asset: GalleryAsset', 'asset')
  const assetStatus = runInNewContext(script + '\nassetStatus', {
    isRecovering: () => false,
    isGenerating: asset => asset.task?.status === 'processing',
  })
  assert.equal(assetStatus({ task: { status: 'processing', stage: 'downloading' } }), '已生成，取图中')
  assert.equal(assetStatus({ task: { status: 'delivery_pending', canRetryDelivery: true } }), '已生成，待取回')
  assert.equal(assetStatus({ task: { status: 'failed' } }), '生成失败')
  assert.match(gallery, /@click="retryImageDelivery\(asset\)"/)
  assert.match(gallery, /await taskAPI\.recover\(task\.id\)/)
})
