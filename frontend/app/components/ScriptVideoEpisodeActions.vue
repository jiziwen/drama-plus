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
      <button
        type="button"
        class="btn btn-ghost btn-sm ep-settings-summary"
        :disabled="disabled"
        title="点击打开项目设置调整资产提取模板、分镜模板、打斗提示与附加说明"
        @click="emit('open-settings')"
      >
        <SlidersHorizontal :size="12" aria-hidden="true" />
        <span>{{ settingsSummary }}</span>
      </button>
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
            v-if="canApplyStaleStoryboard && storyboardProgress"
            type="button"
            class="btn btn-primary btn-sm"
            :disabled="disabled || extractionRunning || applyingStale"
            @click="emit('apply-stale', storyboardProgress.jobId)"
          >
            {{ applyingStale ? '正在采用…' : `采用已生成的 ${staleCardCount} 段分镜` }}
          </button>
          <button
            v-else-if="canRetryCurrentSegment && storyboardProgress"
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
          :class="{ 'btn-primary': !showReExtractLabel }"
          :disabled="disabled || !hasScript || extractionRunning || textRunning"
          @click="onClickExtractEpisode"
        >
          <LoaderCircle v-if="extractionRunning" :size="14" class="animate-spin" aria-hidden="true" />
          <Sparkles v-else :size="14" aria-hidden="true" />
          {{ extractionRunning ? '正在提取本集资产…' : showReExtractLabel ? '重新提取本集资产' : '提取本集资产' }}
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
        <button
          v-if="showBatchExtractionButton"
          type="button"
          class="btn"
          :disabled="disabled || !unstartedPendingExtractionCount"
          :title="batchExtractionTitle"
          @click="emit('extract-all-episodes')"
        >
          <LoaderCircle v-if="(runningExtractionCount ?? 0) > 0 && !unstartedPendingExtractionCount" :size="14" class="animate-spin" aria-hidden="true" />
          <Sparkles v-else :size="14" aria-hidden="true" />
          {{ batchExtractionLabel }}
        </button>
        <button
          v-if="(runningExtractionCount ?? 0) > 1"
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="extractionCanceling"
          @click="emit('cancel-all-extractions')"
        >
          {{ extractionCanceling ? '正在停止…' : `停止全部（${runningExtractionCount}）` }}
        </button>
        <span v-if="showReExtractLabel && !extractionRunning" class="ep-ready-pill">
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
        <template v-if="!textRunning && canApplyStaleStoryboard && storyboardProgress">
          <button
            type="button"
            class="btn btn-primary"
            :disabled="disabled || extractionRunning || applyingStale"
            @click="emit('apply-stale', storyboardProgress.jobId)"
          >
            <LoaderCircle v-if="applyingStale" :size="14" class="animate-spin" aria-hidden="true" />
            <Clapperboard v-else :size="14" aria-hidden="true" />
            {{ applyingStale ? '正在采用分镜…' : `采用已生成的 ${staleCardCount} 段分镜` }}
          </button>
          <button
            type="button"
            class="btn btn-ghost"
            :disabled="disabled || !hasScript || !assetExtractionReady || extractionRunning || applyingStale"
            @click="emit('generate-storyboard', { restartFromScript: true })"
          >
            从第 1 段重新生成
          </button>
        </template>
        <template v-else-if="!textRunning && hasResumableStoryboard && storyboardProgress">
          <button
            type="button"
            class="btn btn-primary"
            :disabled="disabled || !hasScript || !assetExtractionReady || extractionRunning"
            :title="!assetExtractionReady ? '请先提取本集资产，核对后再生成分镜' : ''"
            @click="emit('generate-storyboard', canRetryCurrentSegment
              ? { resumeFromJobId: storyboardProgress.jobId, retryCurrentSegment: true }
              : { resumeFromJobId: storyboardProgress.jobId })"
          >
            <Clapperboard :size="14" aria-hidden="true" />
            {{ resumePrimaryLabel }}
          </button>
          <button
            type="button"
            class="btn btn-ghost"
            :disabled="disabled || !hasScript || !assetExtractionReady || extractionRunning"
            @click="emit('generate-storyboard', { restartFromScript: true })"
          >
            从第 1 段重新生成
          </button>
        </template>
        <button
          v-else
          type="button"
          class="btn"
          :class="{ 'btn-primary': assetExtractionReady }"
          :disabled="disabled || !hasScript || !assetExtractionReady || textRunning || extractionRunning"
          :title="!assetExtractionReady ? '请先提取本集资产，核对后再生成分镜' : ''"
          @click="emit('generate-storyboard', { restartFromScript: hasStoppedStoryboard })"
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
        <button
          v-if="showBatchStoryboardButton"
          type="button"
          class="btn"
          :disabled="disabled || !unstartedPendingStoryboardCount"
          :title="batchStoryboardTitle"
          @click="emit('generate-all-storyboards')"
        >
          <LoaderCircle v-if="(runningStoryboardCount ?? 0) > 0 && !unstartedPendingStoryboardCount" :size="14" class="animate-spin" aria-hidden="true" />
          <Clapperboard v-else :size="14" aria-hidden="true" />
          {{ batchStoryboardLabel }}
        </button>
        <button
          v-if="(runningStoryboardCount ?? 0) > (textRunning ? 1 : 0)"
          type="button"
          class="btn btn-ghost btn-sm"
          :disabled="batchStoryboardCanceling"
          @click="emit('cancel-all-storyboards')"
        >
          {{ batchStoryboardCanceling ? '正在停止…' : `停止全部（${runningStoryboardCount}）` }}
        </button>
        <span v-if="otherRunningStoryboardCount > 0" class="ep-concurrent-pill">
          <LoaderCircle :size="12" class="animate-spin" aria-hidden="true" />后台另有 {{ otherRunningStoryboardCount }} 集分镜生成中
        </span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { AlertCircle, Check, Clapperboard, LoaderCircle, MonitorPlay, SlidersHorizontal, Sparkles } from 'lucide-vue-next'
import {
  customStoryboardTemplateId,
  type ScriptVideoStoryboardMode,
  type ScriptVideoStoryboardTemplate,
} from '../../../backend/src/services/script-video-storyboard-mode'
import {
  customCombatTemplateId,
  DEFAULT_SCRIPT_VIDEO_COMBAT_MODE,
  type ScriptVideoCombatMode,
  type ScriptVideoCombatTemplate,
} from '../../../backend/src/services/script-video-combat-mode'
import {
  customAssetExtractionTemplateId,
  DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE,
  type ScriptVideoAssetExtractionMode,
  type ScriptVideoAssetExtractionTemplate,
} from '../../../backend/src/services/script-video-asset-extraction-mode'
import type { ScriptVideoClientJob, ScriptVideoJobProgress } from '~/utils/scriptVideoClient'

export type TextModelChoice = {
  key: string
  model: string
  label?: string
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
  staleResult?: boolean
  staleCardCount?: number
  storyboardMode?: ScriptVideoStoryboardMode
}

export type GenerateStoryboardPayload = {
  resumeFromJobId?: string
  retryCurrentSegment?: boolean
  restartFromScript?: boolean
  confirmedRestart?: boolean
}

const props = defineProps<{
  episodeId: string
  hasScript: boolean
  hasStoryboard: boolean
  assetExtractionReady: boolean
  hasEpisodeAssets?: boolean
  disabled?: boolean
  textOptions: readonly TextModelChoice[]
  textSelection: string
  storyboardMode: ScriptVideoStoryboardMode
  customTemplates?: readonly ScriptVideoStoryboardTemplate[]
  assetExtractionMode?: ScriptVideoAssetExtractionMode
  customAssetExtractionTemplates?: readonly ScriptVideoAssetExtractionTemplate[]
  combatEnabled: boolean
  combatMode?: ScriptVideoCombatMode
  customCombatTemplates?: readonly ScriptVideoCombatTemplate[]
  extractionJob?: EpisodeExtractionJob | null
  episodeCount?: number
  pendingExtractionCount?: number
  unstartedPendingExtractionCount?: number
  runningExtractionCount?: number
  extractionCanceling?: boolean
  pendingStoryboardCount?: number
  unstartedPendingStoryboardCount?: number
  runningStoryboardCount?: number
  batchStoryboardCanceling?: boolean
  textRunning: boolean
  textCancelRequested?: boolean
  applyingStale?: boolean
  textStatusText?: string
  storyboardProgress?: EpisodeStoryboardProgress
  storyboardProgressText?: string
  aiError?: string
  aiErrorSummary?: string
}>()

const emit = defineEmits<{
  'update:textSelection': [value: string]
  'extract-episode': [options?: { restartJobId?: string }]
  'extract-all-episodes': []
  'resume-extraction': [jobId?: string]
  'cancel-extraction': [jobId?: string]
  'cancel-all-extractions': []
  'generate-storyboard': [options?: GenerateStoryboardPayload]
  'generate-all-storyboards': []
  'cancel-all-storyboards': []
  'apply-stale': [jobId: string]
  'cancel-storyboard': []
  'open-production': []
  'view-error': []
  'open-settings': []
}>()

const settingsSummary = computed(() => {
  const mode = props.storyboardMode
  let storyboardLabel = '修仙分镜'
  if (mode === 'original') {
    storyboardLabel = '原有分镜'
  } else if (mode && mode !== 'cultivation') {
    const id = customStoryboardTemplateId(mode)
    const found = id ? props.customTemplates?.find(item => item.id === id) : undefined
    storyboardLabel = found ? found.name : '自定义分镜'
  }
  const assetMode = props.assetExtractionMode ?? DEFAULT_SCRIPT_VIDEO_ASSET_EXTRACTION_MODE
  let assetLabel = ''
  if (assetMode !== 'builtin') {
    const id = customAssetExtractionTemplateId(assetMode)
    const found = id ? props.customAssetExtractionTemplates?.find(item => item.id === id) : undefined
    assetLabel = found ? `提取·${found.name}` : '自定义提取'
  }
  const combatMode = props.combatMode ?? DEFAULT_SCRIPT_VIDEO_COMBAT_MODE
  let combatLabel = '打斗关'
  if (props.combatEnabled) {
    if (combatMode === 'builtin') {
      combatLabel = '内置打斗'
    } else {
      const id = customCombatTemplateId(combatMode)
      const found = id ? props.customCombatTemplates?.find(item => item.id === id) : undefined
      combatLabel = found ? `打斗·${found.name}` : '自定义打斗'
    }
  }
  return [assetLabel, storyboardLabel, combatLabel].filter(Boolean).join(' · ')
})

const defaultTextLabel = computed(() => {
  const first = props.textOptions[0]
  return first ? `默认（${first.label || first.model}）` : '默认文字模型'
})

const showReExtractLabel = computed(() => props.assetExtractionReady && props.hasEpisodeAssets !== false)
const extractionRunning = computed(() => props.extractionJob?.status === 'running')
const extractionResumable = computed(() => props.extractionJob?.status === 'failed' && !!props.extractionJob.resumable)
const otherRunningCount = computed(() =>
  Math.max(0, (props.runningExtractionCount ?? 0) - (extractionRunning.value ? 1 : 0)),
)
const otherRunningStoryboardCount = computed(() =>
  Math.max(0, (props.runningStoryboardCount ?? 0) - (props.textRunning ? 1 : 0)),
)
const showBatchExtractionButton = computed(() =>
  (props.episodeCount ?? 1) > 1 || (props.pendingExtractionCount ?? 0) > 0 || (props.runningExtractionCount ?? 0) > 0,
)
const batchExtractionLabel = computed(() => {
  const running = props.runningExtractionCount ?? 0
  const unstarted = props.unstartedPendingExtractionCount ?? 0
  const pending = props.pendingExtractionCount ?? 0
  if (running > 0 && !unstarted) return `一键提取中（${running} 集）`
  if (pending > 0) return `一键提取全部资产（${pending} 集）`
  return '一键提取全部资产'
})
const batchExtractionTitle = computed(() => {
  const pending = props.pendingExtractionCount ?? 0
  const unstarted = props.unstartedPendingExtractionCount ?? 0
  if (unstarted > 0) return '按每集逐集并发提取所有待提取分集的资产，无需逐集点入'
  if ((props.runningExtractionCount ?? 0) > 0) return '所有待提取分集已在后台并发提取中'
  return pending === 0 ? '所有有剧本的分集资产均已提取' : ''
})
const showBatchStoryboardButton = computed(() =>
  (props.episodeCount ?? 1) > 1 || (props.pendingStoryboardCount ?? 0) > 0 || (props.runningStoryboardCount ?? 0) > 0,
)
const batchStoryboardLabel = computed(() => {
  const running = props.runningStoryboardCount ?? 0
  const unstarted = props.unstartedPendingStoryboardCount ?? 0
  const pending = props.pendingStoryboardCount ?? 0
  if (running > 0 && !unstarted) return `一键生成分镜中（${running} 集）`
  if (pending > 0) return `一键生成全部分镜（${pending} 集）`
  return '一键生成全部分镜'
})
const batchStoryboardTitle = computed(() => {
  const unstarted = props.unstartedPendingStoryboardCount ?? 0
  if (unstarted > 0) return '按每集逐集并发生成所有已提取资产分集的分镜，无需逐集点入'
  if ((props.runningStoryboardCount ?? 0) > 0) return '所有可生成分镜的分集已在后台运行中'
  if ((props.pendingExtractionCount ?? 0) > 0) return '请先一键提取资产，再一键生成全部分镜'
  return '所有已提取资产的分集均已生成分镜'
})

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

const savedSegments = computed(() => props.storyboardProgress?.progress?.completed ?? 0)
const staleCardCount = computed(() => props.storyboardProgress?.staleCardCount ?? 0)
const canApplyStaleStoryboard = computed(() =>
  !props.textRunning &&
  props.storyboardProgress?.status === 'failed' &&
  props.storyboardProgress.code === 'STALE' &&
  !!props.storyboardProgress.staleResult &&
  staleCardCount.value > 0,
)
const hasStoppedStoryboard = computed(() =>
  props.storyboardProgress?.status === 'failed' ||
  props.storyboardProgress?.status === 'canceled' ||
  !!props.aiError,
)
const canRetryCurrentSegment = computed(() =>
  !props.textRunning &&
  props.storyboardProgress?.status === 'failed' &&
  props.storyboardProgress.resumable &&
  props.storyboardProgress.code === 'STORYBOARD_REPAIRS_EXHAUSTED' &&
  (props.storyboardProgress.progress.batchSize ?? 0) >= 1,
)
const canResumeStoryboard = computed(() =>
  !props.textRunning &&
  (props.storyboardProgress?.status === 'failed' || props.storyboardProgress?.status === 'canceled') &&
  !!props.storyboardProgress.resumable &&
  props.storyboardProgress.code !== 'STORYBOARD_REPAIRS_EXHAUSTED' &&
  props.storyboardProgress.code !== 'STALE' &&
  props.storyboardProgress.code !== 'STORYBOARD_SKILL_CHANGED',
)
const hasResumableStoryboard = computed(() => canRetryCurrentSegment.value || canResumeStoryboard.value)
const resumePrimaryLabel = computed(() => {
  const saved = savedSegments.value
  if (canRetryCurrentSegment.value) {
    return saved > 0 ? `继续修复第 ${saved + 1} 段（已存 ${saved} 段）` : '继续修复当前段'
  }
  return saved > 0 ? `从第 ${saved + 1} 段继续生成（已存 ${saved} 段）` : '从断点继续生成'
})

const storyboardBanner = computed(() => {
  if (props.textRunning) return props.textStatusText || '正在生成本集分镜…'
  if (canApplyStaleStoryboard.value) {
    return `生成期间本集素材有更新，已生成的 ${staleCardCount.value} 段分镜已保留，可直接采用到视频制作列表。`
  }
  if (props.storyboardProgress?.status === 'canceled' && props.storyboardProgress.resumable) {
    return props.storyboardProgressText || (savedSegments.value > 0
      ? `已取消，已保存 ${savedSegments.value} 段断点，可从第 ${savedSegments.value + 1} 段继续。`
      : '上次分镜生成已暂停，可从断点继续。')
  }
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
  gap: 8px 12px;
}
.ep-settings-summary {
  margin-left: auto;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11.5px;
  color: var(--text-2);
  max-width: 100%;
}
.ep-settings-summary span {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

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
