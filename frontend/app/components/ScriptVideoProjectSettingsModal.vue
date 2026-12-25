<template>
  <div class="sv-ps-root">
    <nav class="sv-ps-tabs" role="tablist" aria-label="项目设置分类">
      <button
        type="button"
        role="tab"
        class="sv-ps-tab"
        :class="{ active: activeTab === 'general' }"
        :aria-selected="activeTab === 'general'"
        @click="activeTab = 'general'"
      >
        <SlidersHorizontal :size="14" aria-hidden="true" />
        <span>基础与操作</span>
      </button>
      <button
        type="button"
        role="tab"
        class="sv-ps-tab"
        :class="{ active: activeTab === 'asset-extraction' }"
        :aria-selected="activeTab === 'asset-extraction'"
        @click="activeTab = 'asset-extraction'"
      >
        <Sparkles :size="14" aria-hidden="true" />
        <span>资产提取</span>
        <span class="sv-ps-tab-pill">{{ assetExtractionModeBadge }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="sv-ps-tab"
        :class="{ active: activeTab === 'storyboard' }"
        :aria-selected="activeTab === 'storyboard'"
        @click="activeTab = 'storyboard'"
      >
        <Clapperboard :size="14" aria-hidden="true" />
        <span>分镜模板</span>
        <span class="sv-ps-tab-pill">{{ storyboardModeBadge }}</span>
      </button>
      <button
        type="button"
        role="tab"
        class="sv-ps-tab"
        :class="{ active: activeTab === 'combat' }"
        :aria-selected="activeTab === 'combat'"
        @click="activeTab = 'combat'"
      >
        <Swords :size="14" aria-hidden="true" />
        <span>打斗提示</span>
        <span class="sv-ps-tab-pill" :class="{ 'is-off': !combatEnabled }">
          {{ combatEnabled ? combatModeBadge : '已关闭' }}
        </span>
      </button>
    </nav>

    <div v-if="activeTab === 'general'" class="sv-ps-general" role="tabpanel">
      <section v-if="hasProjects" class="sv-ps-card">
        <div class="sv-ps-card-head">
          <h3>画面与输出</h3>
          <span class="sv-ps-card-sub">全项目默认配置</span>
        </div>

        <div class="sv-ps-row">
          <div class="sv-ps-row-label">
            <strong>项目默认分辨率</strong>
            <small>视频生成未单独指定时使用此分辨率</small>
          </div>
          <div class="sv-ps-pills" role="radiogroup" aria-label="项目默认分辨率">
            <button
              v-for="option in projectResolutionOptions"
              :key="option.value"
              type="button"
              role="radio"
              class="sv-ps-pill"
              :class="{ active: option.value === projectResolution }"
              :aria-checked="option.value === projectResolution"
              :disabled="!canEditSharedProject"
              @click="emit('update:projectResolution', option.value)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="sv-ps-row">
          <div class="sv-ps-row-label">
            <strong>项目默认视频比例</strong>
            <small>视频生成未单独指定画幅时使用此比例</small>
          </div>
          <div class="sv-ps-pills" role="radiogroup" aria-label="项目默认视频比例">
            <button
              v-for="option in projectAspectRatioOptions"
              :key="option.value"
              type="button"
              role="radio"
              class="sv-ps-pill"
              :class="{ active: option.value === projectAspectRatio }"
              :aria-checked="option.value === projectAspectRatio"
              :disabled="!canEditSharedProject"
              @click="emit('update:projectAspectRatio', option.value)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="sv-ps-row">
          <div class="sv-ps-row-label">
            <strong>即梦仅推草稿</strong>
            <small>{{ jimengDraftOnly ? '已开启：仅推送草稿节点到即梦画布，不经 CLI 扣分；在即梦网页端点击生成后将自动同步回成片。' : '使用即梦官方 CLI 时直接提交生成并扣分；开启后仅推草稿到即梦画布，由网页端手动点生成并自动同步。' }}</small>
          </div>
          <div class="sv-ps-pills" role="radiogroup" aria-label="即梦仅推草稿">
            <button
              v-for="option in jimengDraftOnlyOptions"
              :key="String(option.value)"
              type="button"
              role="radio"
              class="sv-ps-pill"
              :class="{ active: option.value === jimengDraftOnly }"
              :aria-checked="option.value === jimengDraftOnly"
              :disabled="!canEditSharedProject"
              @click="emit('update:jimengDraftOnly', option.value)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="sv-ps-row">
          <div class="sv-ps-row-label">
            <strong>提示词入参模式</strong>
            <small>{{ videoPromptMode === 'inline' ? '在分镜各处插入图片及音频素材引用。' : '在最终提示词开头列出图片和音频的编号及对应素材。分镜正文用素材名称引用，保留原有对白。' }}</small>
          </div>
          <div class="sv-ps-pills" role="radiogroup" aria-label="提示词入参模式">
            <button
              v-for="option in videoPromptModeOptions"
              :key="option.value"
              type="button"
              role="radio"
              class="sv-ps-pill"
              :class="{ active: option.value === videoPromptMode }"
              :aria-checked="option.value === videoPromptMode"
              :disabled="!canEditSharedProject"
              @click="emit('update:videoPromptMode', option.value)"
            >
              {{ option.label }}
            </button>
          </div>
        </div>

        <div class="sv-ps-row">
          <div class="sv-ps-row-label">
            <strong>项目统一风格</strong>
            <small>{{ styleName || '未设置统一风格' }}</small>
          </div>
          <div class="sv-ps-style-control">
            <span v-if="stylePrefix" class="sv-ps-style-excerpt" :title="stylePrefix">{{ stylePrefix }}</span>
            <button
              type="button"
              class="btn btn-sm"
              @click="emit('open-style-dialog')"
            >
              设置统一风格
            </button>
          </div>
        </div>
      </section>

      <section v-if="hasProjects" class="sv-ps-card">
        <div class="sv-ps-card-head">
          <h3>附加说明</h3>
          <span class="sv-ps-card-sub">可选，会在生成/调整分镜时优先传给文字模型</span>
        </div>

        <div class="sv-ps-notes-grid">
          <label class="sv-ps-field">
            <span>项目分镜补充指令（全项目通用）</span>
            <textarea
              :value="systemPrompt"
              class="textarea"
              rows="3"
              maxlength="4000"
              placeholder="例如：镜头节奏偏紧凑、重点突出人物微表情与眼神特写…"
              :disabled="!canEditSharedProject || textRunning"
              @input="emit('update:systemPrompt', ($event.target as HTMLTextAreaElement).value)"
            />
          </label>
          <label v-if="episodeOpen" class="sv-ps-field">
            <span>第 {{ episodeNumber }} 集角色造型备注（仅本集生效）</span>
            <textarea
              :value="characterAppearanceNotes"
              class="textarea"
              rows="3"
              maxlength="1500"
              placeholder="例如：本集主角穿雨夜黑衣造型，反派戴青铜面具…"
              :disabled="textRunning"
              @input="emit('update:characterAppearanceNotes', ($event.target as HTMLTextAreaElement).value)"
            />
          </label>
        </div>
      </section>

      <section class="sv-ps-card">
        <div class="sv-ps-card-head">
          <h3>项目与分集操作</h3>
          <span v-if="episodeOpen && episodeTitle" class="sv-ps-card-sub">
            当前：第 {{ episodeNumber }} 集 · {{ episodeTitle }}
          </span>
        </div>

        <div class="sv-ps-actions-grid">
          <button type="button" class="sv-ps-action-btn" @click="emit('open-project-dialog')">
            <Plus :size="15" aria-hidden="true" />
            <div>
              <strong>新建项目</strong>
              <small>创建新的剧本转视频项目</small>
            </div>
          </button>

          <button
            type="button"
            class="sv-ps-action-btn"
            :disabled="noProjects || loadingProjects || episodeNavigationBusy || !!loadError"
            @click="emit('open-script-import')"
          >
            <FileText :size="15" aria-hidden="true" />
            <div>
              <strong>导入剧本</strong>
              <small>导入单集或多集剧本内容</small>
            </div>
          </button>

          <button
            type="button"
            class="sv-ps-action-btn"
            :disabled="noProjects || loadingProjects || episodeNavigationBusy || !!loadError"
            @click="emit('open-pack-import')"
          >
            <Package :size="15" aria-hidden="true" />
            <div>
              <strong>导入制作包</strong>
              <small>导入外部制作的剧本、资产与分镜包</small>
            </div>
          </button>

          <button
            type="button"
            class="sv-ps-action-btn"
            :disabled="noProjects || loadingProjects || episodeNavigationBusy || !!loadError"
            @click="emit('open-pack-export')"
          >
            <Download :size="15" aria-hidden="true" />
            <div>
              <strong>导出制作包</strong>
              <small>导出 drama-pack-v1（.zip / .json）跨环境导入</small>
            </div>
          </button>

          <button type="button" class="sv-ps-action-btn"
            :disabled="noProjects || loadingProjects || episodeNavigationBusy || !!loadError"
            @click="emit('open-asset-transfer', 'asset-pack-import')">
            <Package :size="15" aria-hidden="true" />
            <div><strong>导入资产数据包</strong><small>补齐图片、音色与分集关联，可逐项覆盖</small></div>
          </button>
          <button type="button" class="sv-ps-action-btn"
            :disabled="noProjects || loadingProjects || episodeNavigationBusy || !!loadError"
            @click="emit('open-asset-transfer', 'asset-pack-export')">
            <Download :size="15" aria-hidden="true" />
            <div><strong>导出资产数据包</strong><small>导出全部资产，或按分集、资产选择</small></div>
          </button>

          <button
            v-if="episodeOpen"
            type="button"
            class="sv-ps-action-btn"
            @click="emit('open-script-view')"
          >
            <FolderOpen :size="15" aria-hidden="true" />
            <div>
              <strong>查看本集原文</strong>
              <small>核对已确认的剧本原文</small>
            </div>
          </button>

          <button
            v-if="!noProjects && !loadingProjects"
            type="button"
            class="sv-ps-action-btn"
            @click="emit('open-project-video-export')"
          >
            <Download :size="15" aria-hidden="true" />
            <div>
              <strong>导出全部视频</strong>
              <small>打包下载全项目已生成成片</small>
            </div>
          </button>

          <button
            v-if="!noProjects && !loadingProjects"
            type="button"
            class="sv-ps-action-btn"
            :disabled="!hasAssets || exportingAssets"
            @click="emit('export-project-assets')"
          >
            <Images :size="15" aria-hidden="true" />
            <div>
              <strong>{{ exportingAssets ? '资产打包中…' : '一键导出资产' }}</strong>
              <small>导出本项目全部参考图与音频</small>
            </div>
          </button>

          <button
            v-if="episodeOpen"
            type="button"
            class="sv-ps-action-btn"
            :disabled="exporting || !hasStoryboard"
            @click="emit('export-episode-package')"
          >
            <Package :size="15" aria-hidden="true" />
            <div>
              <strong>{{ exporting ? '打包中…' : '导出本集分镜包' }}</strong>
              <small>导出当前集分镜提示词与素材包</small>
            </div>
          </button>

          <button
            v-if="episodeOpen && stage === 'materials'"
            type="button"
            class="sv-ps-action-btn"
            @click="emit('navigate-production')"
          >
            <MonitorPlay :size="15" aria-hidden="true" />
            <div>
              <strong>进入视频制作</strong>
              <small>切换到分镜预览与视频生成区</small>
            </div>
          </button>

          <button
            v-if="episodeOpen"
            type="button"
            class="sv-ps-action-btn"
            :disabled="episodeNavigationBusy"
            @click="emit('leave-episode')"
          >
            <LogOut :size="15" aria-hidden="true" />
            <div>
              <strong>退出当前分集</strong>
              <small>返回分集选择视图</small>
            </div>
          </button>
        </div>
      </section>
    </div>

    <div v-else-if="activeTab === 'asset-extraction'" class="sv-ps-embedded" role="tabpanel">
      <div class="sv-ps-embedded-bar">
        <div class="sv-ps-inline">
          <label :for="assetExtractionSelectId">当前提取模板</label>
          <BaseSelect
            :model-value="assetExtractionMode"
            :input-id="assetExtractionSelectId"
            :options="assetExtractionModeOptions"
            :searchable="false"
            variant="inspector"
            menu-class="vp-workspace-menu"
            aria-label="当前资产提取模板"
            :disabled="!canEditSharedProject"
            @update:model-value="onSelectAssetExtractionMode"
          />
        </div>
        <span class="sv-ps-diff-hint">
          单集提取、批量并发提取及分镜前自动提取均按所选模板执行
        </span>
      </div>
      <ScriptVideoAssetExtractionTemplateModal
        :templates="assetExtractionTemplates"
        :active-mode="assetExtractionMode"
        :create-template="createAssetExtractionTemplate"
        :update-template="updateAssetExtractionTemplate"
        :delete-template="deleteAssetExtractionTemplate"
        @select-mode="emit('update:assetExtractionMode', $event)"
        @close="emit('close')"
      />
    </div>

    <div v-else-if="activeTab === 'storyboard'" class="sv-ps-embedded" role="tabpanel">
      <div class="sv-ps-embedded-bar">
        <div class="sv-ps-inline">
          <label :for="storyboardSelectId">当前分镜模式</label>
          <BaseSelect
            :model-value="storyboardMode"
            :input-id="storyboardSelectId"
            :options="storyboardModeOptions"
            :searchable="false"
            variant="inspector"
            menu-class="vp-workspace-menu"
            aria-label="当前分镜模式"
            :disabled="!canEditSharedProject || textRunning"
            @update:model-value="onSelectStoryboardMode"
          />
        </div>
        <span
          v-if="episodeOpen && episodeStoryboardMode && episodeStoryboardMode !== storyboardMode"
          class="sv-ps-diff-hint"
        >
          本集已生成：{{ episodeStoryboardModeLabel }}（重新生成将使用新模式）
        </span>
      </div>
      <ScriptVideoTemplateModal
        :templates="storyboardTemplates"
        :active-mode="storyboardMode"
        :create-template="createStoryboardTemplate"
        :update-template="updateStoryboardTemplate"
        :delete-template="deleteStoryboardTemplate"
        @select-mode="emit('update:storyboardMode', $event)"
        @close="emit('close')"
      />
    </div>

    <div v-else class="sv-ps-embedded" role="tabpanel">
      <div class="sv-ps-embedded-bar">
        <div class="sv-ps-inline">
          <label class="sv-ps-toggle">
            <input
              type="checkbox"
              :checked="combatEnabled"
              :disabled="!canEditSharedProject || textRunning"
              @change="emit('update:combatEnabled', ($event.target as HTMLInputElement).checked)"
            />
            <span>启用打斗提示词</span>
          </label>
          <BaseSelect
            :model-value="combatMode"
            :input-id="combatSelectId"
            :options="combatModeOptions"
            :searchable="false"
            variant="inspector"
            menu-class="vp-workspace-menu"
            aria-label="打斗提示词模板"
            :disabled="!canEditSharedProject || textRunning || !combatEnabled"
            @update:model-value="onSelectCombatMode"
          />
        </div>
        <span class="sv-ps-diff-hint">
          所有模式通用 · 勾选后模型会自行判断，仅在打斗/交手段启用，文戏段忽略
        </span>
      </div>
      <ScriptVideoCombatTemplateModal
        :templates="combatTemplates"
        :active-mode="combatMode"
        :create-template="createCombatTemplate"
        :update-template="updateCombatTemplate"
        :delete-template="deleteCombatTemplate"
        @select-mode="onSelectCombatModeFromTemplate"
        @close="emit('close')"
      />
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue'
import {
  Clapperboard,
  Download,
  FileText,
  FolderOpen,
  Images,
  LogOut,
  MonitorPlay,
  Package,
  Plus,
  SlidersHorizontal,
  Sparkles,
  Swords,
} from 'lucide-vue-next'
import {
  customAssetExtractionTemplateId,
  DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE,
  isScriptVideoAssetExtractionMode,
  toCustomAssetExtractionMode,
  type ScriptVideoAssetExtractionMode,
  type ScriptVideoAssetExtractionTemplate,
} from '../../../backend/src/services/script-video-asset-extraction-mode'
import {
  customStoryboardTemplateId,
  isScriptVideoStoryboardMode,
  toCustomStoryboardMode,
  type ScriptVideoStoryboardMode,
  type ScriptVideoStoryboardTemplate,
} from '../../../backend/src/services/script-video-storyboard-mode'
import {
  customCombatTemplateId,
  DEFAULT_SCRIPT_VIDEO_COMBAT_MODE,
  isScriptVideoCombatMode,
  toCustomCombatMode,
  type ScriptVideoCombatMode,
  type ScriptVideoCombatTemplate,
} from '../../../backend/src/services/script-video-combat-mode'
import { DEFAULT_VIDEO_PROMPT_MODE, type ScriptVideoPromptMode } from '../../../backend/src/services/video-prompt-mode'

export type ProjectSettingsTab = 'general' | 'asset-extraction' | 'storyboard' | 'combat'

const props = defineProps<{
  initialTab?: ProjectSettingsTab
  hasProjects: boolean
  noProjects: boolean
  loadingProjects: boolean
  episodeOpen: boolean
  episodeNumber?: number
  episodeTitle?: string
  episodeStoryboardMode?: ScriptVideoStoryboardMode
  stage: 'materials' | 'production'
  hasStoryboard: boolean
  hasAssets: boolean
  canEditSharedProject: boolean
  textRunning: boolean
  episodeNavigationBusy: boolean
  exporting: boolean
  exportingAssets: boolean
  loadError?: string
  styleName?: string
  stylePrefix?: string
  projectResolution: string
  projectResolutionOptions: ReadonlyArray<{ value: string; label: string }>
  projectAspectRatio: string
  projectAspectRatioOptions: ReadonlyArray<{ value: string; label: string }>
  jimengDraftOnly: boolean
  videoPromptMode: ScriptVideoPromptMode
  assetExtractionMode: ScriptVideoAssetExtractionMode
  assetExtractionTemplates: readonly ScriptVideoAssetExtractionTemplate[]
  storyboardMode: ScriptVideoStoryboardMode
  storyboardTemplates: readonly ScriptVideoStoryboardTemplate[]
  combatEnabled: boolean
  combatMode: ScriptVideoCombatMode
  combatTemplates: readonly ScriptVideoCombatTemplate[]
  systemPrompt: string
  characterAppearanceNotes: string
  createAssetExtractionTemplate: (input: { name: string; description: string; content: string }) => Promise<ScriptVideoAssetExtractionTemplate>
  updateAssetExtractionTemplate: (id: string, input: { name: string; description: string; content: string }) => Promise<ScriptVideoAssetExtractionTemplate>
  deleteAssetExtractionTemplate: (id: string) => Promise<void>
  createStoryboardTemplate: (input: { name: string; description: string; content: string }) => Promise<ScriptVideoStoryboardTemplate>
  updateStoryboardTemplate: (id: string, input: { name: string; description: string; content: string }) => Promise<ScriptVideoStoryboardTemplate>
  deleteStoryboardTemplate: (id: string) => Promise<void>
  createCombatTemplate: (input: { name: string; description: string; content: string }) => Promise<ScriptVideoCombatTemplate>
  updateCombatTemplate: (id: string, input: { name: string; description: string; content: string }) => Promise<ScriptVideoCombatTemplate>
  deleteCombatTemplate: (id: string) => Promise<void>
}>()

const emit = defineEmits<{
  'update:projectResolution': [value: string]
  'update:projectAspectRatio': [value: string]
  'update:jimengDraftOnly': [value: boolean]
  'update:videoPromptMode': [value: ScriptVideoPromptMode]
  'update:assetExtractionMode': [value: ScriptVideoAssetExtractionMode]
  'update:storyboardMode': [value: ScriptVideoStoryboardMode]
  'update:combatEnabled': [value: boolean]
  'update:combatMode': [value: ScriptVideoCombatMode]
  'update:systemPrompt': [value: string]
  'update:characterAppearanceNotes': [value: string]
  'open-project-dialog': []
  'open-script-import': []
  'open-pack-import': []
  'open-pack-export': []
  'open-asset-transfer': [mode: 'asset-pack-import' | 'asset-pack-export']
  'open-style-dialog': []
  'open-script-view': []
  'open-project-video-export': []
  'export-project-assets': []
  'export-episode-package': []
  'navigate-production': []
  'leave-episode': []
  close: []
}>()

const assetExtractionSelectId = useId()
const storyboardSelectId = useId()
const combatSelectId = useId()
const activeTab = ref<ProjectSettingsTab>(props.initialTab ?? 'general')

const jimengDraftOnlyOptions: ReadonlyArray<{ value: boolean; label: string }> = [
  { value: false, label: '直接生成' },
  { value: true, label: '仅推草稿' },
]

const videoPromptModeOptions: ReadonlyArray<{ value: ScriptVideoPromptMode; label: string }> = [
  { value: DEFAULT_VIDEO_PROMPT_MODE, label: '素材说明置前' },
  { value: 'inline', label: '逐处素材引用' },
]

watch(() => props.initialTab, (next) => {
  if (next) activeTab.value = next
})

const assetExtractionModeOptions = computed(() => [
  { value: 'builtin', label: '内置标准提取' },
  ...props.assetExtractionTemplates.map(template => ({
    value: toCustomAssetExtractionMode(template.id),
    label: `自定义 · ${template.name}`,
  })),
])

const storyboardModeOptions = computed(() => [
  { value: 'cultivation', label: '修仙分镜' },
  { value: 'original', label: '原有分镜' },
  ...props.storyboardTemplates.map(template => ({
    value: toCustomStoryboardMode(template.id),
    label: `自定义 · ${template.name}`,
  })),
])

const combatModeOptions = computed(() => [
  { value: 'builtin', label: '内置打斗' },
  ...props.combatTemplates.map(template => ({
    value: toCustomCombatMode(template.id),
    label: `自定义 · ${template.name}`,
  })),
])

function formatStoryboardLabel(mode?: ScriptVideoStoryboardMode): string {
  if (!mode || mode === 'cultivation') return '修仙分镜'
  if (mode === 'original') return '原有分镜'
  const id = customStoryboardTemplateId(mode)
  const found = id ? props.storyboardTemplates.find(item => item.id === id) : undefined
  return found ? `自定义 · ${found.name}` : '自定义'
}

const storyboardModeBadge = computed(() => formatStoryboardLabel(props.storyboardMode))
const episodeStoryboardModeLabel = computed(() => formatStoryboardLabel(props.episodeStoryboardMode))

const assetExtractionModeBadge = computed(() => {
  if (!props.assetExtractionMode || props.assetExtractionMode === 'builtin') return '内置'
  const id = customAssetExtractionTemplateId(props.assetExtractionMode)
  const found = id ? props.assetExtractionTemplates.find(item => item.id === id) : undefined
  return found ? `自定义 · ${found.name}` : '自定义'
})

const combatModeBadge = computed(() => {
  if (!props.combatMode || props.combatMode === 'builtin') return '内置'
  const id = customCombatTemplateId(props.combatMode)
  const found = id ? props.combatTemplates.find(item => item.id === id) : undefined
  return found ? found.name : '自定义'
})

function onSelectAssetExtractionMode(value: string | number | null | undefined) {
  emit(
    'update:assetExtractionMode',
    isScriptVideoAssetExtractionMode(value) ? value : DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE,
  )
}

function onSelectStoryboardMode(value: string | number | null | undefined) {
  emit('update:storyboardMode', isScriptVideoStoryboardMode(value) ? value : 'cultivation')
}

function onSelectCombatMode(value: string | number | null | undefined) {
  emit('update:combatMode', isScriptVideoCombatMode(value) ? value : DEFAULT_SCRIPT_VIDEO_COMBAT_MODE)
}

function onSelectCombatModeFromTemplate(mode: ScriptVideoCombatMode) {
  emit('update:combatEnabled', true)
  emit('update:combatMode', mode)
}
</script>

<style scoped>
.sv-ps-root {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.sv-ps-tabs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  padding: 10px 20px;
  border-bottom: 1px solid var(--border);
  background: var(--surface-raised, var(--bg-1));
  flex-shrink: 0;
}
.sv-ps-tab {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 7px 13px;
  border: 1px solid transparent;
  border-radius: 7px;
  background: transparent;
  color: var(--text-2);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
  transition: background-color 0.15s ease, color 0.15s ease, border-color 0.15s ease;
}
.sv-ps-tab:hover {
  background: var(--surface-input, var(--bg-2));
  color: var(--text-0);
}
.sv-ps-tab.active {
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--text-0);
  font-weight: 600;
}
.sv-ps-tab-pill {
  max-width: 140px;
  padding: 1px 7px;
  border-radius: 999px;
  background: color-mix(in srgb, var(--accent) 18%, transparent);
  color: var(--accent-text, var(--accent));
  font-size: 11px;
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sv-ps-tab-pill.is-off {
  background: var(--surface-input, var(--bg-2));
  color: var(--text-3);
}

.sv-ps-general {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  padding: 18px 22px 22px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.sv-ps-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 14px 16px;
  border: 1px solid var(--border);
  border-radius: 9px;
  background: var(--surface-input, var(--bg-2));
}
.sv-ps-card-head {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  justify-content: space-between;
  gap: 6px 12px;
}
.sv-ps-card-head h3 {
  margin: 0;
  font-size: 13.5px;
  font-weight: 600;
  color: var(--text-0);
}
.sv-ps-card-sub {
  font-size: 11.5px;
  color: var(--text-3);
}
.sv-ps-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px 16px;
  padding-top: 10px;
  border-top: 1px solid color-mix(in srgb, var(--border) 70%, transparent);
}
.sv-ps-row-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 260px;
  min-width: 0;
}
.sv-ps-row-label strong {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-0);
}
.sv-ps-row-label small {
  font-size: 11.5px;
  color: var(--text-3);
}
.sv-ps-pills {
  display: inline-flex;
  flex-wrap: wrap;
  flex-shrink: 0;
  gap: 6px;
}
.sv-ps-pill {
  padding: 5px 12px;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface-raised, var(--bg-1));
  color: var(--text-1);
  font-size: 12px;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease, color 0.15s ease;
}
.sv-ps-pill:hover:not(:disabled) {
  border-color: var(--border-strong, var(--accent));
}
.sv-ps-pill.active {
  border-color: var(--accent);
  background: var(--accent-bg);
  color: var(--accent-text, var(--text-0));
  font-weight: 600;
}
.sv-ps-pill:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}
.sv-ps-style-control {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  max-width: 480px;
}
.sv-ps-style-excerpt {
  font-size: 12px;
  color: var(--text-2);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.sv-ps-notes-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
  gap: 12px;
}
.sv-ps-field {
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
}
.sv-ps-field textarea {
  font-size: 12.5px;
  line-height: 1.6;
  resize: vertical;
  min-height: 68px;
}
.sv-ps-actions-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(210px, 1fr));
  gap: 8px;
}
.sv-ps-action-btn {
  display: flex;
  align-items: flex-start;
  gap: 10px;
  padding: 10px 12px;
  border: 1px solid var(--border);
  border-radius: 7px;
  background: var(--surface-raised, var(--bg-1));
  color: var(--text-1);
  text-align: left;
  cursor: pointer;
  transition: border-color 0.15s ease, background-color 0.15s ease;
}
.sv-ps-action-btn:hover:not(:disabled) {
  border-color: var(--border-strong, var(--accent));
  background: var(--accent-bg);
}
.sv-ps-action-btn:disabled {
  opacity: 0.48;
  cursor: not-allowed;
}
.sv-ps-action-btn svg {
  flex: none;
  margin-top: 2px;
  color: var(--accent-text, var(--accent));
}
.sv-ps-action-btn div {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}
.sv-ps-action-btn strong {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--text-0);
}
.sv-ps-action-btn small {
  font-size: 11px;
  color: var(--text-3);
  line-height: 1.4;
}

.sv-ps-embedded {
  display: flex;
  flex-direction: column;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
.sv-ps-embedded-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 14px;
  padding: 10px 18px;
  border-bottom: 1px solid var(--border);
  background: var(--surface-input, var(--bg-2));
  flex-shrink: 0;
}
.sv-ps-inline {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  font-size: 12.5px;
  color: var(--text-1);
}
.sv-ps-inline label {
  font-weight: 600;
  color: var(--text-1);
}
.sv-ps-inline :deep(.base-select) {
  min-width: 190px;
}
.sv-ps-toggle {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}
.sv-ps-diff-hint {
  font-size: 11.5px;
  color: var(--text-3);
}
.sv-ps-embedded :deep(.sv-tpl-root) {
  min-height: 0;
  max-height: none;
  flex: 1;
}
</style>
