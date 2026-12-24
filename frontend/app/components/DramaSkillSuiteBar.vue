<template>
  <header class="card dsb-toolbar">
    <div class="dsb-left">
      <button
        type="button"
        class="btn btn-sm btn-primary dsb-push-skill-btn"
        title="装一次即可在任意对话把剧本/资产/分镜无损格式转换并推送到 04 剧本转视频"
        @click="emit('open-push-skill')"
      >
        <Download :size="13" /> 安装万能推送 Skill
      </button>

      <span class="dsb-divider" aria-hidden="true" />

      <div class="dsb-field" :class="{ 'is-attention': styleAttention }">
        <span class="dsb-label"><Palette :size="13" /> 画风</span>
        <div class="dsb-style-select">
          <BaseSelect
            :model-value="selectedStyleName"
            :options="styleSelectOptions"
            :searchable="styleSelectOptions.length > 7"
            placeholder="先选画风定调（必选）…"
            aria-label="选择本剧画风定调"
            @update:model-value="val => emit('update:selectedStyleName', String(val || ''))"
          />
        </div>
      </div>

      <div class="dsb-field">
        <span class="dsb-label"><Layers :size="13" /> 套装</span>
        <div class="dsb-suite-select">
          <BaseSelect
            :model-value="activeSuiteId || '__custom__'"
            :options="suiteSelectOptions"
            :searchable="suiteSelectOptions.length > 7"
            aria-label="选择整套预设"
            @update:model-value="onSuitePick"
          />
        </div>

        <button
          v-if="!activeSuiteId && hasCompleteSelection && !savingMode"
          type="button"
          class="btn btn-sm btn-ghost"
          title="将当前三步组合保存为新套装"
          @click="savingMode = true"
        >
          <BookmarkPlus :size="13" /> 存套装
        </button>

        <button
          v-else-if="activeSuite && !activeSuite.builtin && !savingMode"
          type="button"
          class="btn btn-sm btn-ghost"
          title="移除此自定义套装"
          @click="pendingDeleteSuite = activeSuite"
        >
          <Trash2 :size="13" />
        </button>

        <form v-if="savingMode" class="dsb-save-inline" @submit.prevent="confirmSave">
          <input
            v-model="newName"
            type="text"
            class="input dsb-save-input"
            maxlength="40"
            placeholder="新套装名称…"
          />
          <button type="submit" class="btn btn-sm btn-primary" :disabled="!newName.trim() || saving">保存</button>
          <button type="button" class="btn btn-sm btn-ghost" @click="savingMode = false">取消</button>
        </form>
      </div>
    </div>

    <div class="dsb-right">
      <button type="button" class="btn btn-sm" @click="emit('open-novels')">
        <BookText :size="13" /> 小说库<template v-if="novelsCount > 0"> ({{ novelsCount }})</template>
      </button>

      <button
        type="button"
        class="btn btn-sm"
        :disabled="connectingFolder"
        title="无需先选画风或小说：一键复制直连指令，在任意空文件夹粘给 AI 即可拉取全站规则"
        @click="handleQuickConnect"
      >
        <FolderSync :size="13" /> {{ connectingFolder ? '生成中…' : '一键连接空文件夹' }}
      </button>

      <button
        type="button"
        class="btn btn-sm btn-primary"
        :disabled="!canRunSuite"
        @click="emit('open-suite-run')"
      >
        <Sparkles :size="13" /> 复制开工指令
      </button>

      <AppMenu v-model:open="toolsMenuOpen" placement="bottom-end" :min-width="195">
        <template #trigger>
          <button type="button" class="btn btn-sm btn-ghost" aria-label="更多工具与模式">
            <MoreHorizontal :size="15" />
          </button>
        </template>
        <AppMenuItem @click="toolsMenuOpen = false; emit('open-bridge')">
          团队 Agent 设备与接入码
        </AppMenuItem>
        <AppMenuItem @click="toolsMenuOpen = false; emit('open-import')">
          手动导入制作包
        </AppMenuItem>
        <AppMenuItem @click="toolsMenuOpen = false; openSettings('styles')">
          全局画风预设管理
        </AppMenuItem>
        <AppMenuItem @click="toolsMenuOpen = false; emit('switch-classic')">
          切换到旧版经典拆章
        </AppMenuItem>
      </AppMenu>
    </div>
  </header>

  <ConfirmDialog
    :open="Boolean(pendingDeleteSuite)"
    :title="pendingDeleteSuite ? `确认移除套装「${pendingDeleteSuite.name}」？` : ''"
    message="仅移除快捷套装组合，不会删除具体的规则文档。"
    :loading="deletingSuite"
    @cancel="pendingDeleteSuite = null"
    @confirm="confirmRemoveSuite"
  />
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import {
  BookmarkPlus,
  BookText,
  Download,
  FolderSync,
  Layers,
  MoreHorizontal,
  Palette,
  Sparkles,
  Trash2,
} from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import AppMenu from '~/components/AppMenu.vue'
import AppMenuItem from '~/components/AppMenuItem.vue'
import BaseSelect from '~/components/BaseSelect.vue'
import ConfirmDialog from '~/components/ConfirmDialog.vue'
import { useSettingsPanel } from '~/composables/useSettingsPanel'
import { toastError } from '~/composables/useToast'
import {
  copyQuickConnectWorkspacePrompt,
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
  novelsCount: number
  selectedByStage: Record<DramaSkillStage, string>
}>()

const emit = defineEmits<{
  'update:selectedStyleName': [val: string]
  'apply-suite': [suite: DramaSkillSuite]
  'suite-saved': [suite: DramaSkillSuite]
  'suite-deleted': [id: string]
  'open-suite-run': []
  'open-push-skill': []
  'open-novels': []
  'open-import': []
  'open-bridge': []
  'switch-classic': []
}>()

const { open: openSettings } = useSettingsPanel()

const savingMode = ref(false)
const newName = ref('')
const saving = ref(false)
const connectingFolder = ref(false)
const toolsMenuOpen = ref(false)
const pendingDeleteSuite = ref<DramaSkillSuite | null>(null)
const deletingSuite = ref(false)

const styleSelectOptions = computed(() =>
  props.stylePresets.map(s => ({ value: s.name, label: s.name })),
)

const activeSuite = computed(() =>
  props.suites.find(s => s.id === props.activeSuiteId) || null,
)

const suiteSelectOptions = computed(() => {
  const list = props.suites.map(s => ({ value: s.id, label: s.name }))
  if (!props.activeSuiteId) {
    list.unshift({ value: '__custom__', label: '自由混搭（未存套装）' })
  }
  return list
})

function onSuitePick(val: string | number) {
  const hit = props.suites.find(s => s.id === String(val))
  if (hit) emit('apply-suite', hit)
}

watch(() => props.activeSuiteId, (id) => {
  if (id) savingMode.value = false
})

async function handleQuickConnect() {
  if (connectingFolder.value) return
  connectingFolder.value = true
  try {
    await copyQuickConnectWorkspacePrompt()
    toast.success('已复制！打开任意空文件夹粘给 AI，即可自动拉取全站规则并开始聊天')
  } catch (err) {
    toastError(err, '生成空文件夹连接指令失败')
  } finally {
    connectingFolder.value = false
  }
}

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
    toast.success(`已保存套装「${created.name}」`)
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
    toast.success(`已移除套装「${target.name}」`)
  } catch (err) {
    toastError(err, '移除套装失败')
  } finally {
    deletingSuite.value = false
  }
}
</script>

<style scoped>
.dsb-toolbar {
  padding: 7px 12px; display: flex; align-items: center; justify-content: space-between;
  flex-wrap: wrap; gap: 10px; flex-shrink: 0;
}
.dsb-left, .dsb-right { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.dsb-push-skill-btn { white-space: nowrap; }
.dsb-divider { width: 1px; height: 20px; background: var(--border); flex-shrink: 0; }
.dsb-field {
  display: inline-flex; align-items: center; gap: 6px; padding: 2px 4px; border-radius: 9px;
}
.dsb-field.is-attention {
  box-shadow: 0 0 0 2px var(--action-danger, #ef4444);
}
.dsb-label {
  display: inline-flex; align-items: center; gap: 4px; font-size: 12px; font-weight: 700;
  color: var(--text-2); white-space: nowrap;
}
.dsb-style-select { width: 205px; }
.dsb-suite-select { width: 195px; }
.dsb-save-inline { display: inline-flex; align-items: center; gap: 5px; }
.dsb-save-input { width: 125px; height: 30px; font-size: 12px; padding: 4px 8px; }
@media (max-width: 760px) {
  .dsb-style-select, .dsb-suite-select { width: 160px; }
}
</style>
