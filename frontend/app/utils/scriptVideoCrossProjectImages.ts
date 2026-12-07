export type CrossProjectAssetKind = 'character' | 'scene' | 'prop' | 'creature'

export interface CrossProjectImageProject {
  id: string
  title: string
  imageCount: number
  updatedAt: string
  legacy?: boolean
}

export interface CrossProjectImageItem {
  key: string
  projectId: string
  projectTitle: string
  assetId: string
  name: string
  kind: CrossProjectAssetKind
  versionLabel?: string
  subjectName?: string
  aliases?: string[]
  image: string
}

export interface CrossProjectImageLibrary {
  projects: CrossProjectImageProject[]
  items: CrossProjectImageItem[]
}

export interface ReplaceImageTargetAsset {
  id: string
  name: string
  kind: CrossProjectAssetKind
  image?: string
  versionLabel?: string
  subjectName?: string
  aliases?: readonly string[]
}

export type CrossProjectScopeValue = '__other__' | '__current__' | string

export interface RankedCrossProjectImageItem extends CrossProjectImageItem {
  matchType: 'exact' | 'subject' | 'kind' | 'none'
  matchBadge?: '同名匹配' | '同主体'
  isCurrentImage: boolean
  score: number
}

export const SCOPE_ALL_OTHER = '__other__'
export const SCOPE_CURRENT_PROJECT = '__current__'

export const CROSS_PROJECT_KIND_TABS = [
  { value: 'all', label: '全部' },
  { value: 'character', label: '角色' },
  { value: 'scene', label: '场景' },
  { value: 'prop', label: '道具' },
  { value: 'creature', label: '生物' },
] as const

export type CrossProjectKindFilter = typeof CROSS_PROJECT_KIND_TABS[number]['value']

export const CROSS_PROJECT_KIND_LABELS: Record<CrossProjectAssetKind, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  creature: '生物',
}

const GENERIC_QUALIFIER_STEMS = new Set([
  '室内', '室外', '内景', '外景', '白天', '夜晚', '日间', '夜间', '清晨', '黄昏', '深夜', '雪夜', '雨夜', '日', '夜', '内', '外',
])

const ACCEPTED_IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp'])
const ACCEPTED_IMAGE_EXT = /\.(?:png|jpe?g|webp)$/iu
export const MAX_REPLACE_IMAGE_BYTES = 30 * 1024 * 1024

export function validateReplaceImageFile(file: Pick<File, 'name' | 'type' | 'size'>): string | null {
  const mime = (file.type || '').toLowerCase()
  const supported = mime ? ACCEPTED_IMAGE_MIME.has(mime) : ACCEPTED_IMAGE_EXT.test(file.name || '')
  if (!supported) return '仅支持 PNG、JPEG、WebP 格式的图片文件'
  if (file.size > MAX_REPLACE_IMAGE_BYTES) return '单张图片不能超过 30 MB'
  return null
}

export function normalizeAssetMatchKey(value?: string | null): string {
  if (!value) return ''
  return value.normalize('NFKC').trim().toLowerCase().replace(/\s+/gu, '')
}

function stripTrailingParenthetical(value: string): string {
  return value.replace(/[（(][^（）()]*[）)]$/gu, '').trim()
}

export function extractAssetSubjectKeys(name?: string, subjectName?: string): Set<string> {
  const keys = new Set<string>()
  const addKey = (raw?: string) => {
    if (!raw) return
    const cleaned = normalizeAssetMatchKey(stripTrailingParenthetical(raw))
    if (cleaned.length >= 2 && !GENERIC_QUALIFIER_STEMS.has(cleaned)) {
      keys.add(cleaned)
    }
  }

  addKey(subjectName)
  if (name) {
    const base = stripTrailingParenthetical(name)
    const parts = base.split(/[_｜|\-—·/]/u).map(part => part.trim()).filter(Boolean)
    if (parts.length >= 1) addKey(parts[0])
    if (parts.length >= 3) addKey(`${parts[0]}_${parts[1]}`)
  }
  return keys
}

function collectExactNameKeys(name: string, aliases?: readonly string[]): Set<string> {
  const keys = new Set<string>()
  const primary = normalizeAssetMatchKey(name)
  if (primary) keys.add(primary)
  const stripped = normalizeAssetMatchKey(stripTrailingParenthetical(name))
  if (stripped) keys.add(stripped)
  for (const alias of aliases ?? []) {
    const normalized = normalizeAssetMatchKey(alias)
    if (normalized) keys.add(normalized)
  }
  return keys
}

function setsIntersect(left: Set<string>, right: Set<string>): boolean {
  for (const item of left) {
    if (right.has(item)) return true
  }
  return false
}

export function buildCrossProjectScopeOptions(
  library: CrossProjectImageLibrary,
  currentProjectId: string,
  targetAssetId: string,
): Array<{ value: string; label: string }> {
  let allOtherCount = 0
  let currentOtherCount = 0
  for (const item of library.items) {
    if (item.projectId === currentProjectId) {
      if (item.assetId !== targetAssetId) currentOtherCount++
    } else {
      allOtherCount++
    }
  }

  const options: Array<{ value: string; label: string }> = [
    { value: SCOPE_ALL_OTHER, label: `全部其他项目（${allOtherCount} 张图）` },
  ]
  for (const project of library.projects) {
    if (project.id === currentProjectId || project.imageCount <= 0) continue
    options.push({
      value: project.id,
      label: `${project.title}（${project.imageCount} 张图）`,
    })
  }
  if (currentOtherCount > 0) {
    options.push({
      value: SCOPE_CURRENT_PROJECT,
      label: `当前项目其他资产（${currentOtherCount} 张图）`,
    })
  }
  return options
}

export function resolveDefaultCrossProjectScope(
  library: CrossProjectImageLibrary,
  currentProjectId: string,
  targetAssetId: string,
  rememberedScope?: string,
): string {
  const otherProjectsWithImages = library.projects.filter(
    project => project.id !== currentProjectId && project.imageCount > 0,
  )
  const hasOtherImages = otherProjectsWithImages.length > 0
  const hasCurrentOtherImages = library.items.some(
    item => item.projectId === currentProjectId && item.assetId !== targetAssetId,
  )

  if (rememberedScope) {
    if (rememberedScope === SCOPE_ALL_OTHER && hasOtherImages) return SCOPE_ALL_OTHER
    if (rememberedScope === SCOPE_CURRENT_PROJECT && hasCurrentOtherImages) return SCOPE_CURRENT_PROJECT
    if (
      rememberedScope !== currentProjectId
      && otherProjectsWithImages.some(project => project.id === rememberedScope)
    ) {
      return rememberedScope
    }
  }

  if (hasOtherImages) return SCOPE_ALL_OTHER
  if (hasCurrentOtherImages) return SCOPE_CURRENT_PROJECT
  return SCOPE_ALL_OTHER
}

export function rankAndFilterCrossProjectImages(params: {
  items: readonly CrossProjectImageItem[]
  currentProjectId: string
  target: ReplaceImageTargetAsset
  scope: CrossProjectScopeValue
  kindFilter: CrossProjectKindFilter
  query: string
}): {
  items: RankedCrossProjectImageItem[]
  countsByKind: Record<CrossProjectKindFilter, number>
  totalInScope: number
} {
  const { items, currentProjectId, target, scope, kindFilter, query } = params
  const normalizedQuery = query.trim().toLowerCase()
  const targetExactKeys = collectExactNameKeys(target.name, target.aliases)
  const targetSubjectKeys = extractAssetSubjectKeys(target.name, target.subjectName)
  const currentImage = (target.image || '').trim()

  const countsByKind: Record<CrossProjectKindFilter, number> = {
    all: 0,
    character: 0,
    scene: 0,
    prop: 0,
    creature: 0,
  }

  let totalInScope = 0
  const ranked: Array<{ item: RankedCrossProjectImageItem; index: number }> = []

  for (let index = 0; index < items.length; index++) {
    const candidate = items[index]!
    if (candidate.projectId === currentProjectId && candidate.assetId === target.id) continue

    if (scope === SCOPE_ALL_OTHER) {
      if (candidate.projectId === currentProjectId) continue
    } else if (scope === SCOPE_CURRENT_PROJECT) {
      if (candidate.projectId !== currentProjectId) continue
    } else if (candidate.projectId !== scope) {
      continue
    }

    totalInScope++

    if (normalizedQuery) {
      const haystack = [
        candidate.name,
        candidate.versionLabel ?? '',
        candidate.subjectName ?? '',
        candidate.projectTitle,
        CROSS_PROJECT_KIND_LABELS[candidate.kind] ?? candidate.kind,
        ...(candidate.aliases ?? []),
      ].join('\n').toLowerCase()
      if (!haystack.includes(normalizedQuery)) continue
    }

    const candidateExactKeys = collectExactNameKeys(candidate.name, candidate.aliases)
    const candidateSubjectKeys = extractAssetSubjectKeys(candidate.name, candidate.subjectName)
    const sameKind = candidate.kind === target.kind

    let matchType: RankedCrossProjectImageItem['matchType'] = 'none'
    let matchBadge: RankedCrossProjectImageItem['matchBadge']
    let score = 10

    if (setsIntersect(targetExactKeys, candidateExactKeys)) {
      matchType = 'exact'
      matchBadge = '同名匹配'
      score = sameKind ? 100 : 92
    } else if (setsIntersect(targetSubjectKeys, candidateSubjectKeys)) {
      matchType = 'subject'
      matchBadge = '同主体'
      score = sameKind ? 75 : 65
    } else if (sameKind) {
      matchType = 'kind'
      score = 40
    }

    const isCurrentImage = Boolean(currentImage && candidate.image === currentImage)
    countsByKind.all++
    countsByKind[candidate.kind]++

    if (kindFilter !== 'all' && candidate.kind !== kindFilter) continue

    ranked.push({
      index,
      item: {
        ...candidate,
        matchType,
        ...(matchBadge ? { matchBadge } : {}),
        isCurrentImage,
        score,
      },
    })
  }

  ranked.sort((a, b) => b.item.score - a.item.score || a.index - b.index)

  return {
    items: ranked.map(entry => entry.item),
    countsByKind,
    totalInScope,
  }
}
