import { api, apiErrorMessage } from '~/composables/useApi'
import { activeGroupHeaders } from '~/utils/activeGroup'
import type { PackCommitSummary } from '~/utils/scriptVideoPackImport'

export type DramaSkillStage = 'novel' | 'assets' | 'storyboard'
export type DramaScriptWorkflowMode = 'direct' | 'co-create'

export interface DramaSkillRule {
  text: string
  enabled: boolean
  fromChat: boolean
}

export interface DramaSkillItem {
  id: string
  stage: DramaSkillStage
  builtin?: boolean
  relDir: string
  displayName: string
  summary: string
  rules: DramaSkillRule[]
  activeRuleCount: number
  files: string[]
  hasUndo: boolean
  hasBaselineDiff?: boolean
  revisionHash?: string
  lastModifiedAt?: string | null
  recentChangedFiles?: string[]
  baselineChangedFiles?: string[]
}

export interface DramaSkillFileDetail {
  path: string
  content: string
  previousContent: string
  baselineContent: string
  hasRecentDiff: boolean
  hasBaselineDiff: boolean
  lastModifiedAt: string | null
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

export function friendlySkillFileLabel(relPath: string): string {
  if (relPath === 'TUNING.md') return '置顶调优要求'
  if (relPath === 'SKILL.md') return '核心规则全文'
  const clean = relPath.replace(/^references\//u, '').replace(/^custom\//u, '')
  return clean.replace(/\.md$/iu, '')
}

let cachedOverviewSnapshot: DramaSkillsOverview | null = null

export function getCachedDramaSkillsOverview(): DramaSkillsOverview | null {
  return cachedOverviewSnapshot
}

export function setCachedDramaSkillsOverview(next: DramaSkillsOverview | null): void {
  cachedOverviewSnapshot = next
}

export async function fetchDramaSkillsOverview() {
  const res = await api.get<DramaSkillsOverview>('/drama-skills')
  cachedOverviewSnapshot = res
  return res
}

export function fetchDramaSkillRevisions() {
  return api.get<{ revisions: Record<string, string> }>('/drama-skills/revisions')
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
  return api.get<DramaSkillFileDetail>(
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

export function resetDramaSkillBaselineApi(stage: DramaSkillStage, id: string) {
  return api.post<DramaSkillItem>(
    `/drama-skills/${encodeURIComponent(stage)}/${encodeURIComponent(id)}/reset-baseline`,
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

export interface DramaBridgeTokenStatus {
  username: string
  activeGroup: string | null
  activeCount: number
  latestPrefix: string | null
  defaultGroupId: string | null
  createdAt: string | null
  lastUsedAt: string | null
}

export function fetchDramaBridgeTokenStatusApi() {
  return api.get<DramaBridgeTokenStatus>('/drama-skills/bridge/token-status')
}

export function rotateDramaBridgePersonalTokenApi(revokeExisting = false) {
  return api.post<{
    token: string
    tokenPrefix: string
    expiresAt: string
    username: string
    defaultGroupId: string | null
  }>('/drama-skills/bridge/token-rotate', { revokeExisting })
}

export function issueDramaBridgeBindCodeApi() {
  return api.post<{
    code: string
    expiresAt: string
    ttlSeconds: number
  }>('/drama-skills/bridge/bind-code', {})
}

export {
  buildDramaSkillRunPrompt,
  buildDramaSuiteRunPrompt,
  buildInstallPushSkillPrompt,
  buildQuickConnectWorkspacePrompt,
  type DramaWorkspaceMode,
} from '~/utils/dramaSkillPrompts'

export async function copyQuickConnectWorkspacePrompt(): Promise<void> {
  const origin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'https://shuiqing.tech'
  const issued = await issueDramaBridgeBindCodeApi().catch(() => null)
  const { buildQuickConnectWorkspacePrompt: buildPrompt } = await import('~/utils/dramaSkillPrompts')
  const text = buildPrompt({ serverOrigin: origin, bindCode: issued?.code })
  await navigator.clipboard.writeText(text)
}

export async function copyInstallPushSkillPrompt(): Promise<void> {
  const origin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'https://shuiqing.tech'
  const issued = await issueDramaBridgeBindCodeApi()
  const { buildInstallPushSkillPrompt: buildPrompt } = await import('~/utils/dramaSkillPrompts')
  const text = buildPrompt({ serverOrigin: origin, bindCode: issued.code })
  await navigator.clipboard.writeText(text)
}

export async function downloadDramaPushSkillZipApi(embedToken = false): Promise<void> {
  const qs = embedToken ? '?embedToken=1' : ''
  const resp = await fetch(`/api/v1/drama-skills/push-skill/download${qs}`, {
    method: 'GET',
    headers: { ...activeGroupHeaders() },
  })
  if (!resp.ok) {
    const payload = await resp.json().catch(() => null)
    throw new Error(apiErrorMessage(payload, resp.status))
  }
  const blob = await resp.blob()
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = embedToken ? 'drama-plus-push-ready.zip' : 'drama-plus-push.zip'
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}
