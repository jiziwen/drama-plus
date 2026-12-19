<template>
  <div class="agy-novel-ws">
    <!-- Status & Top CTA Banner -->
    <section class="agy-ws-bar card">
      <div class="agy-ws-bar-info">
        <span class="agy-badge-dot" :class="{ online: status?.enabled }" />
        <div>
          <div class="agy-ws-bar-title">
            本机 Agy Agent 剧本流水线
            <span class="agy-tag">{{ status?.enabled ? '本机已就绪 · 零反代' : '本机 Agy 不可用' }}</span>
          </div>
          <p class="agy-ws-bar-sub">
            直接读取项目 <code>.agents/skills/</code> 中的小说转剧本 Skill，交由本机 Agy Agent 原生调度脚本与子代理生成标准剧本，完成后一键直推「04 剧本转视频」。
          </p>
        </div>
      </div>
      <div class="agy-ws-bar-actions">
        <button
          type="button"
          class="btn btn-primary"
          :disabled="!canPush || pushing"
          @click="pushToScriptVideo"
        >
          <LoaderCircle v-if="pushing" :size="15" class="agy-spin" />
          <ArrowRight v-else :size="15" />
          {{ pushing ? '正在写入新项目…' : '推送至「04 剧本转视频」（新建项目）' }}
        </button>
      </div>
    </section>

    <div class="agy-ws-grid">
      <!-- Left Column: Novel Input + Custom Skill + Agy Config -->
      <div class="agy-ws-col">
        <section class="card agy-panel">
          <div class="agy-panel-head">
            <h2>1. 小说原文与项目设置</h2>
            <span class="agy-panel-hint">支持粘贴或拖入 .txt / .md</span>
          </div>

          <div class="agy-two-col">
            <BaseInput v-model="dramaName" label="剧名 / 新项目名称" placeholder="例如：这族谱怎么越看越不对劲" :disabled="running" clearable />
            <BaseInput v-model="episodeHint" label="分集要求（可选）" placeholder="例如：先转第 1 集，约 4-6 个 30 秒场次" :disabled="running" />
          </div>

          <div v-if="stylePresetOptions.length" class="agy-field-row">
            <span class="agy-field-label">短剧视觉类型 / 画风预设（必选 · 自动贯穿项目、资产与分镜画质头）</span>
            <BaseSelect v-model="selectedStyleId" :options="stylePresetOptions" placeholder="请选择短剧视觉类型 / 画风预设（必选）" :searchable="stylePresetOptions.length > 6" :disabled="running" />
            <p v-if="currentStylePreset?.description" class="agy-skill-desc">{{ currentStylePreset.description }}</p>
            <p v-else-if="!currentStylePreset" class="agy-style-warn">请先明确选择本剧画风（如「仿真人实拍」或「3D 漫剧」），未选前无法启动转剧本或推送项目。</p>
          </div>

          <BaseFileDropzone
            :file-name="uploadedNovel ? `${uploadedNovel.fileName} (${uploadedNovel.totalChars.toLocaleString()} 字 · ${uploadedNovel.totalChapters} 章)` : uploadedFileName"
            :disabled="running || uploadingNovel"
            hint="支持几百万字整本 .txt / .md 直传后端拆章切片（不卡浏览器）"
            @select="onFileSelected"
            @clear="clearUploadedFile"
          />

          <div v-if="uploadedNovel" class="agy-upload-index">
            <div class="agy-upload-summary">
              <span>已由后端 0-Token 建好 <strong>{{ uploadedNovel.totalChapters }}</strong> 章索引（共 {{ uploadedNovel.totalChars.toLocaleString() }} 字），运行时按 ~2.2 万字滚动窗口规划并物理切片，每子代理严控 ≤60% 上下文。</span>
            </div>
            <div class="agy-two-col">
              <BaseInput v-model="chapterStartInput" label="起始章节（默认第 1 章）" type="number" placeholder="1" :disabled="running" />
              <BaseInput v-model="chapterEndInput" :label="`结束章节（共 ${uploadedNovel.totalChapters} 章，留空全本）`" type="number" :placeholder="String(uploadedNovel.totalChapters)" :disabled="running" />
            </div>
          </div>

          <BaseTextarea
            v-if="!uploadedNovel"
            v-model="novelText"
            label="小说原文内容（短篇可直接粘贴，长篇建议拖入上方文件）"
            placeholder="请在此粘贴一段小说原文，或通过上方拖入几百万字小说文件…"
            :rows="8"
            show-count
            :disabled="running"
          />

          <BaseTextarea
            v-model="adaptationNotes"
            label="额外改编说明（可选）"
            placeholder="例如：保留原著吐槽幽默感；实名实体无需虚拟化"
            :rows="2"
            :disabled="running"
          />
        </section>

        <section class="card agy-panel">
          <div class="agy-panel-head">
            <h2>2. 选择项目 Skill 与本机 Agy 调度</h2>
            <button type="button" class="btn btn-sm" :disabled="running" @click="loadSkills(true)">
              <RefreshCw :size="13" /> 刷新项目 Skill
            </button>
          </div>

          <div class="agy-field-row">
            <span class="agy-field-label">小说转剧本 Skill（仅读取项目 .agents/skills/）</span>
            <BaseSelect
              v-model="selectedSkillId"
              :options="skillOptions"
              placeholder="选择项目中的小说转剧本 Skill"
              :searchable="skillOptions.length > 6"
              :disabled="running"
            />
            <div v-if="currentSkill" class="agy-skill-meta">
              <p class="agy-skill-desc">{{ currentSkill.description }}</p>
              <div class="agy-skill-chips">
                <span class="agy-skill-chip">{{ currentSkill.relDir }}</span>
                <span v-if="currentSkill.scripts.length" class="agy-skill-chip">
                  配套脚本：{{ currentSkill.scripts.join(' · ') }}
                </span>
              </div>
            </div>
            <p v-else class="agy-skill-desc">项目 <code>.agents/skills/</code> 下暂无属于「小说转剧本」的 Skill。</p>
          </div>

          <div class="agy-field-row">
            <span class="agy-field-label">锁定 Agy 模型</span>
            <BaseSelect
              v-model="selectedModel"
              :options="modelOptions"
              placeholder="选择模型"
              :disabled="running"
            />
          </div>

          <BaseSlider
            v-model="concurrency"
            label="全局安全并发池（防 429）"
            unit=" 路"
            :min="1"
            :max="8"
            hint="建议 4–6 路；遇 429 自动解析冷却时间并排队续跑"
            :disabled="running"
          />

          <button
            type="button"
            class="btn btn-primary agy-launch-btn"
            :disabled="running || uploadingNovel || !status?.enabled || !currentSkill || !dramaName.trim() || (!uploadedNovel && novelText.trim().length < 20)"
            @click="startConvert"
          >
            <LoaderCircle v-if="running" :size="16" class="agy-spin" />
            <Sparkles v-else :size="16" />
            {{ running ? '本机 Agy Agent 正在生成并校验…' : '启动本机 Agy Agent 生成标准剧本' }}
          </button>
        </section>
      </div>

      <!-- Right Column: Live Master/Sub-Agent Console + Output Script & Assets -->
      <div class="agy-ws-col">
        <!-- Recent jobs switcher -->
        <section v-if="recentJobs.length" class="card agy-history-bar">
          <span class="agy-field-label">历史 / 当前任务</span>
          <BaseSelect
            v-model="selectedJobId"
            :options="jobOptions"
            placeholder="切换查看任务"
            :searchable="false"
            @update:model-value="selectRecentJob"
          />
        </section>

        <AgyJobConsole :job="activeJob" :pool="poolSnapshot" resumable @cancel="cancelActiveJob" @resume="resumeActiveJob" />

        <!-- Script & Asset Output Preview -->
        <section class="card agy-panel">
          <div class="agy-panel-head">
            <h2>3. 产出验收（9 重门禁通过即可直推）</h2>
            <BaseSegmentedControl
              v-model="outputTab"
              :options="[
                { value: 'script', label: `标准剧本 (${outputEpisodes.length} 集)` },
                { value: 'assets', label: `预识别资产 (${outputAssets.length} 项)` },
              ]"
            />
          </div>

          <div v-if="outputTab === 'script'">
            <BaseTextarea
              v-model="outputScriptText"
              placeholder="等待 Agy Agent 生成并通过 9 重硬校验后，在此呈现可微调的 V6.4 标准剧本…"
              :rows="14"
              mono
              show-count
              :disabled="running"
            />
          </div>

          <div v-else class="agy-asset-preview-list">
            <div v-for="a in outputAssets" :key="`${a.kind}:${a.name}`" class="agy-asset-preview-item">
              <span class="agy-kind-chip">{{ kindLabel(a.kind) }}</span>
              <strong>{{ a.name }}</strong>
              <span v-if="a.voice" class="agy-voice-preview">{{ a.voice }}</span>
            </div>
            <p v-if="!outputAssets.length" class="agy-empty-note">
              生成标准剧本后，此处列出将带入「04 剧本转视频」待你手动处理配图与音色的全部资产。
            </p>
          </div>
        </section>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ArrowRight, LoaderCircle, RefreshCw, Sparkles } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import AgyJobConsole from '~/components/AgyJobConsole.vue'
import BaseFileDropzone from '~/components/BaseFileDropzone.vue'
import BaseInput from '~/components/BaseInput.vue'
import BaseSegmentedControl from '~/components/BaseSegmentedControl.vue'
import BaseSelect from '~/components/BaseSelect.vue'
import BaseSlider from '~/components/BaseSlider.vue'
import BaseTextarea from '~/components/BaseTextarea.vue'
import {
  agyWorkflowAPI,
  type AgyStylePresetOption,
  type AgyWorkflowJob,
  type AgyWorkflowSkill,
  type AgyWorkflowStatus,
  type UploadedNovelSummary,
} from '~/composables/useAgyWorkflow'
import { toastError } from '~/composables/useToast'

const { interfaceLink } = useStudioInterface()

const status = ref<AgyWorkflowStatus | null>(null)
const skills = ref<AgyWorkflowSkill[]>([])
const stylePresets = ref<AgyStylePresetOption[]>([])
const selectedStyleId = ref('')
const selectedSkillId = ref('')
const selectedModel = ref('gemini-4-neon-high')
const concurrency = ref(5)

const dramaName = ref('')
const episodeHint = ref('')
const uploadedFileName = ref('')
const uploadedNovel = ref<UploadedNovelSummary | null>(null)
const uploadingNovel = ref(false)
const chapterStartInput = ref('1')
const chapterEndInput = ref('')
const novelText = ref('')
const adaptationNotes = ref('')

const activeJob = ref<AgyWorkflowJob | null>(null)
const recentJobs = ref<AgyWorkflowJob[]>([])
const selectedJobId = ref('')
const poolSnapshot = ref<{ activeWorkers: number; maxConcurrency: number; cooldownUntil?: string } | null>(null)
const outputTab = ref<'script' | 'assets'>('script')
const outputScriptText = ref('')
const pushing = ref(false)

let pollTimer: ReturnType<typeof setInterval> | null = null

const running = computed(() => activeJob.value?.status === 'running')
const currentSkill = computed(() => skills.value.find(s => s.id === selectedSkillId.value) ?? skills.value[0] ?? null)
const currentStylePreset = computed(() => stylePresets.value.find(s => s.id === selectedStyleId.value) ?? null)
const stylePresetOptions = computed(() => stylePresets.value.map(s => ({ value: s.id, label: s.name })))
const skillOptions = computed(() => skills.value.map(s => ({ value: s.id, label: s.name })))
const modelOptions = computed(() => {
  const list = status.value?.models?.length
    ? status.value.models
    : [{ id: 'gemini-4-neon-high', label: 'Gemini 4 Neon (High)' }]
  return list.map(m => ({ value: m.id, label: m.label }))
})
const jobOptions = computed(() => recentJobs.value.map(j => ({
  value: j.id,
  label: `${j.status === 'done' ? '✓' : j.status === 'running' ? '●' : '✕'} ${j.title} (${j.createdAt.slice(11, 16)})`,
})))
const outputEpisodes = computed(() => Array.isArray(activeJob.value?.result?.episodes) ? activeJob.value!.result!.episodes : [])
const outputAssets = computed(() => Array.isArray(activeJob.value?.result?.assets) ? activeJob.value!.result!.assets : [])
const canPush = computed(() => Boolean(outputScriptText.value.trim()) && !running.value)

function kindLabel(kind: string) {
  return ({ character: '人物', scene: '场景', prop: '道具', creature: '生物' } as Record<string, string>)[kind] || kind
}

async function loadSkills(notify = false) {
  try {
    skills.value = await agyWorkflowAPI.listSkills('novel')
    if (!skills.value.some(s => s.id === selectedSkillId.value) && skills.value[0]) {
      selectedSkillId.value = skills.value[0].id
    }
    if (notify) toast.success(`已刷新项目 Skill（共识别 ${skills.value.length} 个小说转剧本 Skill）`)
  } catch (err) {
    toastError(err, '读取项目 Skill 失败')
  }
}

async function loadInitial() {
  try {
    status.value = await agyWorkflowAPI.status()
    if (status.value.defaultModel) selectedModel.value = status.value.defaultModel
    if (status.value.enabled) {
      const [presets] = await Promise.all([agyWorkflowAPI.listStylePresets(), loadSkills()])
      stylePresets.value = presets
      recentJobs.value = await agyWorkflowAPI.listJobs({ kind: 'novel-to-script' })
      if (recentJobs.value[0]) {
        applyJob(recentJobs.value[0], true)
        if (recentJobs.value[0].status === 'running') startPolling(recentJobs.value[0].id)
      }
    }
  } catch (err) {
    toastError(err, '读取本机 Agy 状态失败')
  }
}

function extractJobDramaName(job: AgyWorkflowJob): string {
  if (typeof job.result?.dramaName === 'string' && job.result.dramaName.trim()) return job.result.dramaName.trim()
  return job.title.replace(/^小说转剧本\s*[·:：]\s*/u, '').trim()
}

function applyJob(job: AgyWorkflowJob, syncForm = false) {
  const switched = activeJob.value?.id !== job.id
  activeJob.value = job
  selectedJobId.value = job.id
  if (job.stylePreset?.id && stylePresets.value.some(p => p.id === job.stylePreset!.id)) selectedStyleId.value = job.stylePreset.id
  if (syncForm) {
    if (job.skillId && skills.value.some(s => s.id === job.skillId)) selectedSkillId.value = job.skillId
    if (job.model) selectedModel.value = job.model
    if (job.concurrency >= 1 && job.concurrency <= 8) concurrency.value = job.concurrency
  }
  const jobDrama = extractJobDramaName(job)
  if (jobDrama && (syncForm || !dramaName.value.trim())) dramaName.value = jobDrama
  if (typeof job.result?.scriptText === 'string' && job.result.scriptText.trim()) outputScriptText.value = job.result.scriptText
  else if (switched) outputScriptText.value = ''
}

function selectRecentJob(id: string | number) {
  const found = recentJobs.value.find(j => j.id === String(id))
  if (!found) return
  applyJob(found, true)
  if (found.status === 'running') startPolling(found.id)
}

async function onFileSelected(file: File) {
  uploadingNovel.value = true
  try {
    const summary = await agyWorkflowAPI.uploadNovelFile(file)
    uploadedNovel.value = summary
    uploadedFileName.value = summary.fileName
    chapterStartInput.value = '1'
    chapterEndInput.value = String(summary.totalChapters)
    novelText.value = ''
    if (!dramaName.value.trim()) dramaName.value = file.name.replace(/\.[^.]+$/u, '')
    toast.success(`已上传「${summary.fileName}」：共 ${summary.totalChars.toLocaleString()} 字 / ${summary.totalChapters} 章`)
  } catch (err) { toastError(err, '上传小说文件失败') } finally { uploadingNovel.value = false }
}

function clearUploadedFile() {
  uploadedFileName.value = ''; uploadedNovel.value = null; chapterStartInput.value = '1'; chapterEndInput.value = ''
}

function stopPolling() {
  if (pollTimer) { clearInterval(pollTimer); pollTimer = null }
}

function startPolling(jobId: string) {
  stopPolling()
  pollTimer = setInterval(async () => {
    try {
      const res = await agyWorkflowAPI.getJob(jobId)
      poolSnapshot.value = res.pool
      applyJob(res.job)
      if (res.job.status !== 'running') {
        stopPolling()
        recentJobs.value = await agyWorkflowAPI.listJobs({ kind: 'novel-to-script' })
        if (res.job.status === 'done') toast.success('标准剧本生成并已通过 9 重硬校验！')
      }
    } catch {
      // keep polling transiently
    }
  }, 1500)
}

async function startConvert() {
  if (!currentStylePreset.value) {
    toast.warning('请先选择「短剧视觉类型 / 画风预设」再启动转剧本！')
    return
  }
  try {
    const parsedStart = Number.parseInt(chapterStartInput.value, 10)
    const parsedEnd = Number.parseInt(chapterEndInput.value, 10)
    const job = await agyWorkflowAPI.startNovelToScript({
      dramaName: dramaName.value.trim(),
      ...(uploadedNovel.value
        ? {
            novelUploadId: uploadedNovel.value.uploadId,
            chapterStart: Number.isFinite(parsedStart) && parsedStart >= 1 ? parsedStart : undefined,
            chapterEnd: Number.isFinite(parsedEnd) && parsedEnd >= 1 ? parsedEnd : undefined,
          }
        : { novelText: novelText.value }),
      episodeHint: episodeHint.value.trim() || undefined,
      adaptationNotes: adaptationNotes.value.trim() || undefined,
      stylePreset: currentStylePreset.value
        ? { id: currentStylePreset.value.id, name: currentStylePreset.value.name, prefix: currentStylePreset.value.prefix }
        : undefined,
      skillId: selectedSkillId.value || undefined,
      model: selectedModel.value || undefined,
      concurrency: concurrency.value,
    })
    applyJob(job)
    recentJobs.value = [job, ...recentJobs.value.filter(j => j.id !== job.id)]
    startPolling(job.id)
    toast.success('已启动本机 Agy Agent 转标准剧本')
  } catch (err) {
    toastError(err, '启动失败')
  }
}

async function cancelActiveJob(jobId: string) {
  try {
    await agyWorkflowAPI.cancelJob(jobId)
    stopPolling()
    applyJob((await agyWorkflowAPI.getJob(jobId)).job)
    toast.info('已停止当前 Agy 任务')
  } catch (err) { toastError(err, '停止任务失败') }
}

async function resumeActiveJob(jobId: string) {
  try {
    const job = await agyWorkflowAPI.resumeJob(jobId)
    applyJob(job)
    recentJobs.value = [job, ...recentJobs.value.filter(j => j.id !== job.id)]
    startPolling(job.id)
    toast.success('已从断点续跑，自动跳过已落盘进度')
  } catch (err) { toastError(err, '断点续跑失败') }
}

async function pushToScriptVideo() {
  if (!currentStylePreset.value) {
    toast.warning('请先选择「短剧视觉类型 / 画风预设」再推送到剧本转视频！')
    return
  }
  pushing.value = true
  try {
    const useDiskJob = Boolean(activeJob.value?.id && activeJob.value?.result?.scriptTruncated)
    const res = await agyWorkflowAPI.pushToProject({
      projectTitle: dramaName.value.trim() || '新建短剧项目',
      ...(useDiskJob ? { jobId: activeJob.value!.id } : { scriptText: outputScriptText.value }),
      stylePreset: currentStylePreset.value
        ? { id: currentStylePreset.value.id, name: currentStylePreset.value.name, prefix: currentStylePreset.value.prefix }
        : undefined,
    })
    toast.success(`已创建新项目「${res.projectTitle}」并写入 ${res.episodeCount} 集标准剧本`)
    await navigateTo(interfaceLink(`/script-to-video?project=${encodeURIComponent(res.projectId)}`))
  } catch (err) {
    toastError(err, '推送至剧本转视频失败')
  } finally {
    pushing.value = false
  }
}

onMounted(loadInitial)
onBeforeUnmount(stopPolling)
</script>

<style scoped>
.agy-novel-ws { display: flex; flex-direction: column; gap: 16px; }
.agy-ws-bar { padding: 14px 18px; display: flex; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap; }
.agy-ws-bar-info { display: flex; align-items: flex-start; gap: 10px; }
.agy-badge-dot { width: 10px; height: 10px; border-radius: 999px; margin-top: 5px; background: var(--action-danger, #ef4444); flex-shrink: 0; }
.agy-badge-dot.online { background: #34d399; box-shadow: 0 0 10px rgba(52, 211, 153, .55); }
.agy-ws-bar-title { display: flex; align-items: center; gap: 8px; font-size: 15px; font-weight: 700; color: var(--text-0, var(--text-1)); }
.agy-ws-bar-sub { margin: 3px 0 0; font-size: 12px; color: var(--text-3); }
.agy-tag { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--accent-bg); color: var(--accent-text, var(--accent)); border: 1px solid var(--border); }
.agy-ws-grid { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); gap: 16px; align-items: start; }
@media (max-width: 1040px) { .agy-ws-grid { grid-template-columns: 1fr; } }
.agy-ws-col { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.agy-panel { padding: 16px 18px; display: flex; flex-direction: column; gap: 14px; }
.agy-panel-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
.agy-panel-head h2 { margin: 0; font-size: 14px; font-weight: 700; color: var(--text-0, var(--text-1)); }
.agy-panel-hint { font-size: 11px; color: var(--text-3); }
.agy-two-col { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
@media (max-width: 640px) { .agy-two-col { grid-template-columns: 1fr; } }
.agy-upload-index { display: flex; flex-direction: column; gap: 10px; padding: 11px 12px; border-radius: 10px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); }
.agy-upload-summary { font-size: 12px; color: var(--text-2, var(--text-1)); line-height: 1.5; }
.agy-field-row { display: flex; flex-direction: column; gap: 6px; }
.agy-field-label { font-size: 12px; font-weight: 600; color: var(--text-2, var(--text-1)); }
.agy-skill-meta { display: flex; flex-direction: column; gap: 6px; }
.agy-skill-desc { margin: 0; font-size: 11.5px; color: var(--text-3); line-height: 1.5; }
.agy-style-warn { margin: 0; font-size: 11.5px; color: #f59e0b; line-height: 1.45; }
.agy-skill-chips { display: flex; flex-wrap: wrap; gap: 6px; }
.agy-skill-chip { font-size: 11px; padding: 2px 8px; border-radius: 6px; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-1)); color: var(--text-2, var(--text-3)); }
.agy-launch-btn { width: 100%; justify-content: center; padding: 10px 16px; font-weight: 700; }
.agy-history-bar { padding: 10px 14px; display: flex; align-items: center; gap: 12px; }
.agy-history-bar > :last-child { flex: 1; }
.agy-asset-preview-list { display: flex; flex-direction: column; gap: 8px; max-height: 360px; overflow-y: auto; }
.agy-asset-preview-item { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 8px 10px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface-soft, var(--bg-0)); font-size: 12px; }
.agy-kind-chip { padding: 2px 7px; border-radius: 6px; font-size: 11px; font-weight: 600; background: var(--accent-bg); color: var(--accent-text, var(--accent)); }
.agy-voice-preview { margin-left: auto; font-size: 11px; color: var(--text-3); }
.agy-empty-note { margin: 18px 0; text-align: center; font-size: 12px; color: var(--text-3); }
.agy-spin { animation: agySpin 1s linear infinite; }
@keyframes agySpin { to { transform: rotate(360deg); } }
</style>
