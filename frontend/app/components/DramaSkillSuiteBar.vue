<template>
  <section class="card dsb-card">
    <!-- 第一行：本剧全局画风定调（页面级必选，未选禁止执行任何单步或整套处理） -->
    <div class="dsb-style-row" :class="{ 'is-attention': styleAttention }">
      <div class="dsb-style-left">
        <span class="dsb-label">
          <Palette :size="14" /> 本剧画风定调：
        </span>
        <div class="dsb-style-select">
          <BaseSelect
            :model-value="selectedStyleName"
            :options="styleSelectOptions"
            :searchable="styleSelectOptions.length > 7"
            placeholder="请先选择本剧画风定调（必选，未选不可执行）…"
            aria-label="选择本剧画风定调"
            @update:model-value="val => emit('update:selectedStyleName', String(val || ''))"
          />
        </div>
        <span v-if="!hasValidSelectedStyle" class="dsb-badge is-warn">
          必选 · 未选不放行
        </span>
        <span v-else class="dsb-badge is-ok" :title="activeStyleDesc">
          三步统一锁定
        </span>
        <button
          type="button"
          class="btn btn-sm btn-ghost dsb-settings-btn"
          title="打开全局风格预设管理"
          @click="openSettings('styles')"
        >
          <SlidersHorizontal :size="13" /> 风格设置
        </button>
      </div>

      <button
        type="button"
        class="btn btn-sm btn-primary dsb-run"
        :disabled="!canRunSuite"
        @click="emit('open-suite-run')"
      >
        <Sparkles :size="13" /> 复制整套预设指令
      </button>
    </div>

    <!-- 第二行：整套三步 Skill 组合预设（支持一键选整套或下方跨列自由混搭） -->
    <div class="dsb-suite-row">
      <span class="dsb-label">
        <Layers :size="14" /> 整套预设：
      </span>
      <div class="dsb-pills">
        <div
          v-for="suite in suites"
          :key="suite.id"
          class="dsb-pill"
          :class="{ 'is-active': activeSuiteId === suite.id }"
          :title="suite.description"
          @click="emit('apply-suite', suite)"
        >
          <span>{{ suite.name }}</span>
          <button
            type="button"
            class="dsb-del"
            :title="`移除预设「${suite.name}」`"
            :aria-label="`移除预设 ${suite.name}`"
            @click.stop="pendingDeleteSuite = suite"
          >
            <X :size="11" />
          </button>
        </div>

        <span v-if="!activeSuiteId && hasCompleteSelection" class="dsb-mix-hint">
          当前：自由混搭组合
        </span>

        <button
          v-if="!activeSuiteId && hasCompleteSelection && !savingMode"
          type="button"
          class="btn btn-sm"
          @click="savingMode = true"
        >
          <BookmarkPlus :size="13" /> 存为新套装
        </button>

        <form v-if="savingMode" class="dsb-save-inline" @submit.prevent="confirmSave">
          <input
            v-model="newName"
            type="text"
            class="input dsb-save-input"
            maxlength="40"
            placeholder="输入新套装名…"
          />
          <button type="submit" class="btn btn-sm btn-primary" :disabled="!newName.trim() || saving">
            保存
          </button>
          <button type="button" class="btn btn-sm btn-ghost" @click="savingMode = false">取消</button>
        </form>
      </div>
    </div>
  </section>

  <ConfirmDialog
    :open="Boolean(pendingDeleteSuite)"
    :title="pendingDeleteSuite ? `确认移除预设「${pendingDeleteSuite.name}」？` : ''"
    message="仅移除顶部快捷组合预设，不会删除下方具体的三段 Skill 文件。"
    :loading="deletingSuite"
    @cancel="pendingDeleteSuite = null"
    @confirm="confirmRemoveSuite"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { BookmarkPlus, Layers, Palette, SlidersHorizontal, Sparkles, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import BaseSelect from '~/components/BaseSelect.vue'
import ConfirmDialog from '~/components/ConfirmDialog.vue'
import { useSettingsPanel } from '~/composables/useSettingsPanel'
import { toastError } from '~/composables/useToast'
import {
  deleteDramaSkillSuiteApi,
  saveDramaSkillSuiteApi,
  type DramaSkillStage,
  type DramaSkillStyleOption,
  type DramaSkillSuite,
} from '~/utils/dramaSkills'

const props = defineProps<{
  suites: DramaSkillSuite[]
  stylePresets: DramaSkillStyleOption[]
  selectedStyleName: string
  styleAttention: boolean
  activeSuiteId: string | null
  hasCompleteSelection: boolean
  canRunSuite: boolean
  selectedByStage: Record<DramaSkillStage, string>
}>()

const emit = defineEmits<{
  'update:selectedStyleName': [val: string]
  'apply-suite': [suite: DramaSkillSuite]
  'suite-saved': [suite: DramaSkillSuite]
  'suite-deleted': [id: string]
  'open-suite-run': []
}>()

const { open: openSettings } = useSettingsPanel()

const savingMode = ref(false)
const newName = ref('')
const saving = ref(false)
const pendingDeleteSuite = ref<DramaSkillSuite | null>(null)
const deletingSuite = ref(false)

const styleSelectOptions = computed(() =>
  props.stylePresets.map(s => ({
    value: s.name,
    label: s.name,
  })),
)

const hasValidSelectedStyle = computed(() =>
  Boolean(props.selectedStyleName && styleSelectOptions.value.some(o => o.value === props.selectedStyleName)),
)

const activeStyleDesc = computed(() =>
  props.stylePresets.find(s => s.name === props.selectedStyleName)?.description || '剧本、资产与分镜三阶段统一按此画风锁定防串台',
)

watch(() => props.activeSuiteId, (id) => {
  if (id) savingMode.value = false
})

async function confirmSave() {
  const name = newName.value.trim()
  if (!name || !props.hasCompleteSelection || saving.value) return
  saving.value = true
  try {
    const created = await saveDramaSkillSuiteApi({
      name,
      novelSkillId: props.selectedByStage.novel,
      assetsSkillId: props.selectedByStage.assets,
      storyboardSkillId: props.selectedByStage.storyboard,
    })
    newName.value = ''
    savingMode.value = false
    emit('suite-saved', created)
    toast.success(`已保存整套预设「${created.name}」`)
  } catch (err) {
    toastError(err, '保存套装失败')
  } finally {
    saving.value = false
  }
}

async function confirmRemoveSuite() {
  const target = pendingDeleteSuite.value
  if (!target || deletingSuite.value) return
  deletingSuite.value = true
  try {
    await deleteDramaSkillSuiteApi(target.id)
    pendingDeleteSuite.value = null
    emit('suite-deleted', target.id)
    toast.success(`已移除预设「${target.name}」`)
  } catch (err) {
    toastError(err, '移除套装失败')
  } finally {
    deletingSuite.value = false
  }
}
</script>

<style scoped>
.dsb-card { padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.dsb-style-row { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 8px 10px; border-radius: 11px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); transition: border-color .2s ease, box-shadow .2s ease; }
.dsb-style-row.is-attention { border-color: var(--action-danger, #ef4444); box-shadow: 0 0 0 2px var(--action-danger-bg, rgba(239, 68, 68, 0.18)); }
.dsb-style-left { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; flex: 1; min-width: 0; }
.dsb-style-select { width: 280px; max-width: 100%; }
.dsb-badge { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); white-space: nowrap; }
.dsb-badge.is-warn { color: var(--action-danger, #ef4444); background: var(--action-danger-bg, rgba(239, 68, 68, 0.1)); border-color: var(--action-danger, #ef4444); }
.dsb-badge.is-ok { color: var(--accent-text, var(--accent)); background: var(--accent-bg); border-color: var(--accent); }
.dsb-settings-btn { color: var(--text-2); }
.dsb-suite-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 0 2px; }
.dsb-label { display: inline-flex; align-items: center; gap: 5px; font-size: 12.5px; font-weight: 700; color: var(--text-1); white-space: nowrap; }
.dsb-pills { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; flex: 1; min-width: 0; }
.dsb-pill { display: inline-flex; align-items: center; gap: 6px; padding: 5px 11px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); color: var(--text-1); font-size: 12.5px; font-weight: 500; cursor: pointer; transition: border-color .15s ease, background .15s ease, color .15s ease; }
.dsb-pill:hover { border-color: var(--accent); }
.dsb-pill.is-active { background: var(--accent-bg); border-color: var(--accent); color: var(--accent-text, var(--accent)); font-weight: 700; }
.dsb-del { border: 0; background: transparent; color: inherit; opacity: 0.55; cursor: pointer; padding: 1px; border-radius: 999px; display: inline-flex; transition: opacity .15s ease, color .15s ease; }
.dsb-del:hover { opacity: 1; color: var(--action-danger, #ef4444); }
.dsb-mix-hint { font-size: 12px; color: var(--text-3); padding: 0 4px; }
.dsb-save-inline { display: inline-flex; align-items: center; gap: 6px; }
.dsb-save-input { width: 140px; height: 30px; font-size: 12px; padding: 4px 8px; }
.dsb-run { flex-shrink: 0; }
</style>
