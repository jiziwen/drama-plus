<template>
  <section class="agy-console card">
    <header class="agy-console-head">
      <div class="agy-console-title">
        <span class="agy-status-dot" :class="`st-${job?.status || 'idle'}`" />
        <div>
          <div class="agy-title-row">
            <h4>{{ job?.title || '本机 Agy Agent 交互控制台' }}</h4>
            <span v-if="job && jobElapsedText" class="agy-elapsed-badge" :class="`st-${job.status}`">
              <Clock :size="11" /> {{ job.status === 'running' ? '已耗时' : '总耗时' }} {{ jobElapsedText }}
            </span>
          </div>
          <p v-if="job">
            Skill：{{ job.skillName }} · 模型：<code>{{ job.model }}</code> · 并发池：{{ pool?.activeWorkers ?? 0 }}/{{ pool?.maxConcurrency ?? job.concurrency }}
            <span v-if="pool?.cooldownUntil" class="agy-cooldown-tag">429 冷却至 {{ formatTime(pool.cooldownUntil) }}</span>
          </p>
          <p v-else>启动任务后，可在此实时查看总代理、全部子代理以及与本机 Agy 的完整交互流。</p>
        </div>
      </div>
      <div class="agy-console-tools">
        <BaseSegmentedControl
          v-model="activeView"
          :options="[
            { value: 'agents', label: `总/子代理交互 (${job?.agents?.length || 0})` },
            { value: 'events', label: `事件流 (${job?.events?.length || 0})` },
          ]"
          aria-label="控制台视图切换"
        />
        <button v-if="job?.status === 'running'" type="button" class="btn btn-danger btn-sm" @click="$emit('cancel', job.id)">
          <Square :size="12" /> 停止
        </button>
        <button
          v-else-if="resumable && job && (job.status === 'cancelled' || job.status === 'failed')"
          type="button"
          class="btn btn-primary btn-sm"
          @click="$emit('resume', job.id)"
        >
          <RotateCcw :size="12" /> 断点续跑
        </button>
      </div>
    </header>

    <!-- Pipeline Steps Bar -->
    <div v-if="job?.steps?.length" class="agy-steps-strip">
      <div v-for="step in job.steps" :key="step.id" class="agy-step-pill" :class="`st-${step.status}`">
        <LoaderCircle v-if="step.status === 'running'" :size="13" class="agy-spin" />
        <CheckCircle2 v-else-if="step.status === 'done'" :size="13" />
        <AlertCircle v-else-if="step.status === 'failed'" :size="13" />
        <Circle v-else :size="13" />
        <span>{{ step.label }}</span>
        <small v-if="step.detail">{{ step.detail }}</small>
      </div>
    </div>

    <div v-if="job?.error" class="agy-console-error" role="alert">
      <AlertCircle :size="15" /> {{ job.error }}
    </div>

    <!-- View 1: Master <-> Sub-Agent Hierarchy & Live Agy Transcript -->
    <div v-if="job && activeView === 'agents'" class="agy-agents-layout">
      <aside class="agy-agent-tree">
        <button
          v-for="ag in job.agents"
          :key="ag.id"
          type="button"
          class="agy-agent-node"
          :class="{ 'is-selected': selectedAgent?.id === ag.id, 'is-sub': ag.role === 'subagent' }"
          @click="selectedAgentId = ag.id"
        >
          <div class="agy-node-top">
            <span class="agy-role-tag" :class="ag.role">{{ ag.role === 'master' ? '总代理' : '子代理' }}</span>
            <span class="agy-node-status" :class="`st-${ag.status}`">{{ statusLabel(ag.status) }}</span>
          </div>
          <div class="agy-node-label">{{ ag.label }}</div>
          <div class="agy-node-meta">
            <span>{{ ag.tools.length }} 次工具</span>
            <span v-if="agentElapsedText(ag)" class="agy-node-dur">{{ agentElapsedText(ag) }}</span>
            <span v-if="ag.conversationId">#{{ ag.conversationId.slice(0, 8) }}</span>
            <span
              v-if="ag.role === 'subagent' || ag.usage?.contextRatio !== undefined"
              :class="{ 'agy-ctx-warn': (ag.usage?.contextRatio ?? 0) >= 0.5 }"
            >
              上下文 {{ ag.usage?.contextRatio !== undefined ? `${Math.round(ag.usage.contextRatio * 100)}%` : '计算中…' }}
            </span>
          </div>
        </button>
      </aside>

      <div v-if="selectedAgent" class="agy-agent-detail">
        <div class="agy-detail-head">
          <strong>{{ selectedAgent.label }}</strong>
          <span class="agy-detail-meta">
            模型 {{ selectedAgent.model }}
            <template v-if="agentElapsedText(selectedAgent)"> · 耗时 {{ agentElapsedText(selectedAgent) }}</template>
            <template v-if="selectedAgent.conversationId"> · 会话 {{ selectedAgent.conversationId }}</template>
            <template v-if="selectedAgent.role === 'subagent' || selectedAgent.usage?.contextRatio !== undefined">
              · 上下文 {{ selectedAgent.usage?.contextRatio !== undefined ? `${Math.round(selectedAgent.usage.contextRatio * 100)}%` : '计算中…' }} / 60%上限
            </template>
            <template v-if="selectedAgent.usage?.cacheReadTokens"> · 缓存命中 {{ Math.round(selectedAgent.usage.cacheReadTokens / 1000) }}k</template>
          </span>
        </div>

        <details class="agy-detail-block" open>
          <summary>派发指令（Prompt 摘要）</summary>
          <pre class="agy-pre">{{ selectedAgent.promptPreview }}</pre>
        </details>

        <div v-if="selectedAgent.tools.length" class="agy-detail-block">
          <div class="agy-sub-title">Agy 工具调用轨迹（{{ selectedAgent.tools.length }}）</div>
          <div class="agy-tool-list">
            <div v-for="(t, i) in selectedAgent.tools" :key="i" class="agy-tool-row">
              <span class="agy-tool-time">{{ formatTime(t.ts) }}</span>
              <span class="agy-tool-name">{{ t.name }}</span>
              <span v-if="t.target" class="agy-tool-target">{{ t.target }}</span>
              <span v-if="t.durationSeconds !== undefined" class="agy-tool-dur">{{ t.durationSeconds.toFixed(1) }}s</span>
            </div>
          </div>
        </div>

        <div class="agy-detail-block">
          <div class="agy-sub-title">Agy 实时交互回复</div>
          <pre class="agy-pre agy-response">{{ selectedAgent.responseText || (selectedAgent.status === 'running' ? '正在思考与调用工具中…' : '（无正文输出，产物已通过工具直接写盘）') }}</pre>
        </div>
      </div>
    </div>

    <!-- View 2: Raw Chronological Event Stream -->
    <div v-else-if="job && activeView === 'events'" class="agy-events-box">
      <div v-for="(ev, idx) in job.events" :key="idx" class="agy-ev-row" :class="`ev-${ev.kind}`">
        <span class="agy-ev-ts">{{ formatTime(ev.ts) }}</span>
        <span class="agy-ev-lbl">[{{ ev.label }}]</span>
        <span class="agy-ev-msg">{{ ev.detail }}</span>
      </div>
      <div v-if="!job.events.length" class="agy-empty-hint">暂无事件记录</div>
    </div>

    <!-- Optional Dialogue Diff Preview (Stage 3 Custody) -->
    <div v-if="dialogueDiff.length" class="agy-diff-panel">
      <div class="agy-sub-title">台词盲听润色对照（共 {{ dialogueDiff.length }} 处）</div>
      <div v-for="(item, idx) in dialogueDiff" :key="idx" class="agy-diff-row">
        <span class="agy-diff-tag">第 {{ item.cardIndex ?? '?' }} 段</span>
        <span class="agy-diff-before">{{ item.before }}</span>
        <span class="agy-diff-arrow">→</span>
        <span class="agy-diff-after">{{ item.after }}</span>
        <span class="agy-diff-reason">{{ item.reason }}</span>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { AlertCircle, CheckCircle2, Circle, Clock, LoaderCircle, RotateCcw, Square } from 'lucide-vue-next'
import BaseSegmentedControl from '~/components/BaseSegmentedControl.vue'
import type { AgyWorkflowAgentRecord, AgyWorkflowJob } from '~/composables/useAgyWorkflow'

const props = defineProps<{
  job: AgyWorkflowJob | null
  pool?: { activeWorkers: number; maxConcurrency: number; cooldownUntil?: string } | null
  resumable?: boolean
}>()

defineEmits<{ cancel: [jobId: string]; resume: [jobId: string] }>()

const activeView = ref<'agents' | 'events'>('agents')
const selectedAgentId = ref<string>('')
const nowMs = ref(Date.now())
let tickTimer: ReturnType<typeof setInterval> | null = null

function stopTick() {
  if (tickTimer) {
    clearInterval(tickTimer)
    tickTimer = null
  }
}

watch(() => props.job?.status, (st) => {
  if (st === 'running') {
    nowMs.value = Date.now()
    if (!tickTimer) {
      tickTimer = setInterval(() => {
        nowMs.value = Date.now()
      }, 1000)
    }
  } else {
    nowMs.value = Date.now()
    stopTick()
  }
}, { immediate: true })

onBeforeUnmount(stopTick)

function formatDurationMs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(totalSec / 3600)
  const m = Math.floor((totalSec % 3600) / 60)
  const s = totalSec % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`
}

const jobElapsedText = computed(() => {
  const j = props.job
  if (!j?.createdAt) return ''
  const start = Date.parse(j.createdAt)
  if (!Number.isFinite(start)) return ''
  const end = j.status === 'running' ? nowMs.value : Date.parse(j.finishedAt || j.updatedAt || j.createdAt)
  if (!Number.isFinite(end)) return ''
  return formatDurationMs(end - start)
})

function agentElapsedText(ag: AgyWorkflowAgentRecord): string {
  if (!ag.startedAt) return ''
  const start = Date.parse(ag.startedAt)
  if (!Number.isFinite(start)) return ''
  const end = ag.endedAt
    ? Date.parse(ag.endedAt)
    : (ag.status === 'running' || ag.status === 'cooldown' ? nowMs.value : Date.parse(props.job?.finishedAt || props.job?.updatedAt || ag.startedAt))
  if (!Number.isFinite(end)) return ''
  return formatDurationMs(end - start)
}

watch(() => props.job?.agents?.length, (len) => {
  if (!props.job?.agents?.length) return
  if (!selectedAgentId.value || !props.job.agents.some(a => a.id === selectedAgentId.value)) {
    selectedAgentId.value = props.job.agents[props.job.agents.length - 1]!.id
  } else if (len && props.job.status === 'running') {
    const newest = props.job.agents[props.job.agents.length - 1]
    if (newest?.status === 'running') selectedAgentId.value = newest.id
  }
}, { immediate: true })

const selectedAgent = computed(() => {
  if (!props.job?.agents?.length) return null
  return props.job.agents.find(a => a.id === selectedAgentId.value) ?? props.job.agents[props.job.agents.length - 1]
})

const dialogueDiff = computed(() => {
  const list = props.job?.result?.dialogueDiff
  return Array.isArray(list) ? list : []
})

function statusLabel(st: string) {
  return ({ running: '执行中', cooldown: '429 冷却', done: '已完成', failed: '失败' } as Record<string, string>)[st] || st
}

function formatTime(iso?: string) {
  if (!iso) return ''
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso.slice(11, 19) : d.toLocaleTimeString('zh-CN', { hour12: false })
}
</script>

<style scoped>
.agy-console { padding: 14px 16px; display: flex; flex-direction: column; gap: 12px; }
.agy-console-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
.agy-console-title { display: flex; align-items: flex-start; gap: 10px; }
.agy-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.agy-console-title h4 { margin: 0; font-size: 14px; font-weight: 700; color: var(--text-0, var(--text-1)); }
.agy-elapsed-badge {
  display: inline-flex; align-items: center; gap: 4px; padding: 1px 8px; border-radius: 999px;
  font-size: 11px; font-weight: 600; font-variant-numeric: tabular-nums;
  border: 1px solid var(--border); background: var(--surface-soft, var(--bg-0)); color: var(--text-2);
}
.agy-elapsed-badge.st-running { border-color: var(--accent); color: var(--accent-text, var(--accent)); background: var(--accent-bg); }
.agy-elapsed-badge.st-done { border-color: rgba(52, 211, 153, .4); color: #34d399; background: rgba(52, 211, 153, .08); }
.agy-node-dur { font-variant-numeric: tabular-nums; color: var(--text-2); }
.agy-console-title p { margin: 3px 0 0; font-size: 12px; color: var(--text-3); }
.agy-console-tools { display: flex; align-items: center; gap: 8px; }
.agy-status-dot { width: 9px; height: 9px; border-radius: 999px; margin-top: 5px; flex-shrink: 0; background: var(--text-3); }
.agy-status-dot.st-running { background: var(--accent); box-shadow: 0 0 10px var(--accent); }
.agy-status-dot.st-done { background: #34d399; }
.agy-status-dot.st-failed { background: var(--action-danger, #ef4444); }
.agy-cooldown-tag { margin-left: 8px; padding: 1px 6px; border-radius: 6px; background: rgba(245, 158, 11, .16); color: #f59e0b; }
.agy-steps-strip { display: flex; flex-wrap: wrap; gap: 8px; }
.agy-step-pill {
  display: inline-flex; align-items: center; gap: 6px; padding: 5px 10px; border-radius: 8px;
  border: 1px solid var(--border); background: var(--surface-soft, var(--bg-0)); font-size: 12px; color: var(--text-3);
}
.agy-step-pill small { opacity: .85; }
.agy-step-pill.st-running { border-color: var(--accent); color: var(--accent-text, var(--accent)); }
.agy-step-pill.st-done { border-color: rgba(52, 211, 153, .45); color: #34d399; }
.agy-step-pill.st-failed { border-color: var(--action-danger, #ef4444); color: var(--action-danger, #ef4444); }
.agy-console-error {
  display: flex; align-items: center; gap: 8px; padding: 10px 12px; border-radius: 9px;
  background: var(--action-danger-bg, rgba(239, 68, 68, .1)); border: 1px solid var(--action-danger, #ef4444);
  color: var(--action-danger, #ef4444); font-size: 12px;
}
.agy-agents-layout { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: 12px; min-height: 240px; }
@media (max-width: 820px) { .agy-agents-layout { grid-template-columns: 1fr; } }
.agy-agent-tree { display: flex; flex-direction: column; gap: 6px; max-height: 360px; overflow-y: auto; }
.agy-agent-node {
  text-align: left; padding: 9px 10px; border-radius: 9px; border: 1px solid var(--border);
  background: var(--surface-soft, var(--bg-0)); color: var(--text-2); cursor: pointer;
  display: flex; flex-direction: column; gap: 4px; transition: border-color .15s ease;
}
.agy-agent-node.is-sub { margin-left: 12px; border-left: 2px solid var(--border-strong, var(--border)); }
.agy-agent-node.is-selected { border-color: var(--accent); background: var(--accent-bg, var(--bg-active)); color: var(--text-0); }
.agy-node-top { display: flex; align-items: center; justify-content: space-between; font-size: 11px; }
.agy-role-tag { padding: 1px 6px; border-radius: 5px; font-weight: 600; background: var(--bg-2, var(--surface-muted)); }
.agy-role-tag.master { color: var(--accent-text, var(--accent)); }
.agy-node-status.st-done { color: #34d399; }
.agy-node-status.st-running { color: var(--accent); }
.agy-node-status.st-failed { color: var(--action-danger, #ef4444); }
.agy-node-label { font-size: 12px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.agy-node-meta { display: flex; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--text-3); }
.agy-ctx-warn { color: #f59e0b; font-weight: 700; }
.agy-agent-detail {
  border-radius: 10px; border: 1px solid var(--border); background: var(--surface-input, var(--bg-0));
  padding: 12px; display: flex; flex-direction: column; gap: 10px; max-height: 360px; overflow-y: auto;
}
.agy-detail-head { display: flex; flex-direction: column; gap: 2px; font-size: 13px; }
.agy-detail-meta { font-size: 11px; color: var(--text-3); }
.agy-detail-block { display: flex; flex-direction: column; gap: 5px; font-size: 12px; }
.agy-detail-block summary { cursor: pointer; font-weight: 600; color: var(--text-2); }
.agy-sub-title { font-size: 12px; font-weight: 600; color: var(--text-2); }
.agy-pre {
  margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--surface-soft, var(--bg-1));
  border: 1px solid var(--border); font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 11.5px; line-height: 1.55; white-space: pre-wrap; word-break: break-word; color: var(--text-2);
  max-height: 140px; overflow-y: auto;
}
.agy-pre.agy-response { max-height: 180px; color: var(--text-0, var(--text-1)); }
.agy-tool-list { display: flex; flex-direction: column; gap: 4px; max-height: 140px; overflow-y: auto; }
.agy-tool-row {
  display: flex; align-items: center; gap: 8px; font-family: ui-monospace, monospace; font-size: 11px;
  padding: 4px 8px; border-radius: 6px; background: var(--surface-soft, var(--bg-1));
}
.agy-tool-time { color: var(--text-3); }
.agy-tool-name { color: var(--accent-text, var(--accent)); font-weight: 600; }
.agy-tool-target { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-2); }
.agy-tool-dur { color: var(--text-3); }
.agy-events-box {
  max-height: 300px; overflow-y: auto; padding: 10px; border-radius: 9px;
  border: 1px solid var(--border); background: var(--surface-input, var(--bg-0));
  font-family: ui-monospace, monospace; font-size: 11.5px; display: flex; flex-direction: column; gap: 4px;
}
.agy-ev-row { display: flex; gap: 8px; line-height: 1.5; }
.agy-ev-ts { color: var(--text-3); flex-shrink: 0; }
.agy-ev-lbl { color: var(--accent-text, var(--accent)); font-weight: 600; flex-shrink: 0; }
.agy-ev-row.ev-error .agy-ev-msg { color: var(--action-danger, #ef4444); }
.agy-ev-row.ev-done .agy-ev-msg { color: #34d399; }
.agy-diff-panel {
  border-top: 1px solid var(--border); padding-top: 10px; display: flex; flex-direction: column; gap: 6px;
}
.agy-diff-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; font-size: 12px; }
.agy-diff-tag { padding: 1px 6px; border-radius: 5px; background: var(--accent-bg); color: var(--accent-text); font-size: 11px; }
.agy-diff-before { color: var(--text-3); text-decoration: line-through; }
.agy-diff-after { color: #34d399; font-weight: 600; }
.agy-diff-reason { color: var(--text-3); font-size: 11px; }
.agy-empty-hint { color: var(--text-3); font-size: 12px; text-align: center; padding: 20px 0; }
.agy-spin { animation: agySpin 1s linear infinite; }
@keyframes agySpin { to { transform: rotate(360deg); } }
</style>
