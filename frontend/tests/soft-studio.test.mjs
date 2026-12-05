import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {projectCover,projectCounts,projectGalleryImages} from '../app/utils/projectPresentation.ts'
const read=p=>readFileSync(new URL('../app/'+p,import.meta.url),'utf8')
test('project cover resolves persisted assets and keeps empty projects empty',()=>{
 assert.equal(projectCover({}), '')
 assert.equal(projectCover({characters:[{image_url:'static/cat.webp'}]}),'/static/cat.webp')
 assert.equal(projectCover({characters:[{}],scenes:[{imageUrl:'https://example.com/scene.webp'}]}),'https://example.com/scene.webp')
 assert.equal(projectCover({props:[{localPath:'/static/prop.webp'}]}),'')
})
test('workspace totals reflect real collections including empty projects',()=>{
 assert.deepEqual(projectCounts([]),[0,0,0,0])
 assert.deepEqual(projectCounts([{}, {episodes:[{},{}],characters:[{}],scenes:[{},{},{}]}]),[2,2,1,3])
})
test('approved pastel theme includes light, dark, keyboard and reduced motion states',()=>{
 const css=read('assets/soft-studio.css')
 for(const token of ['soft-lime','soft-lavender','soft-pink','soft-cream'])assert.ok(css.includes('--'+token+':'))
 assert.ok(css.includes('data-theme="dark"'))
 assert.ok(css.includes(':focus-visible'))
 assert.ok(css.includes('prefers-reduced-motion:reduce'))
})

test('gallery prioritizes scenes, excludes props and deduplicates file URLs',()=>{
 const p={scenes:[{id:1,location:'客厅',image_url:'static/scene.webp?v=1'},{id:2,image_url:'/static/scene.webp?v=2'}],characters:[{id:3,name:'主人',image_url:'static/person.webp'},{id:4,image_url:'/static/scene.webp'}],props:[{image_url:'static/prop.webp'}]}
 const images=projectGalleryImages(p)
 assert.deepEqual(images.map(i=>i.kind),['场景','角色'])
 assert.deepEqual(images.map(i=>i.src),['/static/scene.webp?v=1','/static/person.webp'])
 assert.equal(projectCover(p),'/static/scene.webp?v=1')
 assert.equal(projectGalleryImages({props:p.props}).length,0)
})
