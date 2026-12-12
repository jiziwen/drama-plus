<template>
  <div
    class="sv-tpl-root"
    :class="{ 'is-dragging': dragging }"
    @dragover.prevent="dragging = true"
    @dragleave.self="dragging = false"
    @drop.prevent="onDropFile"
  >
    <div class="sv-tpl-layout">
      <aside class="sv-tpl-sidebar" aria-label="资产提取模板列表">
        <div class="sv-tpl-sidebar-actions">
          <button type="button" class="btn btn-primary btn-sm" :disabled="saving" @click="startCreate()">
            <Plus :size="14" aria-hidden="true" />
            新建模板
          </button>
          <button type="button" class="btn btn-sm" :disabled="saving" @click="triggerFileImport(true)">
            <Upload :size="14" aria-hidden="true" />
            导入文件
          </button>
          <input
            ref="fileInput"
            type="file"
            accept=".txt,.md,text/plain,text/markdown"
            class="sv-tpl-file-input"
            @change="onFileSelected"
          />
        </div>

        <div class="sv-tpl-group">
          <div class="sv-tpl-group-title">自定义提取模板（{{ templates.length }}）</div>
          <div v-if="templates.length" class="sv-tpl-list" role="listbox" aria-label="自定义资产提取模板">
            <button
              v-for="tpl in templates"
              :key="tpl.id"
              type="button"
              class="sv-tpl-item"
              :class="{ active: selectedKey === tpl.id }"
              :aria-selected="selectedKey === tpl.id"
              @click="selectTemplate(tpl.id)"
            >
              <div class="sv-tpl-item-head">
                <strong :title="tpl.name">{{ tpl.name }}</strong>
                <span v-if="activeMode === toCustomAssetExtractionMode(tpl.id)" class="sv-tpl-badge">使用中</span>
              </div>
              <small>{{ tpl.content.length.toLocaleString() }} 字 · {{ formatDate(tpl.updatedAt) }}</small>
            </button>
          </div>
          <p v-else class="sv-tpl-empty">
            还没有自定义资产提取模板。点击上方「新建模板」或直接拖入 `.txt` / `.md` 文件。
          </p>
        </div>

        <div class="sv-tpl-group">
          <div class="sv-tpl-group-title">内置模板（只读）</div>
          <div class="sv-tpl-list">
            <button
              type="button"
              class="sv-tpl-item is-builtin"
              :class="{ active: selectedKey === 'builtin' }"
              @click="selectBuiltin"
            >
              <div class="sv-tpl-item-head">
                <strong>内置标准资产提取</strong>
                <span v-if="activeMode === 'builtin'" class="sv-tpl-badge">使用中</span>
              </div>
              <small>人物三视图、场景左一右二三宫格、道具/生物白底单体与角色音色规范</small>
            </button>
          </div>
        </div>
      </aside>

      <section class="sv-tpl-editor" aria-label="资产提取模板编辑区">
        <template v-if="selectedKey === 'builtin'">
          <div class="sv-tpl-builtin-card">
            <h3>内置标准资产提取模板</h3>
            <p>
              使用内置 <code>资产提取.md</code> 规范逐场提取人物、场景、道具与生物，自动补齐角色正脸特写＋服装三视图＋细节特写、场景 16:9 左一右二三宫格无字空镜、道具/生物纯白底单体构图以及角色/生物试音标签。
              适用于希望保持标准设定图规范的常规短剧项目。
            </p>
            <div class="sv-tpl-builtin-actions">
              <button
                v-if="activeMode !== 'builtin'"
                type="button"
                class="btn btn-primary btn-sm"
                @click="useBuiltin"
              >
                切换为内置模板
              </button>
              <button type="button" class="btn btn-sm" @click="startCreate()">
                <Plus :size="14" aria-hidden="true" />
                新建自定义提取模板
              </button>
            </div>
          </div>
        </template>

        <template v-else>
          <div class="sv-tpl-notice" role="note">
            自定义资产提取模板对<strong>单集提取、批量并发提取及分镜前自动提取</strong>统一生效。系统仅保留 JSON 结构、增量复用、原文证据与音色字段协议，其余提取范围、命名规则与 <code>imagePrompt</code> 写法均以本模板为准，且不会强制追加内置三视图/三宫格前后缀。
          </div>

          <div class="sv-tpl-fields">
            <label class="sv-tpl-field">
              <span>提取模板名称 <em>*</em></span>
              <input
                ref="nameInput"
                v-model="draftName"
                type="text"
                class="input"
                maxlength="80"
                placeholder="例如：国漫全身定妆照提取版"
                :disabled="saving"
              />
            </label>
            <label class="sv-tpl-field">
              <span>简介说明（可选）</span>
              <input
                v-model="draftDescription"
                type="text"
                class="input"
                maxlength="300"
                placeholder="例如：单张全身定妆照、场景单视点氛围图、保留剧本原名"
                :disabled="saving"
              />
            </label>
            <div class="sv-tpl-content-field">
              <div class="sv-tpl-content-head">
                <label :for="contentId">资产提取提示词正文 <em>*</em></label>
                <div class="sv-tpl-content-tools">
                  <span class="sv-tpl-count">{{ draftContent.length.toLocaleString() }} / 120,000 字</span>
                  <button type="button" class="btn btn-ghost btn-sm" :disabled="saving" @click="triggerFileImport(false)">
                    <Upload :size="13" aria-hidden="true" />
                    从文件填充
                  </button>
                  <button
                    v-if="draftContent.trim()"
                    type="button"
                    class="btn btn-ghost btn-sm"
                    :disabled="saving"
                    @click="exportDraft"
                  >
                    <Download :size="13" aria-hidden="true" />
                    导出 .txt
                  </button>
                </div>
              </div>
              <textarea
                :id="contentId"
                v-model="draftContent"
                class="textarea sv-tpl-textarea"
                rows="14"
                maxlength="120000"
                placeholder="在此粘贴你的自定义资产提取提示词，或直接把 .txt / .md 文件拖进窗口…"
                :disabled="saving"
              />
            </div>
          </div>

          <p v-if="errorMessage" class="sv-tpl-error" role="alert">{{ errorMessage }}</p>

          <footer class="sv-tpl-footer">
            <div class="sv-tpl-footer-left">
              <template v-if="editingTemplate">
                <button
                  v-if="!confirmingDelete"
                  type="button"
                  class="btn btn-ghost btn-sm sv-tpl-danger"
                  :disabled="saving"
                  @click="confirmingDelete = true"
                >
                  <Trash2 :size="13" aria-hidden="true" />
                  删除模板
                </button>
                <template v-else>
                  <span class="sv-tpl-confirm-copy">确认删除「{{ editingTemplate.name }}」？</span>
                  <button
                    type="button"
                    class="btn btn-sm sv-tpl-danger-solid"
                    :disabled="saving"
                    @click="confirmDelete"
                  >
                    确认删除
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost btn-sm"
                    :disabled="saving"
                    @click="confirmingDelete = false"
                  >
                    取消
                  </button>
                </template>
                <button
                  v-if="!confirmingDelete"
                  type="button"
                  class="btn btn-ghost btn-sm"
                  :disabled="saving"
                  @click="duplicateCurrent"
                >
                  <Copy :size="13" aria-hidden="true" />
                  复制副本
                </button>
              </template>
            </div>

            <div class="sv-tpl-footer-right">
              <button type="button" class="btn btn-sm" :disabled="saving || !canSave" @click="save(false)">
                {{ saving ? '保存中…' : editingTemplate ? '保存修改' : '仅保存' }}
              </button>
              <button type="button" class="btn btn-primary btn-sm" :disabled="saving || !canSave" @click="save(true)">
                {{ saving ? '保存中…' : '保存并使用' }}
              </button>
            </div>
          </footer>
        </template>
      </section>
    </div>

    <div v-if="dragging" class="sv-tpl-drop-mask" aria-hidden="true">
      <Upload :size="24" />
      <span>松开鼠标导入资产提取提示词文件（.txt / .md）</span>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, useId, watch } from 'vue'
import { Copy, Download, Plus, Trash2, Upload } from 'lucide-vue-next'
import {
  customAssetExtractionTemplateId,
  toCustomAssetExtractionMode,
  type ScriptVideoAssetExtractionMode,
  type ScriptVideoAssetExtractionTemplate,
} from '../../../backend/src/services/script-video-asset-extraction-mode'

const props = defineProps<{
  templates: readonly ScriptVideoAssetExtractionTemplate[]
  activeMode: ScriptVideoAssetExtractionMode
  createTemplate: (input: { name: string; description: string; content: string }) => Promise<ScriptVideoAssetExtractionTemplate>
  updateTemplate: (id: string, input: { name: string; description: string; content: string }) => Promise<ScriptVideoAssetExtractionTemplate>
  deleteTemplate: (id: string) => Promise<void>
}>()

const emit = defineEmits<{
  'select-mode': [mode: ScriptVideoAssetExtractionMode]
  close: []
}>()

const contentId = useId()
const fileInput = ref<HTMLInputElement>()
const nameInput = ref<HTMLInputElement>()
const importAsNew = ref(true)
const dragging = ref(false)
const saving = ref(false)
const errorMessage = ref('')
const confirmingDelete = ref(false)

const initialTemplateId = customAssetExtractionTemplateId(props.activeMode)
const selectedKey = ref<string>(
  initialTemplateId && props.templates.some(item => item.id === initialTemplateId)
    ? initialTemplateId
    : props.templates[0]?.id ?? 'builtin',
)

const draftName = ref('')
const draftDescription = ref('')
const draftContent = ref('')

const editingTemplate = computed(() =>
  props.templates.find(item => item.id === selectedKey.value),
)
const canSave = computed(() => Boolean(draftName.value.trim() && draftContent.value.trim()))

function loadDraftFromTemplate(tpl?: ScriptVideoAssetExtractionTemplate) {
  errorMessage.value = ''
  confirmingDelete.value = false
  if (tpl) {
    draftName.value = tpl.name
    draftDescription.value = tpl.description || ''
    draftContent.value = tpl.content
  } else {
    draftName.value = ''
    draftDescription.value = ''
    draftContent.value = ''
  }
}

watch(
  () => selectedKey.value,
  () => {
    if (selectedKey.value === '__new__') {
      loadDraftFromTemplate(undefined)
      return
    }
    const found = props.templates.find(item => item.id === selectedKey.value)
    if (found) loadDraftFromTemplate(found)
  },
  { immediate: true },
)

function selectTemplate(id: string) {
  selectedKey.value = id
}

function selectBuiltin() {
  errorMessage.value = ''
  confirmingDelete.value = false
  selectedKey.value = 'builtin'
}

function useBuiltin() {
  emit('select-mode', 'builtin')
  emit('close')
}

async function startCreate(initial?: { name?: string; description?: string; content?: string }) {
  selectedKey.value = '__new__'
  errorMessage.value = ''
  confirmingDelete.value = false
  draftName.value = initial?.name ?? ''
  draftDescription.value = initial?.description ?? ''
  draftContent.value = initial?.content ?? ''
  await nextTick()
  nameInput.value?.focus()
}

function duplicateCurrent() {
  if (!editingTemplate.value) return
  void startCreate({
    name: `${editingTemplate.value.name}（副本）`.slice(0, 80),
    description: editingTemplate.value.description,
    content: editingTemplate.value.content,
  })
}

function triggerFileImport(asNew: boolean) {
  importAsNew.value = asNew
  if (fileInput.value) {
    fileInput.value.value = ''
    fileInput.value.click()
  }
}

async function ingestFile(file: File, asNew: boolean) {
  errorMessage.value = ''
  if (file.size > 512 * 1024) {
    errorMessage.value = '文件过大，请导入 512 KB 以内的 .txt 或 .md 提示词文件。'
    return
  }
  const text = (await file.text()).replace(/\r\n?/gu, '\n').trim()
  if (!text) {
    errorMessage.value = '所选文件内容为空。'
    return
  }
  if (text.length > 120_000) {
    errorMessage.value = '提示词正文超过 120,000 字上限，请精简后再导入。'
    return
  }
  const baseName = file.name.replace(/\.(?:txt|md|markdown)$/iu, '').trim().slice(0, 80)
  if (asNew || selectedKey.value === 'builtin') {
    await startCreate({
      name: baseName || '自定义资产提取模板',
      description: '',
      content: text,
    })
  } else {
    if (!draftName.value.trim() && baseName) draftName.value = baseName
    draftContent.value = text
  }
}

async function onFileSelected(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file) return
  await ingestFile(file, importAsNew.value)
}

async function onDropFile(event: DragEvent) {
  dragging.value = false
  const file = event.dataTransfer?.files?.[0]
  if (!file) return
  await ingestFile(file, selectedKey.value !== '__new__' && !editingTemplate.value)
}

function exportDraft() {
  const filename = `${(draftName.value.trim() || '自定义资产提取模板').replace(/[\\/:*?"<>|]/gu, '_')}.txt`
  const blob = new Blob([draftContent.value], { type: 'text/plain;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

async function save(selectAfterSave: boolean) {
  if (!canSave.value || saving.value) return
  saving.value = true
  errorMessage.value = ''
  try {
    const payload = {
      name: draftName.value.trim(),
      description: draftDescription.value.trim(),
      content: draftContent.value.trim(),
    }
    const saved = editingTemplate.value
      ? await props.updateTemplate(editingTemplate.value.id, payload)
      : await props.createTemplate(payload)
    selectedKey.value = saved.id
    loadDraftFromTemplate(saved)
    if (selectAfterSave) {
      emit('select-mode', toCustomAssetExtractionMode(saved.id))
      emit('close')
    }
  } catch (error: any) {
    errorMessage.value = error?.message || '保存资产提取模板失败，请重试。'
  } finally {
    saving.value = false
  }
}

async function confirmDelete() {
  if (!editingTemplate.value || saving.value) return
  const targetId = editingTemplate.value.id
  saving.value = true
  errorMessage.value = ''
  try {
    await props.deleteTemplate(targetId)
    confirmingDelete.value = false
    const next = props.templates.find(item => item.id !== targetId)
    selectedKey.value = next ? next.id : 'builtin'
  } catch (error: any) {
    errorMessage.value = error?.message || '删除资产提取模板失败，请重试。'
  } finally {
    saving.value = false
  }
}

function formatDate(iso: string) {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return `${date.getMonth() + 1}/${date.getDate()} ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
</script>

<style scoped>
.sv-tpl-root {
  position: relative;
  display: flex;
  flex-direction: column;
  min-height: 520px;
  max-height: 76vh;
  overflow: hidden;
}
.sv-tpl-layout {
  display: grid;
  grid-template-columns: 240px minmax(0, 1fr);
  min-height: 0;
  flex: 1;
}
.sv-tpl-sidebar {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 14px;
  border-right: 1px solid var(--border);
  background: var(--surface-raised, var(--bg-1));
  overflow-y: auto;
}
.sv-tpl-sidebar-actions {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
}
.sv-tpl-file-input { display: none; }
.sv-tpl-group {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sv-tpl-group-title {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-3);
  letter-spacing: 0.03em;
}
.sv-tpl-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.sv-tpl-item {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface-input, var(--bg-2));
  color: var(--text-1);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.sv-tpl-item:hover { border-color: var(--border-strong, var(--accent)); }
.sv-tpl-item.active {
  border-color: var(--accent);
  background: var(--accent-bg);
}
.sv-tpl-item-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
}
.sv-tpl-item-head strong {
  font-size: 13px;
  font-weight: 600;
  color: var(--text-0);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sv-tpl-item small {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.4;
}
.sv-tpl-badge {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--accent);
  color: var(--accent-fg, #071418);
  font-size: 10px;
  font-weight: 700;
}
.sv-tpl-empty {
  margin: 4px 0 0;
  padding: 10px;
  border: 1px dashed var(--border);
  border-radius: 7px;
  font-size: 12px;
  line-height: 1.6;
  color: var(--text-3);
}
.sv-tpl-editor {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  min-height: 0;
  overflow-y: auto;
}
.sv-tpl-notice {
  padding: 9px 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface-raised, var(--bg-2));
  color: var(--text-2);
  font-size: 12px;
  line-height: 1.6;
}
.sv-tpl-notice code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--accent-bg);
  color: var(--accent-text, var(--accent));
  font-size: 11px;
}
.sv-tpl-fields {
  display: flex;
  flex-direction: column;
  gap: 10px;
  flex: 1;
  min-height: 0;
}
.sv-tpl-field {
  display: grid;
  gap: 5px;
  font-size: 12px;
  color: var(--text-2);
}
.sv-tpl-field em, .sv-tpl-content-head em {
  color: var(--danger);
  font-style: normal;
}
.sv-tpl-content-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  flex: 1;
  min-height: 240px;
}
.sv-tpl-content-head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12px;
  color: var(--text-2);
}
.sv-tpl-content-tools {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.sv-tpl-count {
  font-size: 11px;
  color: var(--text-3);
}
.sv-tpl-textarea {
  flex: 1;
  min-height: 240px;
  resize: vertical;
  font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
  font-size: 12.5px;
  line-height: 1.65;
}
.sv-tpl-error {
  margin: 0;
  color: var(--danger);
  font-size: 12px;
}
.sv-tpl-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.sv-tpl-footer-left, .sv-tpl-footer-right {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}
.sv-tpl-danger { color: var(--danger); }
.sv-tpl-danger-solid {
  border-color: var(--danger);
  background: var(--danger);
  color: #fff;
}
.sv-tpl-confirm-copy {
  font-size: 12px;
  color: var(--danger);
}
.sv-tpl-builtin-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 18px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface-raised, var(--bg-2));
}
.sv-tpl-builtin-card h3 {
  margin: 0;
  font-size: 15px;
  color: var(--text-0);
}
.sv-tpl-builtin-card p {
  margin: 0;
  font-size: 13px;
  line-height: 1.7;
  color: var(--text-2);
}
.sv-tpl-builtin-card code {
  padding: 1px 5px;
  border-radius: 4px;
  background: var(--accent-bg);
  color: var(--accent-text, var(--accent));
  font-size: 12px;
}
.sv-tpl-builtin-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}
.sv-tpl-drop-mask {
  position: absolute;
  inset: 8px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 8px;
  border: 2px dashed var(--accent);
  border-radius: 10px;
  background: rgba(9, 17, 24, 0.86);
  color: var(--accent-text, var(--accent));
  font-size: 14px;
  font-weight: 600;
  pointer-events: none;
}
@media (max-width: 760px) {
  .sv-tpl-layout { grid-template-columns: 1fr; }
  .sv-tpl-sidebar {
    max-height: 190px;
    border-right: none;
    border-bottom: 1px solid var(--border);
  }
}
</style>
