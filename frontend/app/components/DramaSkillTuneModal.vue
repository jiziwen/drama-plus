<template>
  <Teleport to="body">
    <div v-if="open && skill" class="overlay" @click.self="emit('close')">
      <div
        class="dialog dt-modal"
        role="dialog"
        aria-modal="true"
        :aria-label="`调优 ${skill.displayName}`"
        @keydown.esc.stop.prevent="emit('close')"
      >
        <div class="dialog-head dt-head">
          <div>
            <div class="dialog-title dt-title-row">
              <span>调优 · {{ skill.displayName }}</span>
              <code class="dt-skill-id">{{ skill.id }}</code>
            </div>
            <div class="dialog-sub">手动添加或跟 Agy 聊天沉淀的规则均汇总于此（置顶生效，改文字失焦自动保存）。</div>
          </div>
          <div class="dt-head-actions">
            <button
              v-if="skill.hasUndo"
              type="button"
              class="btn btn-sm"
              :disabled="busy"
              @click="undoLast"
            >
              <RotateCcw :size="13" /> 撤回上次改动
            </button>
            <button
              v-if="canDelete"
              type="button"
              class="btn btn-sm btn-ghost dt-head-del"
              :disabled="busy"
              title="删除此 Skill"
              @click="confirmDeleteOpen = true"
            >
              <Trash2 :size="13" /> 删除
            </button>
            <button type="button" class="btn btn-sm btn-ghost" @click="emit('close')">
              <X :size="15" />
            </button>
          </div>
        </div>

        <div class="dialog-body dt-body">
          <div class="dt-add-row">
            <input
              v-model="newRuleText"
              type="text"
              class="input dt-add-input"
              maxlength="500"
              placeholder="输入一句新要求回车即存（或在 Agy 聊完让我自动写回此处）…"
              :disabled="busy"
              @keydown.enter.prevent="addRule"
            />
            <button type="button" class="btn btn-primary" :disabled="!newRuleText.trim() || busy" @click="addRule">
              <Plus :size="14" /> 添加
            </button>
          </div>

          <div v-if="!localRules.length" class="dt-empty">
            暂无额外调优要求。在上方输入一句即可永久记住，不会改动原包底层文档。
          </div>

          <div v-else class="dt-rule-list">
            <div v-for="(rule, idx) in localRules" :key="idx" class="dt-rule-item">
              <input
                type="checkbox"
                class="dt-checkbox"
                :checked="rule.enabled"
                :disabled="busy"
                @change="toggleRule(idx)"
              />
              <div class="dt-rule-main">
                <span v-if="rule.fromChat" class="dt-chat-tag">Agy 对话沉淀</span>
                <input
                  :value="rule.text"
                  type="text"
                  class="dt-inline-input"
                  :class="{ 'is-off': !rule.enabled }"
                  :disabled="busy"
                  @blur="editRule(idx, ($event.target as HTMLInputElement).value)"
                  @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
                />
              </div>
              <button
                type="button"
                class="btn btn-sm btn-ghost dt-del-btn"
                :disabled="busy"
                aria-label="删除此条调优规则"
                @click="removeRule(idx)"
              >
                <Trash2 :size="13" />
              </button>
            </div>
          </div>

          <details class="dt-advanced" @toggle="onAdvancedToggle">
            <summary>高级：编辑原包多文件文档 / 导出 .zip / 删除</summary>
            <div class="dt-advanced-body">
              <div class="dt-file-bar">
                <div class="dt-file-select">
                  <BaseSelect
                    v-model="selectedFile"
                    :options="fileOptions"
                    :searchable="fileOptions.length > 8"
                    aria-label="选择要编辑的 Skill 子文件"
                    @update:model-value="loadSubfile"
                  />
                </div>
                <button type="button" class="btn btn-sm" :disabled="busy" @click="createNewSubdoc">
                  <FilePlus2 :size="13" /> 新增子文档
                </button>
              </div>

              <textarea
                v-model="fileContent"
                rows="8"
                class="textarea mono dt-editor"
                :disabled="fileLoading || busy"
                placeholder="正在读取文档内容…"
              />

              <div class="dt-adv-foot">
                <div class="dt-adv-left">
                  <button type="button" class="btn btn-sm" :disabled="busy" @click="exportZip">
                    <Download :size="13" /> 导出 .zip
                  </button>
                  <button
                    v-if="canDelete"
                    type="button"
                    class="btn btn-sm btn-danger"
                    :disabled="busy"
                    @click="confirmDeleteOpen = true"
                  >
                    <Trash2 :size="13" /> 删除此 Skill
                  </button>
                </div>
                <button type="button" class="btn btn-sm btn-primary" :disabled="fileLoading || busy" @click="saveSubfile">
                  <Save :size="13" /> 保存文档
                </button>
              </div>
            </div>
          </details>
        </div>
      </div>
    </div>
  </Teleport>

  <ConfirmDialog
    :open="confirmDeleteOpen"
    title="确认删除此 Skill？"
    :message="skill ? `删除后将移除本地目录 ${skill.relDir}，此操作不可撤销。` : ''"
    :loading="deleting"
    @cancel="confirmDeleteOpen = false"
    @confirm="confirmDelete"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Download, FilePlus2, Plus, RotateCcw, Save, Trash2, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import BaseSelect from '~/components/BaseSelect.vue'
import ConfirmDialog from '~/components/ConfirmDialog.vue'
import { toastError } from '~/composables/useToast'
import {
  deleteDramaSkillApi,
  downloadDramaSkillZipApi,
  fetchDramaSkillSubfileApi,
  saveDramaSkillSubfileApi,
  undoDramaSkillApi,
  updateDramaSkillRulesApi,
  type DramaSkillItem,
  type DramaSkillRule,
} from '~/utils/dramaSkills'

const props = defineProps<{
  open: boolean
  skill: DramaSkillItem | null
  canDelete: boolean
}>()

const emit = defineEmits<{
  close: []
  updated: [item: DramaSkillItem]
  deleted: [id: string]
}>()

const newRuleText = ref('')
const localRules = ref<DramaSkillRule[]>([])
const selectedFile = ref('SKILL.md')
const fileContent = ref('')
const fileLoading = ref(false)
const busy = ref(false)
const confirmDeleteOpen = ref(false)
const deleting = ref(false)

const fileOptions = computed(() =>
  (props.skill?.files || ['SKILL.md']).map(f => ({ value: f, label: f })),
)

watch(() => [props.open, props.skill] as const, ([isOpen, sk]) => {
  if (!isOpen || !sk) return
  localRules.value = sk.rules.map(r => ({ ...r }))
  selectedFile.value = sk.files[0] || 'SKILL.md'
  fileContent.value = ''
}, { immediate: true })

async function persistRules(nextRules: DramaSkillRule[], successToast?: string) {
  if (!props.skill) return
  busy.value = true
  try {
    const updated = await updateDramaSkillRulesApi(props.skill.stage, props.skill.id, nextRules)
    localRules.value = updated.rules.map(r => ({ ...r }))
    emit('updated', updated)
    if (successToast) toast.success(successToast)
  } catch (err) {
    toastError(err, '保存调优规则失败')
  } finally {
    busy.value = false
  }
}

function addRule() {
  const clean = newRuleText.value.trim()
  if (!clean || busy.value) return
  const next = [{ text: clean, enabled: true, fromChat: false }, ...localRules.value]
  newRuleText.value = ''
  void persistRules(next, '已置顶保存，Agy 下一轮对话即刻生效')
}

function toggleRule(idx: number) {
  const next = localRules.value.map((r, i) => (i === idx ? { ...r, enabled: !r.enabled } : { ...r }))
  void persistRules(next)
}

function editRule(idx: number, nextText: string) {
  const clean = nextText.trim()
  const prev = localRules.value[idx]
  if (!prev || !clean || clean === prev.text) return
  const next = localRules.value.map((r, i) => (i === idx ? { ...r, text: clean } : { ...r }))
  void persistRules(next, '已更新该条规则')
}

function removeRule(idx: number) {
  const next = localRules.value.filter((_, i) => i !== idx)
  void persistRules(next)
}

function onAdvancedToggle(ev: Event) {
  const open = (ev.target as HTMLDetailsElement).open
  if (open && !fileContent.value) void loadSubfile(selectedFile.value)
}

async function loadSubfile(filePath: string | number) {
  if (!props.skill) return
  const target = String(filePath)
  selectedFile.value = target
  fileLoading.value = true
  try {
    const res = await fetchDramaSkillSubfileApi(props.skill.stage, props.skill.id, target)
    fileContent.value = res.content
  } catch (err) {
    toastError(err, '读取文档失败')
  } finally {
    fileLoading.value = false
  }
}

async function saveSubfile() {
  if (!props.skill) return
  busy.value = true
  try {
    const updated = await saveDramaSkillSubfileApi(props.skill.stage, props.skill.id, selectedFile.value, fileContent.value)
    localRules.value = updated.rules.map(r => ({ ...r }))
    emit('updated', updated)
    toast.success(`已保存 ${selectedFile.value}`)
  } catch (err) {
    toastError(err, '保存文档失败')
  } finally {
    busy.value = false
  }
}

async function createNewSubdoc() {
  if (!props.skill) return
  const nextName = `references/extra-${(props.skill.files.length || 1) + 1}.md`
  selectedFile.value = nextName
  fileContent.value = `# 补充参考规范（${props.skill.displayName}）\n\n`
  await saveSubfile()
}

async function undoLast() {
  if (!props.skill) return
  busy.value = true
  try {
    const updated = await undoDramaSkillApi(props.skill.stage, props.skill.id)
    localRules.value = updated.rules.map(r => ({ ...r }))
    emit('updated', updated)
    if (fileContent.value) void loadSubfile(selectedFile.value)
    toast.success('已撤回上次改动')
  } catch (err) {
    toastError(err, '撤回改动失败')
  } finally {
    busy.value = false
  }
}

async function exportZip() {
  if (!props.skill) return
  try {
    await downloadDramaSkillZipApi(props.skill.stage, props.skill.id)
    toast.success(`已导出 ${props.skill.id}.zip`)
  } catch (err) {
    toastError(err, '导出 .zip 失败')
  }
}

async function confirmDelete() {
  if (!props.skill) return
  deleting.value = true
  try {
    await deleteDramaSkillApi(props.skill.stage, props.skill.id)
    toast.success(`已删除「${props.skill.displayName}」`)
    confirmDeleteOpen.value = false
    emit('deleted', props.skill.id)
    emit('close')
  } catch (err) {
    toastError(err, '删除 Skill 失败')
  } finally {
    deleting.value = false
  }
}
</script>

<style scoped>
.dt-modal { width: 560px; max-width: calc(100vw - 32px); max-height: 88vh; display: flex; flex-direction: column; }
.dt-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dt-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.dt-skill-id { font-family: var(--font-mono, ui-monospace, SFMono-Regular, Menlo, monospace); font-size: 11.5px; font-weight: 500; padding: 1px 7px; border-radius: 6px; background: var(--surface-soft, var(--bg-1)); color: var(--text-2); border: 1px solid var(--border); }
.dt-head-actions { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.dt-head-del { color: var(--text-2); }
.dt-head-del:hover:not(:disabled) { color: var(--action-danger, #ef4444); background: var(--action-danger-bg, rgba(239, 68, 68, 0.12)); }
.dt-body { display: flex; flex-direction: column; gap: 12px; overflow-y: auto; }
.dt-add-row { display: flex; gap: 8px; }
.dt-add-input { flex: 1; min-width: 0; }
.dt-empty { padding: 16px; border-radius: 12px; border: 1px dashed var(--border); background: var(--surface-soft, var(--bg-1)); color: var(--text-3); font-size: 12px; text-align: center; }
.dt-rule-list { display: flex; flex-direction: column; gap: 8px; }
.dt-rule-item { display: flex; align-items: center; gap: 9px; padding: 8px 10px; border-radius: 11px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); }
.dt-checkbox { accent-color: var(--accent); cursor: pointer; flex-shrink: 0; }
.dt-rule-main { flex: 1; min-width: 0; display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.dt-chat-tag { font-size: 11px; padding: 1px 6px; border-radius: 6px; background: var(--accent-bg); color: var(--accent-text, var(--accent)); border: 1px solid var(--border); flex-shrink: 0; }
.dt-inline-input { flex: 1; min-width: 160px; border: 0; background: transparent; color: var(--text-0); font-size: 12.5px; padding: 2px 4px; border-radius: 6px; }
.dt-inline-input:focus { outline: 1px solid var(--accent); background: var(--surface-input, var(--bg-0)); }
.dt-inline-input.is-off { text-decoration: line-through; color: var(--text-3); }
.dt-del-btn { color: var(--text-3); flex-shrink: 0; }
.dt-advanced { border: 1px solid var(--border); border-radius: 12px; background: var(--surface-soft, var(--bg-1)); padding: 10px 12px; font-size: 12px; }
.dt-advanced summary { cursor: pointer; color: var(--text-2); font-weight: 600; user-select: none; }
.dt-advanced-body { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); display: flex; flex-direction: column; gap: 10px; }
.dt-file-bar { display: flex; align-items: center; gap: 8px; }
.dt-file-select { flex: 1; min-width: 0; }
.dt-editor { font-size: 12px; line-height: 1.55; }
.dt-adv-foot { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.dt-adv-left { display: flex; align-items: center; gap: 8px; }
</style>
