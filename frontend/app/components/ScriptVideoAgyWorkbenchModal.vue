<template>
  <dialog ref="dialogEl" class="sv-agy-dialog" @cancel.prevent="close">
    <div class="sv-agy-shell">
      <header class="sv-agy-head">
        <div class="sv-agy-head-left">
          <span class="sv-agy-icon"><Sparkles :size="17" /></span>
          <div>
            <h3>Agy Agent 工作台</h3>
            <p>
              本机独立 Agent 流水线（温会话复用 · ≤60% 自动轮换 · 零反代）
              <template v-if="readiness"> · 项目「{{ readiness.projectTitle }}」</template>
            </p>
          </div>
        </div>
        <div class="sv-agy-head-right">
          <div v-if="readiness" class="sv-ready-pills">
            <button type="button" class="sv-pill sv-pill-btn" :class="hasProjectStyle ? 'ok' : 'warn'" title="点击设置项目统一画风" @click="$emit('openStyle')">
              <Palette :size="12" /> 画风 · {{ hasProjectStyle ? readiness.stylePresetName : '未选择（点击设置）' }}
            </button>
            <span class="sv-pill" :class="{ ok: readiness.totalAssets > 0 && readiness.missingImages.length === 0 }">资产图 {{ readiness.readyImages }}/{{ readiness.totalAssets }}</span>
            <span class="sv-pill" :class="{ ok: readiness.totalAssets > 0 && readiness.missingVoices.length === 0 }">音色 {{ readiness.readyVoices }}/{{ readiness.totalCharacters }}</span>
          </div>
          <button type="button" class="btn btn-sm" @click="$emit('openAssets')">
            <Images :size="13" /> 去手动生图/配音
          </button>
          <button type="button" class="btn btn-sm" :disabled="loadingReadiness" @click="refreshAll">
            <RefreshCw :size="13" :class="{ 'agy-spin': loadingReadiness }" /> 刷新
          </button>
          <button type="button" class="btn btn-sm" aria-label="关闭" @click="close"><X :size="15" /></button>
        </div>
      </header>

      <div v-if="status && !status.enabled" class="sv-agy-banner warn" role="alert">
        <AlertCircle :size="15" /> 本机 Agy CLI 当前未启用或未登录，请先在本机终端完成 `agy login`。
      </div>

      <!-- Two-Column Kanban Layout (Same experience as Tab 03 Novel-to-Script) -->
      <div class="sv-agy-grid">
        <!-- Left Column: Stage Switcher + Episode Picker + Runtime Config -->
        <div class="sv-agy-col-left">
          <section class="card sv-agy-card">
            <BaseSegmentedControl
              v-model="activeStage"
              block
              :disabled="running"
              :options="[
                { value: 'assets', label: '① 提取资产' },
                { value: 'storyboard', label: '② 生成分镜' },
                { value: 'custody', label: '③ 托管开抽' },
              ]"
            />

            <p class="sv-stage-desc">{{ stageDescription }}</p>

            <BaseEpisodePicker
              v-model="selectedEpisodes"
              :episodes="readiness?.episodes ?? []"
              :mode="activeStage"
              :disabled="running"
            />

            <!-- Stage 2: Read-only Storyboard Skill -->
            <div v-if="activeStage === 'storyboard'" class="sv-field">
              <span class="sv-label">项目分镜 Skill（.agents/skills/）</span>
              <BaseSelect
                v-model="selectedSbSkillId"
                :options="sbSkillOptions"
                :teleport-to="dialogEl"
                :searchable="false"
                :disabled="running"
              />
              <div v-if="currentSbSkill" class="sv-skill-meta">
                <code>{{ currentSbSkill.relDir }}</code>
                <span v-if="currentSbSkill.scripts.length">· {{ currentSbSkill.scripts.join(' / ') }}</span>
              </div>
            </div>

            <!-- Stage 3: Read-only Custody Skill + Mode -->
            <template v-if="activeStage === 'custody'">
              <div class="sv-field">
                <span class="sv-label">项目托管 Skill（.agents/skills/）</span>
                <BaseSelect
                  v-model="selectedCustodySkillId"
                  :options="custodySkillOptions"
                  :teleport-to="dialogEl"
                  :searchable="false"
                  :disabled="running"
                />
                <div v-if="currentCustodySkill" class="sv-skill-meta">
                  <code>{{ currentCustodySkill.relDir }}</code>
                  <span v-if="currentCustodySkill.scripts.length">· {{ currentCustodySkill.scripts.join(' / ') }}</span>
                </div>
              </div>

              <BaseSegmentedControl
                v-model="custodyMode"
                block
                :disabled="running"
                :options="[
                  { value: 'fast-draw', label: '极速直抽（推荐）', description: '0-Token 终检通过即开抽+审帧' },
                  { value: 'polish-and-draw', label: '全量精修+开抽', description: '兼容老分镜（Pass1+盲听）' },
                  { value: 'polish-only', label: '仅精修写回', description: '不消耗视频积分' },
                ]"
              />
            </template>
          </section>

          <section class="card sv-agy-card">
            <div class="sv-field">
              <span class="sv-label">锁定本机 Agy 模型</span>
              <BaseSelect
                v-model="selectedModel"
                :options="modelOptions"
                :teleport-to="dialogEl"
                :disabled="running"
              />
            </div>

            <BaseSlider
              v-model="concurrency"
              label="全局安全并发池（防 429）"
              unit=" 路"
              :min="1"
              :max="8"
              hint="短篇复用单温会话；长篇自动分批并发且单子代理 ≤60% 上下文轮换"
              :disabled="running"
            />

            <button
              type="button"
              class="btn btn-primary sv-full-btn"
              :disabled="running || !status?.enabled || Boolean(launchBlockReason)"
              @click="launchActiveStage"
            >
              <LoaderCircle v-if="running" :size="15" class="agy-spin" />
              <Layers v-else-if="activeStage === 'assets'" :size="15" />
              <Clapperboard v-else-if="activeStage === 'storyboard'" :size="15" />
              <Play v-else :size="15" />
              {{ launchButtonLabel }}
            </button>
            <p v-if="launchBlockReason" class="sv-warn-hint">
              {{ launchBlockReason }}
              <button v-if="!hasProjectStyle && readiness" type="button" class="sv-inline-link" @click="$emit('openStyle')">立即设置风格 →</button>
            </p>
          </section>
        </div>

        <!-- Right Column: Job Switcher + Full Master/Sub-Agent Live Kanban -->
        <div class="sv-agy-col-right">
          <section v-if="recentJobs.length" class="card sv-history-bar">
            <span class="sv-label">历史 / 当前任务</span>
            <BaseSelect
              v-model="selectedJobId"
              :options="jobOptions"
              :teleport-to="dialogEl"
              :searchable="false"
              placeholder="切换查看任务"
              @update:model-value="selectRecentJob"
            />
          </section>

          <AgyJobConsole :job="activeJob" :pool="poolSnapshot" resumable @cancel="cancelActiveJob" @resume="resumeActiveJob" />
        </div>
      </div>
    </div>
  </dialog>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { AlertCircle, Clapperboard, Images, Layers, LoaderCircle, Palette, Play, RefreshCw, Sparkles, X } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import AgyJobConsole from '~/components/AgyJobConsole.vue'
import BaseEpisodePicker from '~/components/BaseEpisodePicker.vue'
import BaseSegmentedControl from '~/components/BaseSegmentedControl.vue'
import BaseSelect from '~/components/BaseSelect.vue'
import BaseSlider from '~/components/BaseSlider.vue'
import {
  agyWorkflowAPI,
  type AgyWorkflowJob,
  type AgyWorkflowSkill,
  type AgyWorkflowStatus,
  type ProjectReadinessReport,
} from '~/composables/useAgyWorkflow'
import { toastError } from '~/composables/useToast'

type WorkbenchStage = 'assets' | 'storyboard' | 'custody'

const props = defineProps<{
  open: boolean
  projectId: string
  currentEpisodeNumber: number
}>()

const emit = defineEmits<{
  close: []
  openAssets: []
  openStyle: []
  updated: []
}>()

const dialogEl = ref<HTMLDialogElement>()
const activeStage = ref<WorkbenchStage>('assets')
const status = ref<AgyWorkflowStatus | null>(null)
const readiness = ref<ProjectReadinessReport | null>(null)
const loadingReadiness = ref(false)

const sbSkills = ref<AgyWorkflowSkill[]>([])
const custodySkills = ref<AgyWorkflowSkill[]>([])
const selectedSbSkillId = ref('')
const selectedCustodySkillId = ref('')
const stageModels = ref<Record<WorkbenchStage, string>>({
  assets: 'gemini-4-neon-medium',
  storyboard: 'gemini-4-neon-high',
  custody: 'gemini-4-neon-high',
})
const selectedModel = computed({
  get: () => stageModels.value[activeStage.value],
  set: (val: string) => { stageModels.value[activeStage.value] = val },
})
const concurrency = ref(5)
const selectedEpisodes = ref<number[]>([])
const custodyMode = ref<'fast-draw' | 'polish-only' | 'polish-and-draw'>('fast-draw')

const activeJob = ref<AgyWorkflowJob | null>(null)
const recentJobs = ref<AgyWorkflowJob[]>([])
const selectedJobId = ref('')
const poolSnapshot = ref<{ activeWorkers: number; maxConcurrency: number; cooldownUntil?: string } | null>(null)

let pollTimer: ReturnType<typeof setInterval> | null = null

const running = computed(() => activeJob.value?.status === 'running')
const currentSbSkill = computed(() => sbSkills.value.find(s => s.id === selectedSbSkillId.value) ?? sbSkills.value[0] ?? null)
const currentCustodySkill = computed(() => custodySkills.value.find(s => s.id === selectedCustodySkillId.value) ?? custodySkills.value[0] ?? null)
const sbSkillOptions = computed(() => sbSkills.value.map(s => ({ value: s.id, label: s.name })))
const custodySkillOptions = computed(() => custodySkills.value.map(s => ({ value: s.id, label: s.name })))
const modelOptions = computed(() => {
  const list = status.value?.models?.length
    ? status.value.models
    : [
        { id: 'gemini-4-neon-medium', label: 'Gemini 4 Neon (Medium)' },
        { id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' },
      ]
  return list.map(m => ({ value: m.id, label: m.label }))
})
const jobOptions = computed(() => recentJobs.value.map(j => ({
  value: j.id,
  label: `${j.status === 'done' ? '✓' : j.status === 'running' ? '●' : '✕'} ${j.title} (${formatShortTime(j.createdAt)})`,
})))

const stageDescription = computed(() => (
  activeStage.value === 'assets'
    ? '独立使用本机 Agy 温会话提取全部角色/场景/道具/生物生图词与音色，自动写入当前项目资产库（不干扰站内传统模型设置）。'
    : activeStage.value === 'storyboard'
      ? '自动注入当前项目真实资产库（含群众与外观锚点），调用项目分镜 Skill 过 12 重硬门禁后免导入直写分镜卡。'
      : '新分镜默认走「极速直抽」（0-Token 终检绿灯即 N×4 开抽 + 2×3 实景审帧）；老分镜可切「全量精修+开抽」兜底。'
))

const hasProjectStyle = computed(() => Boolean(readiness.value?.stylePresetName?.trim()) && readiness.value?.stylePresetName?.trim() !== '空模板')

const launchBlockReason = computed(() => {
  if (!readiness.value) return '正在加载项目分集状态…'
  if (!hasProjectStyle.value && (activeStage.value === 'assets' || activeStage.value === 'storyboard')) {
    return '当前项目尚未选择视觉画风，请点击上方「画风 · 未选择」设置画风（如仿真人实拍 / 3D 漫剧）后再执行。'
  }
  if (selectedEpisodes.value.length === 0) return '请至少勾选 1 个可处理的分集。'
  const needsDraw = custodyMode.value === 'fast-draw' || custodyMode.value === 'polish-and-draw'
  if (activeStage.value === 'custody' && needsDraw && !readiness.value.allAssetsReady) {
    return `尚有 ${readiness.value.missingImages.length} 项缺配图、${readiness.value.missingVoices.length} 位角色缺音色；请先手动补齐资产，或切换「仅精修写回」。`
  }
  return ''
})

const launchButtonLabel = computed(() => {
  const n = selectedEpisodes.value.length
  if (running.value) return '本机 Agy Agent 正在执行中…'
  if (activeStage.value === 'assets') return `启动 Agy 提取资产（已选 ${n} 集）`
  if (activeStage.value === 'storyboard') return `启动 Agy 生成分镜并直写（已选 ${n} 集）`
  if (custodyMode.value === 'fast-draw') return `启动 Agy 极速直抽与审帧（已选 ${n} 集）`
  return custodyMode.value === 'polish-and-draw' ? `启动 Agy 全量精修并开抽（已选 ${n} 集）` : `启动 Agy 精修与盲听写回（已选 ${n} 集）`
})

function formatShortTime(iso?: string) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso.slice(11, 16) : d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
}

function defaultEpisodesForStage(stage: WorkbenchStage): number[] {
  const eps = readiness.value?.episodes ?? []
  if (stage === 'assets') return eps.filter(e => e.hasScript && (e.assetCount ?? 0) === 0).map(e => e.number)
  if (stage === 'storyboard') return eps.filter(e => e.hasScript && e.cardCount === 0).map(e => e.number)
  return eps.filter(e => e.cardCount > 0 && e.readyCardCount < e.cardCount).map(e => e.number)
}
const syncDefaultSelection = () => { selectedEpisodes.value = defaultEpisodesForStage(activeStage.value) }

async function loadSkills() {
  const [sb, cu] = await Promise.all([agyWorkflowAPI.listSkills('storyboard'), agyWorkflowAPI.listSkills('custody')])
  sbSkills.value = sb
  custodySkills.value = cu
  if (!sb.some(s => s.id === selectedSbSkillId.value) && sb[0]) selectedSbSkillId.value = sb[0].id
  if (!cu.some(s => s.id === selectedCustodySkillId.value) && cu[0]) selectedCustodySkillId.value = cu[0].id
}

async function refreshAll(resetSelection = false) {
  if (!props.projectId) return
  loadingReadiness.value = true
  try {
    status.value = await agyWorkflowAPI.status()
    if (status.value.enabled) {
      const [rd, jobs] = await Promise.all([
        agyWorkflowAPI.getReadiness(props.projectId),
        agyWorkflowAPI.listJobs({ projectId: props.projectId }),
        loadSkills(),
      ])
      readiness.value = rd
      recentJobs.value = jobs
      if (resetSelection) syncDefaultSelection()
      const currentMatch = activeJob.value ? jobs.find(j => j.id === activeJob.value?.id) : undefined
      const targetJob = currentMatch ?? jobs[0]
      if (targetJob) {
        const wasRunning = activeJob.value?.id === targetJob.id && activeJob.value?.status === 'running'
        activeJob.value = targetJob
        selectedJobId.value = targetJob.id
        if (targetJob.status === 'running') {
          startPolling(targetJob.id)
        } else {
          stopPolling()
          if (wasRunning && targetJob.status === 'done') emit('updated')
        }
      }
    }
  } catch (err) {
    toastError(err, '刷新 Agy 工作台状态失败')
  } finally {
    loadingReadiness.value = false
  }
}

watch(activeStage, () => {
  syncDefaultSelection()
})

watch(() => props.open, (visible) => {
  if (visible) {
    if (dialogEl.value && !dialogEl.value.open) dialogEl.value.showModal()
    void refreshAll(true)
  } else {
    stopPolling()
    if (dialogEl.value?.open) dialogEl.value.close()
  }
})

function close() {
  emit('close')
}

function selectRecentJob(id: string | number) {
  const found = recentJobs.value.find(j => j.id === String(id))
  if (found) {
    activeJob.value = found
    selectedJobId.value = found.id
    if (found.status === 'running') startPolling(found.id)
    else stopPolling()
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function startPolling(jobId: string) {
  stopPolling()
  pollTimer = setInterval(async () => {
    try {
      const res = await agyWorkflowAPI.getJob(jobId)
      activeJob.value = res.job
      selectedJobId.value = res.job.id
      poolSnapshot.value = res.pool
      if (res.job.status !== 'running') {
        stopPolling()
        await refreshAll(false)
        if (res.job.status === 'done') {
          const doneNums = new Set(res.job.episodeNumbers ?? [])
          if (doneNums.size > 0) {
            selectedEpisodes.value = selectedEpisodes.value.filter(n => !doneNums.has(n))
          }
          toast.success(`${res.job.title} 已完成并同步到当前项目！`)
          emit('updated')
        }
      }
    } catch {
      // ignore transient poll glitch
    }
  }, 1500)
}

async function launchActiveStage() {
  try {
    let job: AgyWorkflowJob
    if (activeStage.value === 'assets') {
      job = await agyWorkflowAPI.startAssetExtraction(props.projectId, {
        episodeNumbers: selectedEpisodes.value,
        model: selectedModel.value || undefined,
        concurrency: concurrency.value,
      })
      toast.success(`已启动 Agy 温会话提取资产（${selectedEpisodes.value.length} 集）`)
    } else if (activeStage.value === 'storyboard') {
      job = await agyWorkflowAPI.startStoryboard(props.projectId, {
        episodeNumbers: selectedEpisodes.value,
        skillId: selectedSbSkillId.value || undefined,
        model: selectedModel.value || undefined,
        concurrency: concurrency.value,
      })
      toast.success(`已启动 Agy 分镜生成（${selectedEpisodes.value.length} 集）`)
    } else {
      job = await agyWorkflowAPI.startCustody(props.projectId, {
        episodeNumbers: selectedEpisodes.value,
        mode: custodyMode.value,
        skillId: selectedCustodySkillId.value || undefined,
        model: selectedModel.value || undefined,
        concurrency: concurrency.value,
      })
      toast.success(`已启动 Agy 托管流程（${selectedEpisodes.value.length} 集）`)
    }
    activeJob.value = job
    selectedJobId.value = job.id
    recentJobs.value = [job, ...recentJobs.value.filter(j => j.id !== job.id)]
    startPolling(job.id)
  } catch (err) {
    toastError(err, '启动 Agy 任务失败')
  }
}

async function cancelActiveJob(jobId: string) {
  try {
    await agyWorkflowAPI.cancelJob(jobId)
    stopPolling()
    activeJob.value = (await agyWorkflowAPI.getJob(jobId)).job
    toast.info('已停止当前 Agy 任务')
  } catch (err) { toastError(err, '停止任务失败') }
}
async function resumeActiveJob(jobId: string) {
  try {
    const job = await agyWorkflowAPI.resumeJob(jobId)
    activeJob.value = job
    selectedJobId.value = job.id
    recentJobs.value = [job, ...recentJobs.value.filter(j => j.id !== job.id)]
    startPolling(job.id)
    toast.success('已从断点续跑，自动跳过已落盘进度')
  } catch (err) { toastError(err, '断点续跑失败') }
}

onBeforeUnmount(stopPolling)
</script>

<style scoped>
.sv-agy-dialog { margin: auto; padding: 0; border: 0; background: transparent; width: min(1260px, calc(100vw - 28px)); max-height: 92vh; }
.sv-agy-dialog::backdrop { background: rgba(2, 8, 16, .72); backdrop-filter: blur(5px); }
.sv-agy-shell { display: flex; flex-direction: column; height: min(88vh, 860px); overflow: hidden; border-radius: 16px; border: 1px solid var(--border-strong, var(--border)); background: var(--surface-base, var(--bg-0)); color: var(--text-1); box-shadow: 0 28px 80px rgba(0, 0, 0, .55); }
.sv-agy-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; padding: 13px 18px; border-bottom: 1px solid var(--border); background: var(--surface-raised, var(--bg-1)); flex-shrink: 0; }
.sv-agy-head-left { display: flex; align-items: center; gap: 11px; }
.sv-agy-icon { width: 34px; height: 34px; border-radius: 10px; display: inline-flex; align-items: center; justify-content: center; background: var(--accent-bg); border: 1px solid var(--border); color: var(--accent-text, var(--accent)); }
.sv-agy-head h3 { margin: 0; font-size: 15px; font-weight: 700; color: var(--text-0, var(--text-1)); }
.sv-agy-head p { margin: 2px 0 0; font-size: 12px; color: var(--text-3); }
.sv-agy-head-right { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.sv-ready-pills { display: flex; gap: 6px; }
.sv-pill { font-size: 11px; font-weight: 600; padding: 3px 9px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-0)); color: var(--text-3); }
.sv-pill-btn { cursor: pointer; display: inline-flex; align-items: center; gap: 5px; font-family: inherit; transition: filter .15s ease, border-color .15s ease; }
.sv-pill-btn:hover { filter: brightness(1.15); }
.sv-pill.ok { color: #34d399; border-color: rgba(52, 211, 153, .45); background: rgba(52, 211, 153, .1); }
.sv-pill.warn { color: #f59e0b; border-color: rgba(245, 158, 11, .5); background: rgba(245, 158, 11, .12); }
.sv-agy-banner { margin: 12px 18px 0; display: flex; align-items: center; gap: 8px; padding: 9px 13px; border-radius: 10px; font-size: 12px; border: 1px solid var(--action-danger, #f59e0b); background: var(--action-danger-bg, rgba(245, 158, 11, .1)); flex-shrink: 0; }
.sv-agy-grid { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 18px 18px; display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 16px; align-items: start; }
@media (max-width: 980px) { .sv-agy-grid { grid-template-columns: 1fr; } }
.sv-agy-col-left, .sv-agy-col-right { display: flex; flex-direction: column; gap: 14px; min-width: 0; }
.sv-agy-card { padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
.sv-stage-desc { margin: 0; font-size: 12px; color: var(--text-3); line-height: 1.5; }
.sv-field { display: flex; flex-direction: column; gap: 6px; }
.sv-label { font-size: 12px; font-weight: 600; color: var(--text-2, var(--text-1)); }
.sv-skill-meta { font-size: 11px; color: var(--text-3); display: flex; flex-wrap: wrap; gap: 4px; align-items: center; line-height: 1.4; }
.sv-skill-meta code { font-size: 11px; padding: 1px 6px; border-radius: 5px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); color: var(--text-2, var(--text-1)); }
.sv-full-btn { width: 100%; justify-content: center; padding: 10px 14px; font-weight: 700; }
.sv-warn-hint { margin: 0; font-size: 11.5px; color: #f59e0b; line-height: 1.45; }
.sv-inline-link { border: 0; background: none; padding: 0 2px; font: inherit; font-weight: 700; color: var(--accent-text, var(--accent)); cursor: pointer; text-decoration: underline; }
.sv-history-bar { padding: 10px 14px; display: flex; align-items: center; gap: 12px; }
.sv-history-bar > :last-child { flex: 1; }
.agy-spin { animation: agySpin 1s linear infinite; }
@keyframes agySpin { to { transform: rotate(360deg); } }
</style>
