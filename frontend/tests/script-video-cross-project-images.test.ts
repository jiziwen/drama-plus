import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  buildCrossProjectScopeOptions,
  rankAndFilterCrossProjectImages,
  resolveDefaultCrossProjectScope,
  SCOPE_ALL_OTHER,
  SCOPE_CURRENT_PROJECT,
  validateReplaceImageFile,
  type CrossProjectImageLibrary,
} from '../app/utils/scriptVideoCrossProjectImages.ts'

const sampleLibrary: CrossProjectImageLibrary = {
  projects: [
    { id: 'proj-current', title: '楚逸2', imageCount: 2, updatedAt: '2026-12-07T12:00:00Z' },
    { id: 'proj-old', title: '楚逸', imageCount: 4, updatedAt: '2026-12-06T12:00:00Z' },
    { id: 'proj-other', title: '大奉风云', imageCount: 1, updatedAt: '2026-12-05T12:00:00Z' },
  ],
  items: [
    {
      key: 'proj-current:self',
      projectId: 'proj-current',
      projectTitle: '楚逸2',
      assetId: 'self',
      name: '楚逸_龙袍',
      kind: 'character',
      subjectName: '楚逸',
      image: '/static/images/current-self.png',
    },
    {
      key: 'proj-current:peer',
      projectId: 'proj-current',
      projectTitle: '楚逸2',
      assetId: 'peer',
      name: '李太后_紫色宫装',
      kind: 'character',
      subjectName: '李太后',
      image: '/static/images/current-empress.png',
    },
    {
      key: 'proj-old:scene1',
      projectId: 'proj-old',
      projectTitle: '楚逸',
      assetId: 'scene1',
      name: '慈宁宫_大殿内_白天',
      kind: 'scene',
      subjectName: '慈宁宫_大殿内',
      image: '/static/images/old-palace.png',
    },
    {
      key: 'proj-old:variant',
      projectId: 'proj-old',
      projectTitle: '楚逸',
      assetId: 'variant',
      name: '楚逸_常服',
      kind: 'character',
      versionLabel: '常服',
      subjectName: '楚逸',
      image: '/static/images/old-casual.png',
    },
    {
      key: 'proj-old:exact',
      projectId: 'proj-old',
      projectTitle: '楚逸',
      assetId: 'exact',
      name: '楚逸_龙袍',
      kind: 'character',
      versionLabel: '龙袍',
      subjectName: '楚逸',
      image: '/static/images/old-dragon.png',
    },
    {
      key: 'proj-old:horse',
      projectId: 'proj-old',
      projectTitle: '楚逸',
      assetId: 'horse',
      name: '战马群',
      kind: 'prop',
      image: '/static/images/old-horses.png',
    },
    {
      key: 'proj-other:other-char',
      projectId: 'proj-other',
      projectTitle: '大奉风云',
      assetId: 'other-char',
      name: '赵横_禁军铠甲',
      kind: 'character',
      aliases: ['禁军统领'],
      image: '/static/images/other-zhao.png',
    },
  ],
}

test('同名匹配与同主体匹配自动置顶，并排除当前正在编辑的资产自身', () => {
  const result = rankAndFilterCrossProjectImages({
    items: sampleLibrary.items,
    currentProjectId: 'proj-current',
    target: {
      id: 'self',
      name: '楚逸_龙袍',
      kind: 'character',
      subjectName: '楚逸',
      image: '/static/images/old-casual.png',
    },
    scope: SCOPE_ALL_OTHER,
    kindFilter: 'all',
    query: '',
  })

  assert.equal(result.items[0]?.assetId, 'exact')
  assert.equal(result.items[0]?.matchBadge, '同名匹配')
  assert.equal(result.items[1]?.assetId, 'variant')
  assert.equal(result.items[1]?.matchBadge, '同主体')
  assert.equal(result.items[1]?.isCurrentImage, true)
  // 同为角色的其他角色排在场景和道具之前
  assert.equal(result.items[2]?.assetId, 'other-char')
  assert.equal(result.items.some(item => item.projectId === 'proj-current'), false)
})

test('跨类型同名资产（如旧项目为道具、新项目为生物）在全部视图下同样能识别为同名匹配', () => {
  const result = rankAndFilterCrossProjectImages({
    items: sampleLibrary.items,
    currentProjectId: 'proj-current',
    target: {
      id: 'new-horse',
      name: '战马群',
      kind: 'creature',
    },
    scope: SCOPE_ALL_OTHER,
    kindFilter: 'all',
    query: '',
  })

  assert.equal(result.items[0]?.assetId, 'horse')
  assert.equal(result.items[0]?.matchBadge, '同名匹配')
  assert.equal(result.countsByKind.prop, 1)
})

test('支持按别名关键词搜索及按项目范围切换与记忆默认范围', () => {
  const aliasSearch = rankAndFilterCrossProjectImages({
    items: sampleLibrary.items,
    currentProjectId: 'proj-current',
    target: { id: 'self', name: '赵将军', kind: 'character', aliases: ['禁军统领'] },
    scope: SCOPE_ALL_OTHER,
    kindFilter: 'character',
    query: '大奉',
  })
  assert.equal(aliasSearch.items.length, 1)
  assert.equal(aliasSearch.items[0]?.assetId, 'other-char')
  assert.equal(aliasSearch.items[0]?.matchBadge, '同名匹配')

  const options = buildCrossProjectScopeOptions(sampleLibrary, 'proj-current', 'self')
  assert.deepEqual(options.map(opt => opt.value), [
    SCOPE_ALL_OTHER,
    'proj-old',
    'proj-other',
    SCOPE_CURRENT_PROJECT,
  ])

  assert.equal(resolveDefaultCrossProjectScope(sampleLibrary, 'proj-current', 'self'), SCOPE_ALL_OTHER)
  assert.equal(resolveDefaultCrossProjectScope(sampleLibrary, 'proj-current', 'self', 'proj-old'), 'proj-old')
  // 若记忆的项目正好是当前项目，则自动回退到全部其他项目
  assert.equal(resolveDefaultCrossProjectScope(sampleLibrary, 'proj-current', 'self', 'proj-current'), SCOPE_ALL_OTHER)
})

test('validateReplaceImageFile 校验本地替换图片格式与大小限制', () => {
  assert.equal(validateReplaceImageFile({ name: 'a.png', type: 'image/png', size: 1024 }), null)
  assert.equal(validateReplaceImageFile({ name: 'b.webp', type: '', size: 2048 }), null)
  assert.match(validateReplaceImageFile({ name: 'c.gif', type: 'image/gif', size: 1024 }) || '', /PNG、JPEG、WebP/u)
  assert.match(validateReplaceImageFile({ name: 'huge.png', type: 'image/png', size: 35 * 1024 * 1024 }) || '', /30 MB/u)
})
