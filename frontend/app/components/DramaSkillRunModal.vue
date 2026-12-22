<template>
  <Teleport to="body">
    <div v-if="open && (skill || suiteBundle)" class="overlay" @click.self="emit('close')">
      <div
        class="dialog dr-modal"
        role="dialog"
        aria-modal="true"
        :aria-label="modalTitle"
        @keydown.esc.stop.prevent="emit('close')"
      >
        <div class="dialog-head dr-head">
          <div>
            <div class="dialog-title">{{ modalTitle }}</div>
            <div class="dialog-sub">
              {{ isSuiteMode ? '一键生成三步完整绑定指令；既有项目自动继承画风，新项目自动关联已导入小说路径。' : '既有项目自动继承已锁定画风与断点进度，复制指令粘到 Agy 即跑。' }}
            </div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" @click="emit('close')">
            <X :size="15" />
          </button>
        </div>

        <div class="dialog-body dr-body">
          <div v-if="showNovelPicker" class="field">
            <div class="dr-label-row">
              <span class="field-label">选择已导入的小说（固定目录 data/agy-studio/novels/）</span>
              <button type="button" class="dr-link-btn" @click="emit('open-novels')">+ 导入新小说</button>
            </div>
            <BaseSelect
              v-model="selectedNovelPath"
              :options="novelSelectOptions"
              :searchable="novelSelectOptions.length > 6"
              placeholder="选择小说（或留空让 Agy 按剧名自动匹配）"
              aria-label="选择已导入的小说"
              @update:model-value="onNovelPick"
            />
          </div>

          <div class="field">
            <span class="field-label">目标短剧项目</span>
            <BaseSelect
              v-model="selectedProjectKey"
              :options="projectSelectOptions"
              :searchable="projectSelectOptions.length > 6"
              aria-label="选择目标短剧项目"
            />
          </div>

          <div v-if="selectedProjectKey === '__new__' || needsStyleSelection" class="dr-new-box">
            <label v-if="selectedProjectKey === '__new__'" class="field">
              <span class="field-label">新剧名</span>
              <input
                v-model="newDramaTitle"
                type="text"
                class="input"
                maxlength="120"
                placeholder="选小说后自动带入书名，也可手动修改…"
              />
            </label>
            <div class="field">
              <span class="field-label">全局画风预设（必选）</span>
              <BaseSelect
                v-model="selectedStyleName"
                :options="styleOptions"
                :searchable="styleOptions.length > 6"
                placeholder="请选择全局画风预设…"
                aria-label="选择全局画风预设"
              />
            </div>
          </div>

          <div class="dr-grid-2">
            <div class="field">
              <span class="field-label">集数范围</span>
              <BaseSelect
                v-model="scopeMode"
                :options="scopeOptions"
                :searchable="false"
                aria-label="集数处理范围"
              />
            </div>
            <div class="field">
              <span class="field-label">完成后推到哪</span>
              <BaseSelect
                v-model="destination"
                :options="destOptions"
                :searchable="false"
                aria-label="完成后推送目标"
              />
            </div>
          </div>

          <label v-if="scopeMode === 'custom'" class="field">
            <span class="field-label">自定义集数</span>
            <input
              v-model="customScope"
              type="text"
              class="input"
              maxlength="80"
              placeholder="例如：第 4-8 集"
            />
          </label>

          <pre class="dr-preview">{{ generatedPrompt }}</pre>
        </div>

        <div class="dialog-foot dr-foot">
          <button type="button" class="btn btn-primary dr-copy-btn" @click="copyPrompt">
            <Copy :size="14" /> {{ isSuiteMode ? '复制整套预设指令（去 Agy 粘贴即跑）' : '复制单步指令（去 Agy 粘贴即跑）' }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Copy, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import BaseSelect from '~/components/BaseSelect.vue'
import {
  buildDramaSkillRunPrompt,
  buildDramaSuiteRunPrompt,
  formatNovelWordCount,
  type DramaSkillItem,
  type DramaSkillProjectOption,
  type DramaSkillStyleOption,
  type StoredNovelItem,
} from '~/utils/dramaSkills'

export interface SuiteRunBundle {
  suiteName: string
  novelSkill: DramaSkillItem
  assetsSkill: DramaSkillItem
  storyboardSkill: DramaSkillItem
}

const props = defineProps<{
  open: boolean
  mode: 'single' | 'suite'
  skill: DramaSkillItem | null
  suiteBundle: SuiteRunBundle | null
  preselectedNovel?: StoredNovelItem | null
  novels: StoredNovelItem[]
  projects: DramaSkillProjectOption[]
  stylePresets: DramaSkillStyleOption[]
}>()

const emit = defineEmits<{
  close: []
  'open-novels': []
}>()

const selectedNovelPath = ref('')
const selectedProjectKey = ref('__new__')
const newDramaTitle = ref('')
const selectedStyleName = ref('')
const scopeMode = ref<'all' | 'trial' | 'custom'>('all')
const customScope = ref('')
const destination = ref<'local' | 'online' | 'pack'>('local')

const isSuiteMode = computed(() => props.mode === 'suite' && Boolean(props.suiteBundle))

const modalTitle = computed(() =>
  isSuiteMode.value
    ? `用整套预设「${props.suiteBundle?.suiteName}」开工`
    : `用「${props.skill?.displayName || ''}」开工`,
)

const showNovelPicker = computed(() =>
  isSuiteMode.value || props.skill?.stage === 'novel',
)

const novelSelectOptions = computed(() => [
  { value: '', label: '自动按剧名在固定目录匹配（或不指定文件）' },
  ...props.novels.map(n => ({
    value: n.relPath,
    label: `${n.title}（${formatNovelWordCount(n.charCount)}）`,
  })),
])

const scopeOptions = [
  { value: 'all', label: '全部（自动跳过已完成断点）' },
  { value: 'trial', label: '只试跑前 1-3 集看效果' },
  { value: 'custom', label: '自定义集数…' },
]

const destOptions = [
  { value: 'local', label: '直推本机预览' },
  { value: 'online', label: '直推线上 (shuiqing.tech)' },
  { value: 'pack', label: '只生成制作包文件' },
]

const projectSelectOptions = computed(() => [
  ...props.projects.map(p => ({
    value: p.id,
    label: p.styleName ? `${p.title}（已绑：${p.styleName}）` : `${p.title}（${p.episodeCount} 集）`,
  })),
  { value: '__new__', label: '+ 新建短剧项目…' },
])

const styleOptions = computed(() =>
  props.stylePresets.map(s => ({ value: s.name, label: s.name })),
)

const activeProject = computed(() =>
  props.projects.find(p => p.id === selectedProjectKey.value),
)

const needsStyleSelection = computed(() =>
  selectedProjectKey.value !== '__new__' && !activeProject.value?.styleName,
)

const effectiveDramaTitle = computed(() =>
  selectedProjectKey.value === '__new__'
    ? newDramaTitle.value.trim()
    : (activeProject.value?.title || ''),
)

const effectiveStyleName = computed(() =>
  activeProject.value?.styleName || selectedStyleName.value,
)

const generatedPrompt = computed(() => {
  if (isSuiteMode.value && props.suiteBundle) {
    return buildDramaSuiteRunPrompt({
      suiteName: props.suiteBundle.suiteName,
      novelSkill: props.suiteBundle.novelSkill,
      assetsSkill: props.suiteBundle.assetsSkill,
      storyboardSkill: props.suiteBundle.storyboardSkill,
      dramaTitle: effectiveDramaTitle.value,
      novelRelPath: selectedNovelPath.value || undefined,
      styleName: effectiveStyleName.value,
      scopeMode: scopeMode.value,
      customScope: customScope.value,
      destination: destination.value,
    })
  }
  if (!props.skill) return ''
  return buildDramaSkillRunPrompt({
    skill: props.skill,
    dramaTitle: effectiveDramaTitle.value,
    novelRelPath: selectedNovelPath.value || undefined,
    styleName: effectiveStyleName.value,
    scopeMode: scopeMode.value,
    customScope: customScope.value,
    destination: destination.value,
  })
})

function onNovelPick(relPath: string | number) {
  const hit = props.novels.find(n => n.relPath === String(relPath))
  if (!hit) return
  const matchProj = props.projects.find(p => p.title === hit.title)
  if (matchProj) {
    selectedProjectKey.value = matchProj.id
  } else {
    selectedProjectKey.value = '__new__'
    newDramaTitle.value = hit.title
  }
}

watch(() => props.open, (isOpen) => {
  if (!isOpen) return
  selectedStyleName.value = ''
  scopeMode.value = 'all'
  if (props.preselectedNovel) {
    selectedNovelPath.value = props.preselectedNovel.relPath
    onNovelPick(props.preselectedNovel.relPath)
    return
  }
  selectedNovelPath.value = showNovelPicker.value ? (props.novels[0]?.relPath || '') : ''
  if (selectedNovelPath.value) {
    onNovelPick(selectedNovelPath.value)
  } else {
    selectedProjectKey.value = props.projects[0]?.id || '__new__'
  }
})

async function copyPrompt() {
  if (selectedProjectKey.value === '__new__' && !newDramaTitle.value.trim()) {
    toast.error('请先输入新短剧名称')
    return
  }
  if (!effectiveStyleName.value) {
    toast.error('请先选择一套全局画风预设')
    return
  }
  await navigator.clipboard.writeText(generatedPrompt.value)
  toast.success('指令已复制！粘贴到 Agy 聊天框回车即可开跑')
  emit('close')
}
</script>

<style scoped>
.dr-modal { width: 520px; max-width: calc(100vw - 32px); }
.dr-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dr-body { display: flex; flex-direction: column; gap: 12px; }
.dr-label-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dr-link-btn { border: 0; background: transparent; color: var(--accent-text, var(--accent)); font-size: 12px; font-weight: 600; cursor: pointer; padding: 0; }
.dr-link-btn:hover { text-decoration: underline; }
.dr-new-box { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px; padding: 11px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); }
.dr-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 520px) { .dr-grid-2 { grid-template-columns: 1fr; } }
.dr-preview { margin: 0; padding: 12px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); color: var(--text-1); font-size: 12px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
.dr-foot { padding-top: 6px; }
.dr-copy-btn { width: 100%; justify-content: center; }
</style>
