import { api, apiErrorMessage } from '~/composables/useApi'
import { activeGroupHeaders } from '~/utils/activeGroup'
import type { PackCommitSummary } from '~/utils/scriptVideoPackImport'

export type DramaSkillStage = 'novel' | 'assets' | 'storyboard'

export interface DramaSkillRule {
  text: string
  enabled: boolean
  fromChat: boolean
}

export interface DramaSkillItem {
  id: string
  stage: DramaSkillStage
  relDir: string
  displayName: string
  summary: string
  rules: DramaSkillRule[]
  activeRuleCount: number
  files: string[]
  hasUndo: boolean
}

export interface DramaSkillSuite {
  id: string
  name: string
  description: string
  builtin?: boolean
  novelSkillId: string
  assetsSkillId: string
  storyboardSkillId: string
}

export interface StoredNovelItem {
  fileName: string
  relPath: string
  title: string
  charCount: number
  sizeBytes: number
  updatedAt: string
}

export interface DetectedLocalPack {
  relPath: string
  fileName: string
  dramaTitle: string
  stageTag: 'stage1' | 'stage2' | 'stage3' | 'full'
  stageLabel: string
  sizeBytes: number
  updatedAt: string
}

export interface DramaSkillStyleOption {
  id: string
  name: string
  value: string
  description: string
}

export interface DramaSkillProjectOption {
  id: string
  title: string
  episodeCount: number
  styleName: string
}

export interface DramaSkillsOverview {
  skills: DramaSkillItem[]
  suites: DramaSkillSuite[]
  novels: StoredNovelItem[]
  localPacks: DetectedLocalPack[]
  stylePresets: DramaSkillStyleOption[]
  projects: DramaSkillProjectOption[]
}

export const DRAMA_SKILL_COLUMNS: ReadonlyArray<{
  stage: DramaSkillStage
  num: string
  title: string
}> = [
  { stage: 'novel', num: '01', title: '小说转剧本' },
  { stage: 'assets', num: '02', title: '剧本提资产' },
  { stage: 'storyboard', num: '03', title: '转分镜' },
]

export function dramaSkillStageLabel(stage: DramaSkillStage): string {
  return DRAMA_SKILL_COLUMNS.find(col => col.stage === stage)?.title || stage
}

export function formatNovelWordCount(chars: number): string {
  if (chars >= 10_000) return `${(chars / 10_000).toFixed(1)} 万字`
  return `${chars} 字`
}

export function fetchDramaSkillsOverview() {
  return api.get<DramaSkillsOverview>('/drama-skills')
}

export function createDramaSkillApi(payload: {
  mode: 'copy' | 'blank'
  stage: DramaSkillStage
  displayName: string
  sourceId?: string
}) {
  return api.post<DramaSkillItem>('/drama-skills', payload)
}

export function uploadDramaSkillFileApi(stage: DramaSkillStage, file: File, displayName?: string) {
  const form = new FormData()
  form.append('stage', stage)
  form.append('file', file)
  if (displayName?.trim()) form.append('displayName', displayName.trim())
  return api.post<DramaSkillItem>('/drama-skills/upload', form)
}

export function updateDramaSkillRulesApi(stage: DramaSkillStage, id: string, rules: DramaSkillRule[]) {
  return api.put<DramaSkillItem>(
    `/drama-skills/${encodeURIComponent(stage)}/${encodeURIComponent(id)}/rules`,
    { rules },
  )
}

export function fetchDramaSkillSubfileApi(stage: DramaSkillStage, id: string, path: string) {
  return api.get<{ path: string; content: string }>(
    `/drama-skills/${encodeURIComponent(stage)}/${encodeURIComponent(id)}/file?path=${encodeURIComponent(path)}`,
  )
}

export function saveDramaSkillSubfileApi(stage: DramaSkillStage, id: string, path: string, content: string) {
  return api.put<DramaSkillItem>(
    `/drama-skills/${encodeURIComponent(stage)}/${encodeURIComponent(id)}/file`,
    { path, content },
  )
}

export function undoDramaSkillApi(stage: DramaSkillStage, id: string) {
  return api.post<DramaSkillItem>(
    `/drama-skills/${encodeURIComponent(stage)}/${encodeURIComponent(id)}/undo`,
  )
}

export function deleteDramaSkillApi(stage: DramaSkillStage, id: string) {
  return api.del<{ deleted: boolean }>(
    `/drama-skills/${encodeURIComponent(stage)}/${encodeURIComponent(id)}`,
  )
}

export function saveDramaSkillSuiteApi(payload: {
  name: string
  description?: string
  novelSkillId: string
  assetsSkillId: string
  storyboardSkillId: string
}) {
  return api.post<DramaSkillSuite>('/drama-skills/suites', payload)
}

export function deleteDramaSkillSuiteApi(id: string) {
  return api.del<{ deleted: boolean }>(`/drama-skills/suites/${encodeURIComponent(id)}`)
}

export function uploadNovelFileApi(file: File, customTitle?: string) {
  const form = new FormData()
  form.append('file', file)
  if (customTitle?.trim()) form.append('title', customTitle.trim())
  return api.post<StoredNovelItem>('/drama-skills/novels', form)
}

export function deleteNovelFileApi(fileName: string) {
  return api.del<{ deleted: boolean }>(`/drama-skills/novels/${encodeURIComponent(fileName)}`)
}

export async function downloadDramaSkillZipApi(stage: DramaSkillStage, id: string): Promise<void> {
  const resp = await fetch(
    `/api/v1/drama-skills/${encodeURIComponent(stage)}/${encodeURIComponent(id)}/export`,
    { method: 'GET', headers: { ...activeGroupHeaders() } },
  )
  if (!resp.ok) {
    const payload = await resp.json().catch(() => null)
    throw new Error(apiErrorMessage(payload, resp.status))
  }
  const blob = await resp.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${id}.zip`
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function importDetectedLocalPackApi(relPath: string, targetProjectId?: string) {
  return api.post<{
    projectId: string
    projectTitle: string
    createdNew: boolean
    summary: PackCommitSummary
  }>('/drama-skills/local-packs/import', {
    relPath,
    ...(targetProjectId ? { targetProjectId } : {}),
  })
}

function formatRunScopeAndDest(
  scopeMode: 'all' | 'trial' | 'custom',
  customScope: string,
  destination: 'local' | 'online' | 'pack',
) {
  const scopeText = scopeMode === 'trial'
    ? '先试跑第 1-3 集验收效果'
    : scopeMode === 'custom'
      ? (customScope.trim() || '指定集数')
      : '处理全部未完成集数（先检查断点自动跳过已完成部分）'

  const deliveryText = destination === 'online'
    ? '每步完成后通过 drama-plus-bridge 的 push-pack --online 直推到线上项目'
    : destination === 'local'
      ? '每步完成后通过 drama-plus-bridge 的 push-pack 直推到本机项目'
      : '完成后打包产出对应的 .drama-pack.json'

  return { scopeText, deliveryText }
}

export function buildDramaSkillRunPrompt(opts: {
  skill: DramaSkillItem
  dramaTitle: string
  novelRelPath?: string
  styleName: string
  scopeMode: 'all' | 'trial' | 'custom'
  customScope: string
  destination: 'local' | 'online' | 'pack'
}): string {
  const title = opts.dramaTitle.trim() || '未命名短剧'
  const style = opts.styleName.trim() || '待选画风'
  const stageName = dramaSkillStageLabel(opts.skill.stage)
  const { scopeText, deliveryText } = formatRunScopeAndDest(opts.scopeMode, opts.customScope, opts.destination)
  const novelClause = opts.skill.stage === 'novel' && opts.novelRelPath
    ? `，小说原文读取固定路径 ${opts.novelRelPath}`
    : ''

  return `请使用 Skill【${opts.skill.displayName}】（${opts.skill.relDir}/SKILL.md，并优先遵守同目录 TUNING.md 启用项）配合 drama-plus-bridge 执行《${title}》的【${stageName}】${novelClause}：锁定画风「${style}」，范围：${scopeText}，${deliveryText}。`
}

export function buildDramaSuiteRunPrompt(opts: {
  suiteName: string
  novelSkill: DramaSkillItem
  assetsSkill: DramaSkillItem
  storyboardSkill: DramaSkillItem
  dramaTitle: string
  novelRelPath?: string
  styleName: string
  scopeMode: 'all' | 'trial' | 'custom'
  customScope: string
  destination: 'local' | 'online' | 'pack'
}): string {
  const title = opts.dramaTitle.trim() || '未命名短剧'
  const style = opts.styleName.trim() || '待选画风'
  const { scopeText, deliveryText } = formatRunScopeAndDest(opts.scopeMode, opts.customScope, opts.destination)
  const novelLine = opts.novelRelPath
    ? `- 小说原文路径：${opts.novelRelPath}\n`
    : '- 小说原文：自动从固定目录 data/agy-studio/novels/ 按书名匹配读取\n'

  return [
    `请按整套预设【${opts.suiteName}】配合 drama-plus-bridge 推进短剧《${title}》（锁定画风「${style}」，范围：${scopeText}，${deliveryText}）：`,
    novelLine.trimEnd(),
    `1. 转剧本：${opts.novelSkill.displayName}（${opts.novelSkill.relDir}/SKILL.md）`,
    `2. 提资产：${opts.assetsSkill.displayName}（${opts.assetsSkill.relDir}/SKILL.md，入库后提醒我抽图与配音）`,
    `3. 转分镜：${opts.storyboardSkill.displayName}（${opts.storyboardSkill.relDir}/SKILL.md，先 pull-project 拉取真实资产白名单）`,
    '请先从当前未完成的第一步开始执行（严格遵守各目录 TUNING.md 启用项）。',
  ].join('\n')
}
