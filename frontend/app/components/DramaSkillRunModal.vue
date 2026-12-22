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
              {{ isSuiteMode ? '一键生成三步完整绑定指令；画风已在页面统一锁定，防止资产与分镜串台。' : '画风已统一锁定，既有项目自动沿用已绑定的画风与断点进度。' }}
            </div>
          </div>
          <button type="button" class="btn btn-sm btn-ghost" @click="emit('close')">
            <X :size="15" />
          </button>
        </div>

        <div class="dialog-body dr-body">
          <div class="dr-style-lock">
            <span class="dr-style-lock-label">本剧锁定画风：</span>
            <strong>{{ effectiveStyleName || '未选定调' }}</strong>
            <span v-if="inheritedDifferentStyle" class="dr-style-inherit-tip">
              （已自动同步该项目阶段 1 绑定的画风，确保三步统一）
            </span>
          </div>

          <div class="field">
            <span class="field-label">运行环境（零代码团队同事默认选第 1 项，打开任意空文件夹即可）</span>
            <BaseSelect
              v-model="workspaceMode"
              :options="workspaceModeOptions"
              :searchable="false"
              aria-label="Agent 运行环境"
            />
          </div>

          <div v-if="showNovelPicker" class="field">
            <span class="field-label">剧本推进方式</span>
            <BaseSelect
              v-model="scriptWorkflowMode"
              :options="scriptWorkflowOptions"
              :searchable="false"
              aria-label="剧本推进方式"
            />
          </div>

          <div v-if="showNovelPicker" class="field">
            <div class="dr-label-row">
              <span class="field-label">
                {{ isCoCreateMode ? '参考小说（可选，不选则直接从零聊剧本）' : '选择已导入的小说（固定目录 data/agy-studio/novels/）' }}
              </span>
              <button type="button" class="dr-link-btn" @click="emit('open-novels')">+ 导入新小说</button>
            </div>
            <BaseSelect
              v-model="selectedNovelPath"
              :options="novelSelectOptions"
              :searchable="novelSelectOptions.length > 6"
              :placeholder="isCoCreateMode ? '不选小说（从零原创聊剧本）' : '选择小说（或留空让 Agy 按剧名自动匹配）'"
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
              @update:model-value="onProjectChange"
            />
          </div>

          <label v-if="selectedProjectKey === '__new__'" class="field">
            <span class="field-label">{{ isCoCreateMode ? '暂定剧名（可选）' : '新剧名' }}</span>
            <input
              v-model="newDramaTitle"
              type="text"
              class="input"
              maxlength="120"
              :placeholder="isCoCreateMode ? '可留空边聊边定，或先填一个暂定剧名…' : '选小说后自动带入书名，也可手动修改…'"
            />
          </label>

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
          <button
            type="button"
            class="btn btn-primary dr-copy-btn"
            :disabled="!effectiveStyleName || copying"
            @click="copyPrompt"
          >
            <Copy :size="14" /> {{ copying ? '正在签发免登录绑定码并复制…' : copyButtonLabel }}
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
  issueDramaBridgeBindCodeApi,
  type DramaScriptWorkflowMode,
  type DramaSkillItem,
  type DramaSkillProjectOption,
  type DramaWorkspaceMode,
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
  pageStyleName: string
  preselectedNovel?: StoredNovelItem | null
  novels: StoredNovelItem[]
  projects: DramaSkillProjectOption[]
}>()

const emit = defineEmits<{
  close: []
  'open-novels': []
  'sync-page-style': [styleName: string]
}>()

const selectedNovelPath = ref('')
const selectedProjectKey = ref('__new__')
const newDramaTitle = ref('')
const scopeMode = ref<'all' | 'trial1' | 'trial' | 'custom'>('all')
const customScope = ref('')
const destination = ref<'local' | 'online' | 'pack'>('local')
const scriptWorkflowMode = ref<DramaScriptWorkflowMode>('direct')
const workspaceMode = ref<DramaWorkspaceMode>('team-zero-code')
const copying = ref(false)

const workspaceModeOptions = [
  { value: 'team-zero-code', label: '团队零代码空文件夹（自动拉最新规则 · 纯 Node 免 Python）' },
  { value: 'local-repo', label: '本机源码仓直跑（开发者在 drama-plus 仓库内运行）' },
]

const isSuiteMode = computed(() => props.mode === 'suite' && Boolean(props.suiteBundle))

const modalTitle = computed(() =>
  isSuiteMode.value
    ? `用整套预设「${props.suiteBundle?.suiteName}」开工`
    : `用「${props.skill?.displayName || ''}」开工`,
)

const showNovelPicker = computed(() =>
  isSuiteMode.value || props.skill?.stage === 'novel',
)

const isCoCreateMode = computed(() =>
  showNovelPicker.value && scriptWorkflowMode.value === 'co-create',
)

const scriptWorkflowOptions = [
  { value: 'direct', label: '直接生成并推送（默认）' },
  { value: 'co-create', label: '先聊剧本再推送（共创定稿后写盘）' },
]

const copyButtonLabel = computed(() => {
  if (isCoCreateMode.value) {
    return isSuiteMode.value
      ? '复制共创预设指令（去 Agy 先聊剧本）'
      : '复制共创指令（去 Agy 先聊剧本）'
  }
  return isSuiteMode.value
    ? '复制整套预设指令（去 Agy 粘贴即跑）'
    : '复制单步指令（去 Agy 粘贴即跑）'
})

const novelSelectOptions = computed(() => [
  {
    value: '',
    label: isCoCreateMode.value
      ? '不选小说（从零原创聊剧本 / 对话里直接发素材）'
      : '自动按剧名在固定目录匹配（或不指定文件）',
  },
  ...props.novels.map(n => ({
    value: n.relPath,
    label: `${n.title}（${formatNovelWordCount(n.charCount)}）`,
  })),
])

const scopeOptions = [
  { value: 'all', label: '全部（自动跳过已完成断点）' },
  { value: 'trial1', label: '只试跑第 1 集看效果' },
  { value: 'trial', label: '只试跑前 1-3 集看效果' },
  { value: 'custom', label: '自定义集数…' },
]

const destOptions = computed(() => [
  {
    value: 'local',
    label: workspaceMode.value === 'team-zero-code' ? '直推当前打开的站点项目' : '直推本机预览',
  },
  { value: 'online', label: '直推线上 (shuiqing.tech)' },
  { value: 'pack', label: '只生成制作包文件' },
])

const projectSelectOptions = computed(() => [
  ...props.projects.map(p => ({
    value: p.id,
    label: p.styleName ? `${p.title}（已绑：${p.styleName}）` : `${p.title}（${p.episodeCount} 集）`,
  })),
  { value: '__new__', label: '+ 新建短剧项目…' },
])

const activeProject = computed(() =>
  props.projects.find(p => p.id === selectedProjectKey.value),
)

const inheritedDifferentStyle = computed(() =>
  Boolean(activeProject.value?.styleName && activeProject.value.styleName !== props.pageStyleName),
)

const effectiveDramaTitle = computed(() =>
  selectedProjectKey.value === '__new__'
    ? newDramaTitle.value.trim()
    : (activeProject.value?.title || ''),
)

const effectiveStyleName = computed(() =>
  activeProject.value?.styleName || props.pageStyleName,
)

function currentServerOrigin(): string {
  if (destination.value === 'online') return 'https://shuiqing.tech'
  if (typeof window !== 'undefined' && window.location?.origin) return window.location.origin
  return 'https://shuiqing.tech'
}

function buildPromptWithBindCode(bindCode?: string): string {
  const serverOrigin = currentServerOrigin()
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
      scriptWorkflowMode: scriptWorkflowMode.value,
      workspaceMode: workspaceMode.value,
      serverOrigin,
      bindCode,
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
    scriptWorkflowMode: scriptWorkflowMode.value,
    workspaceMode: workspaceMode.value,
    serverOrigin,
    bindCode,
  })
}

const generatedPrompt = computed(() => buildPromptWithBindCode())

function onProjectChange(val: string | number) {
  const proj = props.projects.find(p => p.id === String(val))
  if (proj?.styleName) {
    emit('sync-page-style', proj.styleName)
  }
}

function onNovelPick(relPath: string | number) {
  const val = String(relPath || '')
  if (!val) {
    if (isCoCreateMode.value) {
      selectedProjectKey.value = '__new__'
      if (props.novels.some(n => n.title === newDramaTitle.value.trim())) {
        newDramaTitle.value = ''
      }
    }
    return
  }
  const hit = props.novels.find(n => n.relPath === val)
  if (!hit) return
  const matchProj = props.projects.find(p => p.title === hit.title)
  if (matchProj) {
    selectedProjectKey.value = matchProj.id
    if (matchProj.styleName) emit('sync-page-style', matchProj.styleName)
  } else {
    selectedProjectKey.value = '__new__'
    newDramaTitle.value = hit.title
  }
}

watch(() => props.open, (isOpen) => {
  if (!isOpen) return
  scopeMode.value = 'all'
  scriptWorkflowMode.value = 'direct'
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
    if (activeProject.value?.styleName) {
      emit('sync-page-style', activeProject.value.styleName)
    }
  }
})

async function copyPrompt() {
  if (!isCoCreateMode.value && selectedProjectKey.value === '__new__' && !newDramaTitle.value.trim()) {
    toast.error('请先输入新短剧名称')
    return
  }
  if (!effectiveStyleName.value) {
    toast.error('请先在页面顶部选择本剧画风定调')
    return
  }
  copying.value = true
  try {
    let bindCode: string | undefined
    if (workspaceMode.value === 'team-zero-code') {
      const issued = await issueDramaBridgeBindCodeApi().catch(() => null)
      if (issued?.code) bindCode = issued.code
    }
    const finalPrompt = buildPromptWithBindCode(bindCode)
    await navigator.clipboard.writeText(finalPrompt)
    toast.success(
      isCoCreateMode.value
        ? '共创指令已复制（含自动同步凭证）！在任意空文件夹粘给 AI 即可开聊'
        : '指令已复制（含自动同步凭证）！粘贴到 Antigravity / Codex 回车即跑',
    )
    emit('close')
  } finally {
    copying.value = false
  }
}
</script>

<style scoped>
.dr-modal { width: 520px; max-width: calc(100vw - 32px); }
.dr-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; }
.dr-body { display: flex; flex-direction: column; gap: 12px; }
.dr-style-lock { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; padding: 9px 12px; border-radius: 10px; border: 1px solid var(--accent); background: var(--accent-bg); font-size: 12.5px; color: var(--text-0); }
.dr-style-lock-label { color: var(--text-2); }
.dr-style-inherit-tip { font-size: 11.5px; color: var(--text-2); }
.dr-label-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.dr-link-btn { border: 0; background: transparent; color: var(--accent-text, var(--accent)); font-size: 12px; font-weight: 600; cursor: pointer; padding: 0; }
.dr-link-btn:hover { text-decoration: underline; }
.dr-grid-2 { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 520px) { .dr-grid-2 { grid-template-columns: 1fr; } }
.dr-preview { margin: 0; padding: 12px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); color: var(--text-1); font-size: 12px; line-height: 1.6; white-space: pre-wrap; word-break: break-word; }
.dr-foot { padding-top: 6px; }
.dr-copy-btn { width: 100%; justify-content: center; }
</style>
