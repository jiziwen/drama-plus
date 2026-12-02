<template>
  <div class="script-import">
    <div class="script-import-body">
      <section class="si-target" aria-label="导入目标">
        <div class="si-target-card">
          <FileText :size="17" class="si-icon" aria-hidden="true" />
          <div class="si-target-copy">
            <strong>导入剧本到《{{ projectTitle }}》</strong>
            <small>支持单集或多集剧本；导入后可按集提取资产、直接生成正式分镜。</small>
          </div>
        </div>
      </section>

      <div class="si-mode-tabs" role="tablist" aria-label="剧本来源">
        <button
          type="button"
          role="tab"
          :aria-selected="inputMode === 'file'"
          :class="{ active: inputMode === 'file' }"
          :disabled="committing"
          @click="inputMode = 'file'"
        >
          <FileUp :size="14" aria-hidden="true" />文件 / 文件夹 / ZIP
        </button>
        <button
          type="button"
          role="tab"
          :aria-selected="inputMode === 'paste'"
          :class="{ active: inputMode === 'paste' }"
          :disabled="committing"
          @click="inputMode = 'paste'"
        >
          <ClipboardPaste :size="14" aria-hidden="true" />直接粘贴剧本
        </button>
      </div>

      <section v-if="inputMode === 'file'" class="si-dropzone" @dragover.prevent @drop.prevent="onDropFiles">
        <FileUp :size="22" class="si-icon" aria-hidden="true" />
        <strong>{{ reading ? '正在读取并识别分集…' : '拖入剧本文件、文件夹或 ZIP 压缩包' }}</strong>
        <small>支持 .txt、.md、.docx、多文件、整个文件夹和 .zip；单文件含多集标题或场次号会自动拆集。</small>
        <div class="si-file-actions">
          <button type="button" class="btn btn-sm" :disabled="reading || committing" @click="fileInput?.click()">
            <FileText :size="13" aria-hidden="true" />选择文件
          </button>
          <button type="button" class="btn btn-sm" :disabled="reading || committing" @click="folderInput?.click()">
            <FolderOpen :size="13" aria-hidden="true" />选择文件夹
          </button>
          <button type="button" class="btn btn-sm" :disabled="reading || committing" @click="zipInput?.click()">
            <Package :size="13" aria-hidden="true" />导入 ZIP
          </button>
          <button v-if="drafts.length" type="button" class="btn btn-ghost btn-sm" :disabled="reading || committing" @click="clearDrafts">
            清空列表
          </button>
        </div>
        <input
          ref="fileInput"
          type="file"
          accept=".txt,.md,.markdown,.docx,.zip,text/plain,text/markdown,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/zip"
          multiple
          hidden
          @change="onPickFiles"
        />
        <input
          ref="folderInput"
          type="file"
          webkitdirectory
          multiple
          hidden
          @change="onPickFiles"
        />
        <input
          ref="zipInput"
          type="file"
          accept=".zip,application/zip,application/x-zip-compressed"
          multiple
          hidden
          @change="onPickFiles"
        />
      </section>

      <section v-else class="si-paste">
        <div class="si-paste-row">
          <label class="si-paste-title">
            <span>默认标题（单集无集标题时使用）</span>
            <input v-model="pasteTitle" class="input" :disabled="committing" placeholder="例如：第 1 集 或 剧本名" />
          </label>
        </div>
        <textarea
          v-model="pasteText"
          class="textarea si-paste-textarea"
          rows="8"
          :disabled="committing"
          placeholder="粘贴单集剧本，或粘贴包含「第1集」「第2集」/「EP 1」「场次 1-01」的多集连续剧本…"
        />
        <div class="si-paste-foot">
          <small>{{ pasteText.trim().length }} 字 · 自动按集标题或场次号识别单集 / 多集</small>
          <button type="button" class="btn btn-sm" :disabled="!pasteText.trim() || committing" @click="parsePaste">
            识别并加入预览
          </button>
        </div>
      </section>

      <div v-if="errorMessage" class="si-error" role="alert">{{ errorMessage }}</div>

      <details v-if="warnings.length || skipped.length" class="si-notices">
        <summary>读取提示（{{ warnings.length + skipped.length }} 项）</summary>
        <ul v-if="warnings.length">
          <li v-for="(item, index) in warnings" :key="'w-' + index">{{ item }}</li>
        </ul>
        <p v-if="skipped.length" class="si-skipped">已跳过 {{ skipped.length }} 个非剧本或空文件：{{ skipped.slice(0, 8).join('、') }}<template v-if="skipped.length > 8"> 等</template></p>
      </details>

      <section v-if="drafts.length" class="si-preview" aria-label="识别到的分集">
        <div class="si-preview-head">
          <div>
            <h3>识别到 {{ drafts.length }} 集剧本</h3>
            <small>已选 {{ selectedDrafts.length }} 集 · 共 {{ totalCharacters }} 字<template v-if="sceneGrouped"> · 已按场次号自动合并跨章内容</template></small>
          </div>
          <div class="si-preview-tools">
            <button type="button" class="btn btn-ghost btn-sm" :disabled="committing" @click="toggleAll">
              {{ selectedDrafts.length === drafts.length ? '取消全选' : '全选' }}
            </button>
          </div>
        </div>

        <div class="si-strategy" role="radiogroup" aria-label="导入方式">
          <label class="si-strategy-option">
            <input v-model="strategy" type="radio" value="merge" :disabled="committing" />
            <span>
              <strong>智能匹配集号</strong>
              <small>同集号且无分镜的分集自动更新；已有分镜的分集受保护并新增为新集</small>
            </span>
          </label>
          <label class="si-strategy-option">
            <input v-model="strategy" type="radio" value="append" :disabled="committing" />
            <span>
              <strong>全部追加为新分集</strong>
              <small>按顺序顺延集号追加到项目末尾，不改动已有分集</small>
            </span>
          </label>
          <label v-if="canImportIntoCurrent" class="si-strategy-option">
            <input v-model="strategy" type="radio" value="current" :disabled="committing" />
            <span>
              <strong>写入当前分集（第 {{ currentEpisode?.number }} 集）</strong>
              <small>{{ currentEpisode?.hasStoryboard ? '仅更新剧本草稿，保留已有分镜，重新生成分镜时再覆盖' : '直接更新当前打开分集的剧本内容' }}</small>
            </span>
          </label>
        </div>

        <ul class="si-episode-list">
          <li v-for="(row, index) in plannedRows" :key="row.draft.key" class="si-episode-row" :class="{ unselected: !row.draft.selected }">
            <input
              v-model="row.draft.selected"
              type="checkbox"
              :disabled="committing"
              :aria-label="`选择 ${row.draft.title}`"
            />
            <label class="si-ep-number" aria-label="集号">
              <span>第</span>
              <input
                v-model.number="row.draft.number"
                type="number"
                min="1"
                max="9999"
                class="input"
                :disabled="committing || strategy === 'current'"
              />
              <span>集</span>
            </label>
            <div class="si-ep-main">
              <input
                v-model="row.draft.title"
                type="text"
                class="input si-ep-title"
                maxlength="200"
                :disabled="committing"
                aria-label="分集标题"
              />
              <div class="si-ep-meta">
                <span>{{ row.draft.episode.script.trim().length }} 字</span>
                <span v-if="row.draft.episode.expectedDuration">预计 {{ Math.round(row.draft.episode.expectedDuration) }} 秒</span>
                <span v-if="row.draft.episode.sourceChapters?.length">来源 {{ row.draft.episode.sourceChapters.length }} 处章节</span>
                <span v-else-if="row.draft.episode.sourcePath" :title="row.draft.episode.sourcePath">{{ row.draft.episode.sourcePath }}</span>
                <span v-if="row.plan" class="si-ep-badge" :class="row.plan.action === 'update' ? 'is-update' : 'is-create'">
                  {{ row.plan.targetLabel || (row.plan.action === 'update' ? '更新已有分集' : `新增为第 ${row.plan.number} 集`) }}
                </span>
              </div>
            </div>
            <button
              type="button"
              class="btn btn-ghost btn-sm si-ep-remove"
              :disabled="committing"
              :aria-label="`移除 ${row.draft.title}`"
              @click="removeDraft(index)"
            >
              <X :size="14" aria-hidden="true" />
            </button>
          </li>
        </ul>
      </section>
    </div>

    <footer>
      <label v-if="selectedDrafts.length" class="si-extract-check">
        <input v-model="extractAfterImport" type="checkbox" :disabled="committing" />
        <span>导入后立即提取所选分集资产</span>
      </label>
      <div class="si-footer-actions">
        <button type="button" class="btn" :disabled="committing" @click="$emit('close')">取消</button>
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!selectedPlan.length || committing || reading"
          @click="submit"
        >
          {{ committing ? '正在导入…' : `导入 ${selectedPlan.length} 集剧本` }}
        </button>
      </div>
    </footer>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { ClipboardPaste, FileText, FileUp, FolderOpen, Package, X } from 'lucide-vue-next'
import {
  parsePastedScript,
  planScriptImport,
  readScriptImportFiles,
  type ExistingScriptEpisode,
  type ImportedScriptEpisode,
  type PlannedScriptImportItem,
  type ScriptImportStrategy,
} from '~/utils/scriptVideoScriptImport'

type DraftItem = {
  key: string
  selected: boolean
  number: number | undefined
  title: string
  episode: ImportedScriptEpisode
}

const props = defineProps<{
  projectId: string
  projectTitle: string
  existingEpisodes: readonly ExistingScriptEpisode[]
  currentEpisodeId?: string
}>()

const emit = defineEmits<{
  close: []
  commit: [payload: { items: PlannedScriptImportItem[]; extractAfterImport: boolean }]
}>()

const inputMode = ref<'file' | 'paste'>('file')
const fileInput = ref<HTMLInputElement>()
const folderInput = ref<HTMLInputElement>()
const zipInput = ref<HTMLInputElement>()

const pasteTitle = ref('')
const pasteText = ref('')
const reading = ref(false)
const committing = ref(false)
const errorMessage = ref('')
const warnings = ref<string[]>([])
const skipped = ref<string[]>([])
const sceneGrouped = ref(false)
const drafts = ref<DraftItem[]>([])
const strategy = ref<ScriptImportStrategy>('merge')
const extractAfterImport = ref(false)
let nextDraftKey = 0

const currentEpisode = computed(() =>
  props.currentEpisodeId
    ? props.existingEpisodes.find(episode => episode.id === props.currentEpisodeId)
    : undefined,
)

const selectedDrafts = computed(() => drafts.value.filter(item => item.selected))
const canImportIntoCurrent = computed(() => !!currentEpisode.value && selectedDrafts.value.length === 1)

watch(canImportIntoCurrent, allowed => {
  if (!allowed && strategy.value === 'current') strategy.value = 'merge'
})

const selectedPlan = computed(() => {
  const chosen = selectedDrafts.value.map(item => ({
    ...item.episode,
    number: Number.isSafeInteger(item.number) && (item.number ?? 0) > 0 ? item.number : undefined,
    title: item.title.trim() || item.episode.title,
  }))
  return planScriptImport(chosen, props.existingEpisodes, strategy.value, props.currentEpisodeId)
})

const plannedRows = computed(() => {
  const byKey = new Map<string, PlannedScriptImportItem>()
  const chosen = selectedDrafts.value
  selectedPlan.value.forEach((plan, idx) => {
    const draft = chosen[idx]
    if (draft) byKey.set(draft.key, plan)
  })
  return drafts.value.map(draft => ({ draft, plan: byKey.get(draft.key) }))
})

const totalCharacters = computed(() =>
  selectedDrafts.value.reduce((sum, item) => sum + item.episode.script.trim().length, 0),
)

function appendEpisodes(items: ImportedScriptEpisode[]) {
  const baseNumber = Math.max(
    ...props.existingEpisodes.map(episode => episode.number),
    ...drafts.value.map(item => item.number ?? 0),
    0,
  )
  let fallback = baseNumber + 1
  for (const episode of items) {
    const number = episode.number ?? fallback++
    fallback = Math.max(fallback, number + 1)
    drafts.value.push({
      key: `draft-${++nextDraftKey}`,
      selected: true,
      number,
      title: episode.title,
      episode,
    })
  }
}

async function handleFiles(files: File[]) {
  if (!files.length || reading.value) return
  reading.value = true
  errorMessage.value = ''
  try {
    const result = await readScriptImportFiles(files)
    warnings.value = [...warnings.value, ...result.warnings]
    skipped.value = [...skipped.value, ...result.skipped]
    sceneGrouped.value = sceneGrouped.value || result.sceneGrouped
    if (!result.episodes.length) {
      errorMessage.value = result.warnings[0] || '未读取到有效的剧本内容，请检查文件格式（支持 .txt / .md / .docx / .zip）。'
      return
    }
    appendEpisodes(result.episodes)
  } catch (error) {
    errorMessage.value = error instanceof Error ? error.message : '读取剧本文件失败'
  } finally {
    reading.value = false
  }
}

function onPickFiles(event: Event) {
  const input = event.target as HTMLInputElement
  const files = Array.from(input.files || [])
  input.value = ''
  void handleFiles(files)
}

function onDropFiles(event: DragEvent) {
  const files = Array.from(event.dataTransfer?.files || [])
  void handleFiles(files)
}

function parsePaste() {
  errorMessage.value = ''
  const result = parsePastedScript(pasteText.value, pasteTitle.value.trim() || '未命名剧本')
  if (!result.episodes.length) {
    errorMessage.value = '请先粘贴非空的剧本内容。'
    return
  }
  warnings.value = [...warnings.value, ...result.warnings]
  sceneGrouped.value = sceneGrouped.value || result.sceneGrouped
  appendEpisodes(result.episodes)
  pasteText.value = ''
  pasteTitle.value = ''
}

function removeDraft(index: number) {
  drafts.value.splice(index, 1)
}

function clearDrafts() {
  drafts.value = []
  warnings.value = []
  skipped.value = []
  sceneGrouped.value = false
  errorMessage.value = ''
}

function toggleAll() {
  const selectAll = selectedDrafts.value.length !== drafts.value.length
  for (const item of drafts.value) item.selected = selectAll
}

function submit() {
  if (!selectedPlan.value.length || committing.value) return
  committing.value = true
  emit('commit', {
    items: selectedPlan.value,
    extractAfterImport: extractAfterImport.value,
  })
}

defineExpose({
  finishCommit() {
    committing.value = false
  },
})
</script>

<style scoped>
.script-import { display: flex; flex-direction: column; min-height: 0; color: var(--text-0); }
.script-import-body { display: flex; flex-direction: column; gap: 14px; min-height: 0; overflow: auto; padding: 18px 24px; }
.si-target-card {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
}
.si-icon { flex: none; color: var(--accent-text, var(--accent)); }
.si-target-copy strong { display: block; font-size: 13px; font-weight: 650; }
.si-target-copy small { display: block; margin-top: 2px; font-size: 11px; color: var(--text-2); }

.si-mode-tabs { display: flex; gap: 6px; }
.si-mode-tabs button {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 6px 12px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
  color: var(--text-1);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.si-mode-tabs button.active {
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--text-0);
  font-weight: 600;
}

.si-dropzone {
  display: flex;
  flex-direction: column;
  align-items: center;
  text-align: center;
  gap: 6px;
  padding: 18px 16px;
  border: 1px dashed var(--border-strong, var(--border));
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
}
.si-dropzone strong { font-size: 13px; }
.si-dropzone small { font-size: 11px; color: var(--text-2); max-width: 480px; line-height: 1.5; }
.si-file-actions { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; margin-top: 6px; }

.si-paste { display: flex; flex-direction: column; gap: 8px; }
.si-paste-title { display: grid; gap: 4px; font-size: 12px; color: var(--text-2); }
.si-paste-textarea { min-height: 160px; font-size: 12px; line-height: 1.6; resize: vertical; }
.si-paste-foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
.si-paste-foot small { font-size: 11px; color: var(--text-2); }

.si-error { padding: 8px 12px; border-radius: var(--vp-corner-radius, 7px); background: color-mix(in srgb, var(--danger, #e05252) 12%, transparent); color: var(--danger, #e05252); font-size: 12px; }
.si-notices { font-size: 12px; color: var(--text-2); }
.si-notices summary { cursor: pointer; }
.si-notices ul { margin: 6px 0; padding-left: 18px; }
.si-skipped { margin: 4px 0; font-size: 11px; }

.si-preview { display: flex; flex-direction: column; gap: 10px; }
.si-preview-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.si-preview-head h3 { margin: 0; font-size: 14px; font-weight: 650; }
.si-preview-head small { display: block; margin-top: 2px; font-size: 11px; color: var(--text-2); }

.si-strategy { display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 8px; }
.si-strategy-option {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
  cursor: pointer;
}
.si-strategy-option:has(input:checked) { border-color: var(--accent); background: var(--accent-bg); }
.si-strategy-option strong { display: block; font-size: 12px; }
.si-strategy-option small { display: block; margin-top: 2px; font-size: 11px; color: var(--text-2); line-height: 1.4; }

.si-episode-list { display: grid; gap: 6px; list-style: none; margin: 0; padding: 0; max-height: 280px; overflow: auto; }
.si-episode-row {
  display: grid;
  grid-template-columns: auto auto minmax(0, 1fr) auto;
  align-items: center;
  gap: 8px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-raised, var(--bg-surface));
}
.si-episode-row.unselected { opacity: 0.55; }
.si-ep-number { display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--text-2); }
.si-ep-number input { width: 56px; padding: 3px 6px; text-align: center; font-size: 12px; }
.si-ep-main { min-width: 0; display: grid; gap: 4px; }
.si-ep-title { padding: 4px 8px; font-size: 12px; }
.si-ep-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 10px; font-size: 11px; color: var(--text-2); }
.si-ep-badge {
  padding: 1px 6px;
  border-radius: 999px;
  font-size: 11px;
  background: var(--accent-bg);
  color: var(--accent-text, var(--accent));
}
.si-ep-badge.is-update { background: color-mix(in srgb, var(--accent) 16%, transparent); }
.si-ep-remove { width: 28px; height: 28px; padding: 0; justify-content: center; }

footer {
  display: flex;
  flex-shrink: 0;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  border-top: 1px solid var(--border);
  padding: 12px 24px 16px;
}
.si-extract-check { display: inline-flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-1); cursor: pointer; }
.si-footer-actions { display: flex; align-items: center; gap: 8px; margin-left: auto; }
@media (max-width: 620px) {
  .script-import-body { padding: 14px; }
  .si-episode-row { grid-template-columns: auto minmax(0, 1fr) auto; }
  .si-ep-number { grid-column: 2; }
  footer { padding: 10px 14px 14px; }
}
</style>
