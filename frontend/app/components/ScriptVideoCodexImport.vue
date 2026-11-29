<template>
  <div class="package-import">
    <div class="package-import-body">
      <template v-if="!committed">
        <section class="target-choice" aria-label="导入目标">
          <h3>导入分集到当前项目</h3>
          <div v-if="projectId" class="package-option import-target">
              <FolderOpen :size="17" class="package-option-icon" aria-hidden="true" />
              <span class="package-option-copy"><strong>{{ projectTitle }}</strong><small>先核对重复资产、复用已有版本，再新增或更新包中的分集。确认导入后统一保存。</small></span>
          </div>
          <p v-else role="status">请先打开要接收分集的项目，再导入制作包。</p>
        </section>
        <section class="file-field" :aria-labelledby="fileHeadingId">
          <div class="file-heading">
            <h3 :id="fileHeadingId">制作包文件</h3>
            <span class="file-count" role="status">{{ files.length ? `已选 ${files.length} 个文件` : '尚未选择文件' }}</span>
          </div>
          <button ref="fileTrigger" type="button" class="file-picker" :disabled="working"
            :aria-labelledby="filePickerLabelId" :aria-describedby="fileHelpId" @click="chooseFiles">
            <span class="file-picker-icon"><FileUp :size="19" aria-hidden="true" /></span>
            <span class="file-picker-copy">
              <strong :id="filePickerLabelId">{{ files.length ? '继续添加制作包' : '选择制作包' }}</strong>
              <small :id="fileHelpId">选择包含资产和分镜的 ZIP，也可多选 JSON 文件。</small>
            </span>
          </button>
          <input ref="fileInput" class="file-input" type="file" accept=".zip,application/zip,application/json,.json" multiple hidden
            :disabled="working" @change="addFiles" />
          <ul v-if="files.length" class="file-list" aria-label="已选制作包文件">
            <li v-for="(file, index) in files" :key="index">
              <FileJson :size="15" class="file-list-icon" aria-hidden="true" />
              <span>{{ file.name }}</span>
              <button type="button" class="btn btn-ghost file-remove" :disabled="working" :aria-label="'移除 ' + file.name"
                :title="'移除 ' + file.name" @click="removeFile(index)"><X :size="15" aria-hidden="true" /></button>
            </li>
          </ul>
        </section>
        <template v-if="report">
          <section aria-label="预检差异">
            <h3>导入变更</h3>
            <p role="status">
              将导入《{{ report.targetProjectTitle }}》，已核对 {{ report.changes.length }} 项。
              <template v-if="needsPreview && !working">请重新预检以更新结果。</template>
              <template v-else-if="!needsPreview && !report.canCommit">{{ pendingConflictCount }} 项冲突待处理，{{ blockingIssueCount }} 项需修正。</template>
            </p>
            <p>资产：复用 {{ assetChanges.reuse }} 项，新增 {{ assetChanges.add }} 项，合并重复 {{ assetChanges.merge }} 组。</p>
            <details v-if="report.changes.length">
              <summary>查看变更明细</summary>
              <ul><li v-for="change in report.changes" :key="change.key">
                {{ actionLabels[change.action] }}{{ kindLabels[change.kind] }} · {{ change.label }}
              </li></ul>
            </details>
          </section>
          <section v-if="report.conflicts.length" aria-label="导入冲突">
            <h3>冲突处理</h3>
            <fieldset v-for="item in report.conflicts" :key="item.key" class="conflict" :disabled="working">
              <legend>{{ item.label }}</legend>
              <p>{{ item.message }}</p>
              <details v-if="'localValue' in item || 'incomingValue' in item" class="conflict-values">
                <summary>比较字段内容</summary>
                <dl><dt>小李当前值</dt><dd>{{ formatValue(item.localValue) }}</dd>
                  <dt>制作包中的值</dt><dd>{{ formatValue(item.incomingValue) }}</dd></dl>
              </details>
              <div class="package-options conflict-options">
                <label class="package-option"><input v-model="decisions[item.key]" class="package-radio" type="radio" :name="item.key" value="keep" @change="markDecisionsChanged" />保留小李中的内容</label>
                <label class="package-option"><input v-model="decisions[item.key]" class="package-radio" type="radio" :name="item.key" value="import" @change="markDecisionsChanged" />使用制作包中的内容</label>
              </div>
            </fieldset>
          </section>
          <section v-if="previewIssues.length" aria-label="预检问题">
            <h3>预检提示</h3>
            <ul><li v-for="(issue, index) in previewIssues" :key="index">
              <strong>{{ issue.severity === 'error' ? '需修正' : '提醒' }}</strong> · {{ issue.message }}
              <small v-if="issue.path">{{ issue.path }}</small>
            </li></ul>
          </section>
        </template>
      </template>
      <template v-else>
        <p role="status">制作包已导入，{{ committed.episodeIds.length }} 集已处理。</p>
      </template>
      <div v-if="errorMessage" class="import-error" role="alert">
        <p>{{ errorMessage }}</p>
        <ul v-if="errorIssues.length"><li v-for="(issue, index) in errorIssues" :key="index">
          {{ issue.message }} <small v-if="issue.path">{{ issue.path }}</small>
        </li></ul>
      </div>
    </div>
    <footer>
      <button type="button" class="btn" :disabled="working" @click="$emit('close')">关闭</button>
      <button v-if="committed" type="button" class="btn btn-primary" :disabled="working" @click="openResult">{{ working ? '正在打开…' : '打开导入结果' }}</button>
      <template v-else>
        <button v-if="!report || needsPreview || !report.canCommit" type="button" class="btn btn-primary" :disabled="!projectId || !files.length || working" @click="preview">
          {{ working ? '正在预检…' : report ? '重新预检' : '去重并预检' }}
        </button>
        <button v-else type="button" class="btn btn-primary" :disabled="working" @click="commit">
          {{ working ? '正在导入…' : '确认导入' }}
        </button>
      </template>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, shallowRef, useId, watch } from 'vue'
import { FileJson, FileUp, FolderOpen, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import { scriptVideoRequest, ScriptVideoRequestError } from '~/utils/scriptVideoClient'
import { readCodexImportPackages } from '~/utils/scriptVideoCodexImportFiles'
import type { ScriptVideoCodexImportPreview } from '../../../backend/src/services/script-video-codex-import'

type Decision = 'keep' | 'import'
type Change = ScriptVideoCodexImportPreview['changes'][number]
type Imported = { projectId: string; episodeIds: string[] }
const props = defineProps<{
  projectId: string
  projectTitle: string
  beforeRequest: (targetProjectId?: string) => Promise<void>
  afterImport: (projectId: string, episodeIds: string[]) => Promise<void>
}>()
const emit = defineEmits<{ committing: [value: boolean]; close: [] }>()
const targetProjectId = computed(() => props.projectId)
const fileHeadingId = useId()
const filePickerLabelId = useId()
const fileHelpId = useId()
const fileTrigger = ref<HTMLButtonElement>()
const fileInput = ref<HTMLInputElement>()
const files = shallowRef<File[]>([])
const report = shallowRef<ScriptVideoCodexImportPreview>()
const previewIssues = computed(() => (report.value?.issues ?? []).filter(isVisibleIssue)
  .sort((a, b) => Number(b.severity === 'error') - Number(a.severity === 'error')))
const blockingIssueCount = computed(() => previewIssues.value.filter(issue => issue.severity === 'error').length)
const pendingConflictCount = computed(() => report.value?.conflicts.filter(conflict => !conflict.decision).length ?? 0)
const committed = shallowRef<Imported>()
const working = ref(false)
const needsPreview = ref(false)
const errorMessage = ref('')
const errorIssues = shallowRef<NonNullable<ScriptVideoRequestError['issues']>>([])
const decisions = ref<Record<string, Decision>>({})
const kindLabels: Record<Change['kind'], string> = { asset: '资产', episode: '分集', storyboard: '分镜' }
const actionLabels: Record<Change['action'], string> = { add: '新增', update: '更新', reuse: '复用', keep: '保留', merge: '合并重复' }
const assetChanges = computed(() => {
  const changes = report.value?.changes.filter(change => change.kind === 'asset') ?? []
  return Object.fromEntries(['reuse', 'add', 'merge'].map(action => [action, changes.filter(change => change.action === action).length]))
})
let packages: unknown[] = []
const previewController = new AbortController()
onBeforeUnmount(() => previewController.abort())
watch(() => props.projectId, () => {
  if (!committed.value) resetReport()
})

function resetReport() {
  report.value = undefined
  needsPreview.value = false
  decisions.value = {}
  errorMessage.value = ''
  errorIssues.value = []
  packages = []
}
function markDecisionsChanged() {
  needsPreview.value = true
}
function formatValue(value: unknown) {
  if (value == null || value === '') return '（空）'
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}
function chooseFiles() {
  if (!working.value) fileInput.value?.click()
}
function addFiles(event: Event) {
  const input = event.target as HTMLInputElement
  if (input.files?.length) {
    files.value = [...files.value, ...Array.from(input.files)]
    resetReport()
  }
  input.value = ''
}
async function removeFile(index: number) {
  files.value = files.value.filter((_, i) => i !== index)
  resetReport()
  await nextTick()
  fileTrigger.value?.focus()
}
function isVisibleIssue(issue: { code: string }) {
  return issue.code !== 'IMAGE_PENDING' && issue.code !== 'VOICE_PENDING'
}
function showError(error: unknown, fallback: string) {
  errorMessage.value = error instanceof Error ? error.message : fallback
  errorIssues.value = error instanceof ScriptVideoRequestError ? (error.issues ?? []).filter(isVisibleIssue) : []
}
async function preview() {
  if (working.value || !files.value.length) return
  if (!props.projectId) { errorMessage.value = '请先打开要接收分集的项目。'; return }
  working.value = true
  errorMessage.value = ''
  errorIssues.value = []
  needsPreview.value = true
  const target = targetProjectId.value
  try {
    if (!packages.length) {
      const selected = await readCodexImportPackages(files.value)
      if (previewController.signal.aborted || target !== targetProjectId.value) return
      packages = selected
    }
    await props.beforeRequest(target)
    if (previewController.signal.aborted || target !== targetProjectId.value) return
    const result = await scriptVideoRequest<ScriptVideoCodexImportPreview>('/codex-import/preview', 'POST', {
      packages, targetProjectId: target, decisions: decisions.value,
    }, previewController.signal)
    if (target !== targetProjectId.value || previewController.signal.aborted) return
    report.value = result
    needsPreview.value = false
  } catch (error) {
    if (!previewController.signal.aborted) showError(error, '无法预检制作包')
  } finally { working.value = false }
}
async function openResult() {
  if (!committed.value || working.value) return
  working.value = true
  errorMessage.value = ''
  try { await props.afterImport(committed.value.projectId, committed.value.episodeIds) }
  catch (error) { showError(error, '制作包已导入，暂时无法打开项目') }
  finally { working.value = false }
}
async function commit() {
  if (!props.projectId || working.value || committed.value || needsPreview.value || !report.value?.canCommit) return
  working.value = true
  emit('committing', true)
  errorMessage.value = ''
  errorIssues.value = []
  try {
    await props.beforeRequest(report.value.targetProjectId)
    committed.value = await scriptVideoRequest<Imported>('/codex-import/commit', 'POST', {
      packages, targetProjectId: targetProjectId.value, decisions: decisions.value, confirmation: report.value.confirmation,
    })
    toast.success('制作包已导入')
  } catch (error) {
    needsPreview.value = true
    showError(error, '导入失败，请重新预检')
  } finally {
    emit('committing', false)
    working.value = false
  }
  if (committed.value) await openResult()
}
</script>

<style scoped>
.package-import { display: flex; flex-direction: column; min-height: 0; color: var(--text-0); }
.package-import-body { display: flex; flex-direction: column; gap: 16px; min-height: 0; overflow: auto; padding: 18px 26px; }
.package-import h3, .package-import legend { font-size: 14px; font-weight: 600; margin: 0 0 5px; }
.package-import p, .package-import ul { margin: 5px 0; }
.package-import ul { padding-left: 20px; }
.package-import li { overflow-wrap: anywhere; margin: 4px 0; }
.package-import summary { cursor: pointer; }
.package-import small { display: block; color: var(--text-2); overflow-wrap: anywhere; }
.target-choice { min-width: 0; border: 0; margin: 0; padding: 0; }
.package-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 8px; }
.package-option,
.file-picker {
  display: flex;
  align-items: center;
  min-width: 0;
  gap: 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
  color: var(--text-1);
  text-align: left;
  cursor: pointer;
}
.package-option { min-height: 56px; padding: 8px 11px; font-size: 12px; }
.import-target { cursor: default; }
.package-option:has(.package-radio:checked) { border-color: var(--accent); background: var(--accent-bg); }
.package-option:has(.package-radio:not(:disabled)):hover,
.file-picker:not(:disabled):hover { border-color: var(--accent); }
.package-option:has(.package-radio:focus-visible),
.file-picker:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.package-option:has(.package-radio:disabled),
.file-picker:disabled { cursor: not-allowed; opacity: .56; }
.package-radio {
  appearance: none;
  flex: none;
  width: 16px;
  height: 16px;
  border: 1px solid var(--border-strong, var(--border));
  border-radius: 50%;
  background: var(--surface-raised);
  color: var(--accent);
  cursor: inherit;
}
.package-radio:checked {
  border-color: currentColor;
  background: radial-gradient(circle, currentColor 0 3px, transparent 4px), var(--surface-raised);
}
.package-radio:focus-visible { outline: none; }
.package-option-icon, .file-list-icon { flex: none; color: var(--accent-text, var(--accent)); }
.package-option-copy, .file-picker-copy { min-width: 0; }
.package-option-copy strong, .file-picker-copy strong { display: block; color: var(--text-0); font-size: 13px; font-weight: 650; overflow-wrap: anywhere; }
.package-option-copy small, .file-picker-copy small { margin-top: 2px; font-size: 11px; line-height: 1.45; }
.conflict { min-width: 0; padding: 8px 12px; border: 1px solid var(--border); border-radius: var(--vp-corner-radius, 7px); margin: 8px 0 0; }
.conflict-options .package-option { min-height: 36px; }
.conflict-values { min-width: 0; margin-bottom: 8px; }
.conflict-values dl { margin: 6px 0; }
.conflict-values dt { margin-top: 6px; font-weight: 600; }
.conflict-values dd { margin: 2px 0; max-height: 9em; overflow: auto; white-space: pre-wrap; overflow-wrap: anywhere; }
.file-field { display: grid; gap: 8px; }
.file-heading { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 10px; }
.file-heading h3 { margin: 0; }
.file-count { font-size: 11px; color: var(--text-2); }
.file-picker { width: 100%; min-height: 65px; padding: 10px 12px; font: inherit; }
.file-picker-icon {
  display: grid;
  place-items: center;
  flex: none;
  width: 34px;
  height: 34px;
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--accent-bg);
  color: var(--accent-text, var(--accent));
}
.package-import .file-list { display: grid; gap: 5px; list-style: none; margin: 0; padding: 0; }
.package-import .file-list li {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 3px 6px 3px 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  color: var(--text-1);
  font-size: 12px;
}
.file-list .file-remove { justify-content: center; width: 30px; height: 30px; min-height: 30px; padding: 0; }
.import-error { color: var(--danger, #e98f8f); }
footer { display: flex; flex-shrink: 0; justify-content: flex-end; gap: 8px; border-top: 1px solid var(--border); padding: 12px 26px 18px; }
@media (max-width: 620px) {
  .package-import-body { padding: 14px; }
  .package-options { grid-template-columns: minmax(0, 1fr); }
  .file-list .file-remove { width: 36px; height: 36px; }
  footer { padding: 10px 14px 14px; }
}
@media (forced-colors: active) {
  .package-radio { appearance: auto; }
}
</style>
