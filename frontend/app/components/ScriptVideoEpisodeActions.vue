<template>
  <section class="ep-actions" aria-label="本集提取与分镜操作">
    <div class="ep-config-row">
      <ModelSelect
        :model-value="textSelection"
        label="文字模型"
        :options="textOptions"
        :default-label="defaultTextLabel"
        :show-config="true"
        :disabled="disabled || textRunning || extractionRunning"
        @update:model-value="emit('update:textSelection', String($event))"
      />
      <div class="ep-inline-field">
        <label :for="modeId">分镜模式</label>
        <BaseSelect
          :model-value="storyboardMode"
          :input-id="modeId"
          :options="storyboardModeOptions"
          :searchable="false"
          variant="inspector"
          menu-class="vp-workspace-menu"
          aria-label="分镜模式"
          :disabled="disabled || textRunning"
          @update:model-value="onSelectStoryboardMode"
        />
        <button
          type="button"
          class="btn btn-ghost btn-sm ep-template-manage"
          :disabled="disabled || textRunning"
          @click="emit('manage-templates')"
        >
          <SlidersHorizontal :size="12" aria-hidden="true" />
          管理模板
        </button>
      </div>
      <label v-if="!isCustomMode" class="ep-toggle">
        <input
          type="checkbox"
          :checked="combatEnabled"
          :disabled="disabled || textRunning"
          @change="emit('update:combatEnabled', ($event.target as HTMLInputElement).checked)"
        />
        <span>高燃打斗</span>
      </label>
      <button
        type="button"
        class="btn btn-ghost btn-sm ep-advanced-toggle"
        :aria-expanded="showAdvanced"
        @click="showAdvanced = !showAdvanced"
      >
        {{ showAdvanced ? '收起附加说明' : '附加说明' }}
      </button>
    </div>

    <div v-if="showAdvanced" class="ep-advanced">
      <label class="ep-advanced-field">
        <span>项目分镜补充指令（可选，全项目通用）</span>
        <textarea
          :value="systemPrompt"
          class="textarea"
          rows="2"
          maxlength="4000"
          placeholder="例如：镜头节奏偏紧凑、重点突出人物微表情与眼神特写…"
          :disabled="disabled || textRunning"
          @input="emit('update:systemPrompt', ($event.target as HTMLTextAreaElement).value)"
        />
      </label>
      <label class="ep-advanced-field">
        <span>本集角色造型备注（可选，仅本集生效）</span>
        <textarea
          :value="characterAppearanceNotes"
          class="textarea"
          rows="2"
          maxlength="1500"
          placeholder="例如：本集主角穿雨夜黑衣造型，反派戴青铜面具…"
          :disabled="disabled || textRunning"
          @input="emit('update:characterAppearanceNotes', ($event.target as HTMLTextAreaElement).value)"
        />
      </label>
    </div>

    <div v-if="extractionBanner" class="ep-status-bar" :class="{ 'is-error': extractionJob?.status === 'failed' }" role="status">
      <div class="ep-status-copy">
        <LoaderCircle v-if="extractionRunning" :size="14" class="animate-spin" aria-hidden="true" />
        <AlertCircle v-else-if="extractionJob?.status === 'failed'" :size="14" aria-hidden="true" />
        <span>{{ extractionBanner }}</span>
      </div>
      <div class="ep-status-actions">
        <template v-if="extractionRunning && extractionJob">
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="extractionCanceling"
            @click="emit('cancel-extraction', extractionJob.id)"
          >
            {{ extractionCanceling ? '正在取消…' : '取消本集提取' }}
          </button>
        </template>
        <template v-else-if="extractionResumable && extractionJob">
          <button
            type="button"
            class="btn btn-sm"
            :disabled="disabled || textRunning"
            @click="emit('resume-extraction', extractionJob.id)"
          >
            继续上次提取
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="disabled || textRunning || !hasScript"
            @click="emit('extract-episode', { restartJobId: extractionJob.id })"
          >
            重新提取本集
          </button>
          <button
            type="button"
            class="btn btn-ghost btn-sm"
            :disabled="extractionCanceling"
            @click="emit('cancel-extraction', extractionJob.id)"
          >
            清除断点
          </button>
        </template>
      </div>
    </div>

    <div
      v-if="storyboardBanner"
      class="ep-status-bar"
      :class="{ 'is-error': !textRunning && (!!aiError || storyboardProgress?.status === 'failed') }"
      role="status"
    >
      <div class="ep-status-copy">
        <LoaderCircle v-if="textRunning" :size="14" class="animate-spin" aria-hidden="true" />
        <AlertCircle v-else :size="14" aria-hidden="true" />
        <span>{{ storyboardBanner }}</span>
      </div>
      <div class="ep-status-actions">
        <button
          v-if="textRunning"
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="textCancelRequested"
          @click="emit('cancel-storyboard')"
        >
          {{ textCancelRequested ? '正在取消…' : '取消生成' }}
        </button>
        <template v-else>
          <button
            v-if="canRetryCurrentSegment && storyboardProgress"
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="disabled || extractionRunning || !hasScript || !assetExtractionReady"
            @click="emit('generate-storyboard', { resumeFromJobId: storyboardProgress.jobId, retryCurrentSegment: true })"
          >
            继续修复当前段
          </button>
          <button
            v-else-if="canResumeStoryboard && storyboardProgress"
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="disabled || extractionRunning || !hasScript || !assetExtractionReady"
            @click="emit('generate-storyboard', { resumeFromJobId: storyboardProgress.jobId })"
          >
            从断点继续生成
          </button>
          <button
            v-if="aiError"
            type="button"
            class="btn btn-ghost btn-sm"
            @click="emit('view-error')"
          >
            查看详情
          </button>
        </template>
      </div>
    </div>

    <div class="ep-cta-row">
      <div class="ep-cta-group">
        <button
          type="button"
          class="btn"
          :class="{ 'btn-primary': !assetExtractionReady }"
          :disabled="disabled || !hasScript || extractionRunning || textRunning"
          @click="onClickExtractEpisode"
        >
          <LoaderCircle v-if="extractionRunning" :size="14" class="animate-spin" aria-hidden="true" />
          <Sparkles v-else :size="14" aria-hidden="true" />
          {{ extractionRunning ? '正在提取本集资产…' : assetExtractionReady ? '重新提取本集资产' : '1. 提取本集资产' }}
        </button>
        <button
          v-if="extractionRunning && extractionJob"
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="extractionCanceling"
          @click="emit('cancel-extraction', extractionJob.id)"
        >
          {{ extractionCanceling ? '正在取消…' : '取消提取' }}
        </button>
        <span v-if="assetExtractionReady && !extractionRunning" class="ep-ready-pill">
          <Check :size="12" aria-hidden="true" />本集资产已提取
        </span>
        <span v-else-if="hasScript && !extractionRunning" class="ep-prereq-hint">
          请先提取本集资产，核对后再生成分镜
        </span>
        <span v-if="otherRunningCount > 0" class="ep-concurrent-pill">
          <LoaderCircle :size="12" class="animate-spin" aria-hidden="true" />后台另有 {{ otherRunningCount }} 集并发提取中
        </span>
      </div>

      <div class="ep-cta-group">
        <button
          v-if="hasStoryboard && !textRunning"
          type="button"
          class="btn"
          :disabled="disabled"
          @click="emit('open-production')"
        >
          <MonitorPlay :size="14" aria-hidden="true" />进入分镜制作
        </button>
        <button
          type="button"
          class="btn"
          :class="{ 'btn-primary': assetExtractionReady }"
          :disabled="disabled || !hasScript || !assetExtractionReady || textRunning || extractionRunning"
          :title="!assetExtractionReady ? '请先提取本集资产，核对后再生成分镜' : ''"
          @click="emit('generate-storyboard', { restartFromScript: hasFailedStoryboard })"
        >
          <LoaderCircle v-if="textRunning" :size="14" class="animate-spin" aria-hidden="true" />
          <Clapperboard v-else :size="14" aria-hidden="true" />
          {{ textRunning ? '正在生成分镜…' : hasStoryboard ? '重新生成本集分镜' : '2. 生成本集分镜' }}
        </button>
        <button
          v-if="textRunning"
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="textCancelRequested"
          @click="emit('cancel-storyboard')"
        >
          {{ textCancelRequested ? '正在取消…' : '取消生成' }}
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, useId } from 'vue'
import { AlertCircle, Check, Clapperboard, LoaderCircle, MonitorPlay, SlidersHorizontal, Sparkles } from 'lucide-vue-next'
import {
  isCustomScriptVideoStoryboardMode,
  isScriptVideoStoryboardMode,
  toCustomStoryboardMode,
  type ScriptVideoStoryboardMode,
  type ScriptVideoStoryboardTemplate,
} from '../../../backend/src/services/script-video-storyboard-mode'
import type { ScriptVideoClientJob, ScriptVideoJobProgress } from '~/utils/scriptVideoClient'

export type TextModelChoice = {
  key: string
  model: string
  provider: string
  configId: number
  configName: string
}

export type EpisodeExtractionJob = {
  id: string
  status: 'running' | 'completed' | 'failed' | 'canceled'
  completed: number
  total: number
  episodeIds?: string[]
  stage?: { title: string; episodeNumber?: number; episodeId?: string }
  added?: number
  reused?: number
  error?: string
  resumable?: boolean
}

export type EpisodeStoryboardProgress = {
  status: ScriptVideoClientJob['status']
  progress: ScriptVideoJobProgress
  jobId: string
  code?: string
  resumable?: boolean
  storyboardMode?: ScriptVideoStoryboardMode
}

export type GenerateStoryboardPayload = {
  resumeFromJobId?: string
  retryCurrentSegment?: boolean
  restartFromScript?: boolean
}

const props = defineProps<{
  episodeId: string
  hasScript: boolean
  hasStoryboard: boolean
  assetExtractionReady: boolean
  disabled?: boolean
  textOptions: readonly TextModelChoice[]
  textSelection: string
  storyboardMode: ScriptVideoStoryboardMode
  customTemplates?: readonly ScriptVideoStoryboardTemplate[]
  combatEnabled: boolean
  systemPrompt: string
  characterAppearanceNotes: string
  extractionJob?: EpisodeExtractionJob | null
  runningExtractionCount?: number
  extractionCanceling?: boolean
  textRunning: boolean
  textCancelRequested?: boolean
  textStatusText?: string
  storyboardProgress?: EpisodeStoryboardProgress
  storyboardProgressText?: string
  aiError?: string
  aiErrorSummary?: string
}>()

const emit = defineEmits<{
  'update:textSelection': [value: string]
  'update:storyboardMode': [value: ScriptVideoStoryboardMode]
  'update:combatEnabled': [value: boolean]
  'update:systemPrompt': [value: string]
  'update:characterAppearanceNotes': [value: string]
  'extract-episode': [options?: { restartJobId?: string }]
  'resume-extraction': [jobId?: string]
  'cancel-extraction': [jobId?: string]
  'generate-storyboard': [options?: GenerateStoryboardPayload]
  'cancel-storyboard': []
  'open-production': []
  'view-error': []
  'manage-templates': []
}>()

const modeId = useId()
const showAdvanced = ref(false)
const isCustomMode = computed(() => isCustomScriptVideoStoryboardMode(props.storyboardMode))
const storyboardModeOptions = computed(() => [
  { value: 'cultivation', label: '修仙分镜' },
  { value: 'original', label: '原有分镜' },
  ...(props.customTemplates ?? []).map(template => ({
    value: toCustomStoryboardMode(template.id),
    label: `自定义 · ${template.name}`,
  })),
])
function onSelectStoryboardMode(value: string | number | null | undefined) {
  emit('update:storyboardMode', isScriptVideoStoryboardMode(value) ? value : 'cultivation')
}

const defaultTextLabel = computed(() => {
  const first = props.textOptions[0]
  return first ? `默认（${first.model}）` : '默认文字模型'
})

const extractionRunning = computed(() => props.extractionJob?.status === 'running')
const extractionResumable = computed(() => props.extractionJob?.status === 'failed' && !!props.extractionJob.resumable)
const otherRunningCount = computed(() =>
  Math.max(0, (props.runningExtractionCount ?? 0) - (extractionRunning.value ? 1 : 0)),
)

const extractionBanner = computed(() => {
  const job = props.extractionJob
  if (!job) return ''
  if (job.status === 'running') {
    const scope = job.stage?.episodeNumber
      ? `第 ${job.stage.episodeNumber} 集`
      : job.stage?.title || '本集'
    const progress = job.total > 0 ? `（${job.completed}/${job.total} 段）` : '（排队/准备中）'
    return `正在提取${scope}资产${progress}…`
  }
  if (job.status === 'failed' && job.resumable) {
    const scope = job.stage?.episodeNumber ? `第 ${job.stage.episodeNumber} 集` : '本集'
    const progress = job.total > 0 ? `（已完成 ${job.completed}/${job.total} 段）` : ''
    return `${scope}资产提取中断${progress}：${job.error || '可从断点继续提取'}`
  }
  return ''
})

const hasFailedStoryboard = computed(() =>
  props.storyboardProgress?.status === 'failed' || !!props.aiError,
)
const canRetryCurrentSegment = computed(() =>
  !props.textRunning &&
  props.storyboardProgress?.status === 'failed' &&
  props.storyboardProgress.resumable &&
  props.storyboardProgress.code === 'STORYBOARD_REPAIRS_EXHAUSTED' &&
  props.storyboardProgress.progress.batchSize === 1,
)
const canResumeStoryboard = computed(() =>
  !props.textRunning &&
  props.storyboardProgress?.status === 'failed' &&
  !!props.storyboardProgress.resumable &&
  props.storyboardProgress.code !== 'STORYBOARD_REPAIRS_EXHAUSTED' &&
  props.storyboardProgress.code !== 'STALE' &&
  props.storyboardProgress.code !== 'STORYBOARD_SKILL_CHANGED',
)

const storyboardBanner = computed(() => {
  if (props.textRunning) return props.textStatusText || '正在生成本集分镜…'
  if (props.storyboardProgress?.status === 'failed') {
    const detail = props.storyboardProgressText || props.aiErrorSummary || '分镜生成未完成'
    return detail
  }
  if (props.aiError) return props.aiErrorSummary || '上次分镜生成失败'
  return ''
})

function onClickExtractEpisode() {
  if (extractionResumable.value && props.extractionJob) {
    emit('extract-episode', { restartJobId: props.extractionJob.id })
    return
  }
  emit('extract-episode')
}
</script>

<style scoped>
.ep-actions {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding-top: 10px;
  border-top: 1px solid var(--border);
}
.ep-config-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
}
.ep-inline-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  color: var(--text-2);
}
.ep-inline-field label { white-space: nowrap; font-size: 11px; font-weight: 600; color: var(--text-3); }
.ep-inline-field :deep(.base-select) { min-width: 108px; }
.ep-template-manage { font-size: 11px; padding: 4px 8px; gap: 4px; }
.ep-toggle {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 12px;
  color: var(--text-1);
  cursor: pointer;
}
.ep-advanced-toggle { margin-left: auto; font-size: 11px; }

.ep-advanced {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 10px;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--surface-input, var(--bg-input));
}
.ep-advanced-field { display: grid; gap: 4px; font-size: 11px; color: var(--text-2); }
.ep-advanced-field textarea { font-size: 12px; resize: vertical; min-height: 54px; }

.ep-status-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  padding: 8px 10px;
  border: 1px solid var(--border);
  border-radius: var(--vp-corner-radius, 7px);
  background: var(--accent-bg);
  font-size: 12px;
  color: var(--text-0);
}
.ep-status-bar.is-error {
  border-color: color-mix(in srgb, var(--danger, #e05252) 40%, var(--border));
  background: color-mix(in srgb, var(--danger, #e05252) 10%, transparent);
}
.ep-status-copy { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 200px; line-height: 1.45; }
.ep-status-copy svg { flex: none; }
.ep-status-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }

.ep-cta-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}
.ep-cta-group { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.ep-ready-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--success, #2fb37d);
}
.ep-prereq-hint {
  font-size: 12px;
  color: var(--text-3);
}
.ep-concurrent-pill {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  padding: 2px 8px;
  border-radius: 999px;
  background: var(--accent-bg);
  font-size: 11px;
  color: var(--text-2);
}
</style>
