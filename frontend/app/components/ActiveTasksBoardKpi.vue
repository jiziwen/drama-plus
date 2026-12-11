<template>
  <div class="atb-analytics">
    <!-- 4 KPI cards with CSS rotating stream border -->
    <div class="atb-kpi-grid">
      <div class="atb-kpi-frame">
        <div class="atb-kpi-inner atb-sheen">
          <div class="atb-kpi-head">
            <span class="atb-kpi-label">当前进行中</span>
            <span class="atb-live-pill">
              <span class="atb-radar" aria-hidden="true" />
              <span>实时</span>
            </span>
          </div>
          <div class="atb-kpi-value-row">
            <span class="atb-kpi-num atb-shimmer-num">{{ board.summary.activeTotal }}</span>
            <span class="atb-kpi-unit">项活跃任务</span>
          </div>
          <div class="atb-kpi-foot">
            <span>执行 <strong>{{ board.summary.runningCount }}</strong></span>
            <span class="atb-sep">·</span>
            <span>排队 <strong>{{ board.summary.queuedCount }}</strong></span>
            <span v-if="board.summary.slowCount" class="atb-slow-tag">{{ board.summary.slowCount }} 项较慢</span>
            <span v-else class="atb-ok-tag">状态平稳</span>
          </div>
        </div>
      </div>

      <div class="atb-kpi-frame">
        <div class="atb-kpi-inner atb-kpi-ring-layout atb-sheen">
          <div class="atb-kpi-ring-copy">
            <span class="atb-kpi-label">{{ rangeSummary.label }}累计产出</span>
            <div class="atb-kpi-value-row">
              <span class="atb-kpi-num">{{ rangeSummary.completed }}</span>
              <span class="atb-rate-text">
                {{ rangeSummary.successRate !== null ? `成功率 ${rangeSummary.successRate}%` : '暂无完成' }}
              </span>
            </div>
            <div class="atb-kpi-sub">
              成功 <strong class="is-ok">{{ rangeSummary.completed }}</strong>
              · 失败 <strong class="is-err">{{ rangeSummary.failed }}</strong>
            </div>
          </div>
          <svg width="48" height="48" viewBox="0 0 60 60" class="atb-ring-svg" :aria-label="`${rangeSummary.label}成功率 ${ringLabel}`">
            <circle cx="30" cy="30" r="24" fill="none" class="atb-ring-track" stroke-width="4" />
            <circle
              cx="30"
              cy="30"
              r="24"
              fill="none"
              class="atb-ring-fill"
              stroke-width="4"
              stroke-linecap="round"
              stroke-dasharray="150.8"
              :stroke-dashoffset="ringDashOffset"
              transform="rotate(-90 30 30)"
            />
            <text x="30" y="34" text-anchor="middle" class="atb-ring-text">{{ ringLabel }}</text>
          </svg>
        </div>
      </div>

      <div class="atb-kpi-frame">
        <div class="atb-kpi-inner atb-sheen">
          <div class="atb-kpi-head">
            <span class="atb-kpi-label">{{ rangeSummary.label }}平均耗时</span>
            <span class="atb-kpi-hint">{{ latencyHint }}</span>
          </div>
          <div class="atb-latency-grid">
            <div class="atb-latency-cell" data-reference-asset-kind="role">
              <span class="atb-latency-name">生视频</span>
              <strong class="atb-latency-val">{{ formatTaskElapsed(board.avgLatencySec.video) }}</strong>
            </div>
            <div class="atb-latency-cell" data-reference-asset-kind="reference">
              <span class="atb-latency-name">生图</span>
              <strong class="atb-latency-val">{{ formatTaskElapsed(board.avgLatencySec.image) }}</strong>
            </div>
          </div>
          <div class="atb-kpi-foot atb-kpi-foot-split">
            <span>生分镜 <strong>{{ formatTaskElapsed(board.avgLatencySec.storyboard) }}</strong></span>
            <span>生资产 <strong>{{ formatTaskElapsed(board.avgLatencySec.asset) }}</strong></span>
          </div>
        </div>
      </div>

      <div class="atb-kpi-frame">
        <div class="atb-kpi-inner atb-sheen">
          <div class="atb-kpi-head">
            <span class="atb-kpi-label">通道实时负载</span>
            <span class="atb-ok-tag">{{ board.summary.runningCount ? '运行中' : '通道空闲' }}</span>
          </div>
          <div class="atb-channels">
            <div
              v-for="ch in board.channels"
              :key="ch.key"
              class="atb-channel-row"
              :data-reference-asset-kind="ACTIVE_TASK_TYPE_META[ch.type].assetKind"
            >
              <div class="atb-channel-meta">
                <span>{{ ch.name }}</span>
                <strong>{{ ch.used }} / {{ ch.max }}</strong>
              </div>
              <div class="atb-bar-track">
                <div
                  class="atb-bar-fill"
                  :style="{ width: `${ch.used > 0 ? Math.min(100, Math.max(8, Math.round((ch.used / ch.max) * 100))) : 0}%` }"
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>

    <!-- Visual analytics row: type distribution + active projects -->
    <div class="atb-mid-grid">
      <section class="atb-panel atb-type-panel">
        <div class="atb-panel-head">
          <div>
            <h3>{{ isHistoryView ? `${rangeSummary.label}历史任务类型分布` : '进行中任务类型分布' }}</h3>
            <p>点击分类胶囊可快速筛选下方任务明细</p>
          </div>
          <button v-if="selectedType !== 'all'" type="button" class="atb-link-btn" @click="emit('update:selectedType', 'all')">
            查看全部
          </button>
        </div>
        <div class="atb-stacked-bar">
          <template v-if="displayTypeTotal > 0">
            <div
              v-for="typeKey in ACTIVE_TASK_TYPES"
              :key="typeKey"
              v-show="displayTypeCounts[typeKey] > 0"
              class="atb-stacked-seg"
              :data-reference-asset-kind="ACTIVE_TASK_TYPE_META[typeKey].assetKind"
              :style="{ width: `${(displayTypeCounts[typeKey] / displayTypeTotal) * 100}%` }"
              :title="`${ACTIVE_TASK_TYPE_META[typeKey].label} ${displayTypeCounts[typeKey]} 项`"
            />
          </template>
        </div>
        <div class="atb-type-pills">
          <button
            v-for="typeKey in ACTIVE_TASK_TYPES"
            :key="typeKey"
            type="button"
            class="atb-type-pill atb-sheen"
            :class="{ active: selectedType === typeKey }"
            :data-reference-asset-kind="ACTIVE_TASK_TYPE_META[typeKey].assetKind"
            @click="emit('update:selectedType', selectedType === typeKey ? 'all' : typeKey)"
          >
            <span class="atb-type-pill-left">
              <span class="atb-type-dot" aria-hidden="true" />
              <span class="atb-type-name">{{ ACTIVE_TASK_TYPE_META[typeKey].label }}</span>
            </span>
            <strong class="atb-type-count">{{ displayTypeCounts[typeKey] }}</strong>
          </button>
        </div>
      </section>

      <section class="atb-panel atb-proj-panel">
        <div class="atb-panel-head">
          <div>
            <h3>{{ isHistoryView ? `${rangeSummary.label}项目产出排行` : '活跃项目排行' }}</h3>
            <p>{{ isHistoryView ? '点击项目过滤对应历史任务' : '点击项目过滤对应进行中任务' }}</p>
          </div>
          <button v-if="selectedProject !== 'all'" type="button" class="atb-link-btn" @click="emit('update:selectedProject', 'all')">
            全部项目
          </button>
        </div>
        <div v-if="displayProjects.length" class="atb-proj-list">
          <button
            v-for="proj in displayProjects.slice(0, 4)"
            :key="proj.title"
            type="button"
            class="atb-proj-item atb-sheen"
            :class="{ active: selectedProject === proj.title }"
            @click="emit('update:selectedProject', selectedProject === proj.title ? 'all' : proj.title)"
          >
            <div class="atb-proj-top">
              <span class="atb-proj-title" :title="proj.title">《{{ proj.title }}》</span>
              <strong class="atb-proj-active">{{ proj.badge }}</strong>
            </div>
            <div class="atb-bar-track">
              <div class="atb-bar-fill atb-bar-accent" :style="{ width: `${proj.percent}%` }" />
            </div>
            <div class="atb-proj-sub">
              <span>执行 <strong>{{ proj.running }}</strong> · 排队 <strong>{{ proj.queued }}</strong></span>
              <span>{{ proj.doneLabel }} <strong>{{ proj.doneCount }}</strong><template v-if="proj.failedCount"> · 失败 {{ proj.failedCount }}</template></span>
            </div>
          </button>
        </div>
        <div v-else class="atb-empty-mini">{{ isHistoryView ? '所选时间范围内暂无项目记录' : '当前所有项目均处于空闲状态' }}</div>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import {
  ACTIVE_TASK_TYPES,
  ACTIVE_TASK_TYPE_META,
  formatTaskElapsed,
  type ActiveTasksBoardSnapshot,
  type ActiveTaskType,
  type ActiveTaskViewTab,
} from '~/utils/activeTasksBoard'

const props = defineProps<{
  board: ActiveTasksBoardSnapshot
  viewTab?: ActiveTaskViewTab
  selectedType: ActiveTaskType | 'all'
  selectedProject: string | 'all'
}>()

const emit = defineEmits<{
  'update:selectedType': [value: ActiveTaskType | 'all']
  'update:selectedProject': [value: string | 'all']
}>()

const isHistoryView = computed(() => props.viewTab === 'history')
const rangeSummary = computed(() =>
  props.board.rangeSummary ?? {
    completed: props.board.summary.todayCompleted,
    failed: props.board.summary.todayFailed,
    successRate: props.board.summary.todaySuccessRate,
    label: '今日',
  },
)
const latencyHint = computed(() =>
  props.board.range && props.board.range.preset !== 'today' ? props.board.range.label : '近 24h',
)

const displayTypeCounts = computed(() =>
  isHistoryView.value && props.board.historyTypeCounts ? props.board.historyTypeCounts : props.board.typeCounts,
)
const displayTypeTotal = computed(() =>
  ACTIVE_TASK_TYPES.reduce((acc, k) => acc + (displayTypeCounts.value[k] ?? 0), 0),
)

const displayProjects = computed(() => {
  if (isHistoryView.value) {
    const list = props.board.historyProjects ?? []
    const maxVal = Math.max(1, ...list.map(p => p.rangeDone + p.rangeFailed))
    return list.map(p => ({
      title: p.title,
      badge: `${p.rangeDone + p.rangeFailed} 条记录`,
      percent: Math.round(((p.rangeDone + p.rangeFailed) / maxVal) * 100),
      running: p.running,
      queued: p.queued,
      doneLabel: `${rangeSummary.value.label}已完`,
      doneCount: p.rangeDone,
      failedCount: p.rangeFailed,
    }))
  }
  const total = Math.max(1, props.board.summary.activeTotal)
  return props.board.projects.map(p => ({
    title: p.title,
    badge: `${p.active} 项进行中`,
    percent: Math.round((p.active / total) * 100),
    running: p.running,
    queued: p.queued,
    doneLabel: '今日已完',
    doneCount: p.todayDone,
    failedCount: 0,
  }))
})

const ringLabel = computed(() =>
  rangeSummary.value.successRate !== null ? `${Math.round(rangeSummary.value.successRate)}%` : '—',
)
const ringDashOffset = computed(() => {
  const rate = rangeSummary.value.successRate
  if (rate === null) return 150.8
  return Number((150.8 * (1 - Math.max(0, Math.min(100, rate)) / 100)).toFixed(2))
})
</script>

<style scoped>
@property --atb-angle {
  syntax: '<angle>';
  initial-value: 0deg;
  inherits: false;
}
.atb-analytics { display: grid; gap: 10px; }
.atb-kpi-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 10px; }
@media (max-width: 1120px) { .atb-kpi-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (max-width: 560px) { .atb-kpi-grid { grid-template-columns: minmax(0, 1fr); } }

.atb-kpi-frame {
  position: relative;
  border-radius: 12px;
  padding: 1px;
  background: conic-gradient(
    from var(--atb-angle),
    var(--border) 0deg,
    var(--border) 255deg,
    color-mix(in srgb, var(--accent) 78%, transparent) 300deg,
    color-mix(in srgb, var(--info, var(--accent)) 68%, transparent) 325deg,
    var(--border) 355deg
  );
  animation: atbSpinBorder 6.5s linear infinite;
  box-shadow: var(--shadow-card);
  transition: transform 0.22s var(--ease-out), box-shadow 0.24s ease;
}
.atb-kpi-frame:nth-child(2) { animation-delay: -1.6s; }
.atb-kpi-frame:nth-child(3) { animation-delay: -3.2s; }
.atb-kpi-frame:nth-child(4) { animation-delay: -4.8s; }
.atb-kpi-frame:hover {
  transform: translateY(-2px);
  box-shadow: var(--shadow-card), 0 0 22px var(--accent-glow);
  animation-duration: 2.8s;
}
.atb-kpi-inner {
  height: 100%;
  border-radius: 11px;
  padding: 11px 12px;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 8px;
  background: linear-gradient(170deg, color-mix(in srgb, var(--surface-raised) 92%, var(--accent) 8%) 0%, var(--surface-raised) 65%);
}
.atb-kpi-ring-layout { flex-direction: row; align-items: center; }
.atb-kpi-ring-copy { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.atb-kpi-head { display: flex; align-items: center; justify-content: space-between; gap: 6px; }
.atb-kpi-label { font-size: 11px; font-weight: 600; color: var(--text-2); }
.atb-kpi-hint { font-size: 10.5px; color: var(--text-3); }
.atb-live-pill {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 1px 7px; border-radius: 999px;
  background: var(--accent-bg); color: var(--accent-text);
  font-size: 10.5px; font-weight: 600;
}
.atb-kpi-value-row { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
.atb-kpi-num { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 22px; line-height: 1.05; font-weight: 800; color: var(--text-0); }
.atb-shimmer-num {
  background: linear-gradient(115deg, var(--accent-text) 15%, var(--text-0) 48%, var(--accent) 85%);
  background-size: 220% 100%;
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  animation: atbTextShimmer 3.8s ease-in-out infinite;
}
.atb-kpi-unit { font-size: 11px; color: var(--text-2); font-weight: 500; }
.atb-rate-text { font-size: 11px; font-weight: 600; color: var(--success); }
.atb-kpi-sub { font-size: 11px; color: var(--text-2); }
.atb-kpi-sub .is-ok { color: var(--success); font-family: var(--font-mono); }
.atb-kpi-sub .is-err { color: var(--error); font-family: var(--font-mono); }
.atb-kpi-foot {
  display: flex; align-items: center; gap: 6px;
  padding-top: 6px; border-top: 1px solid var(--border);
  font-size: 11px; color: var(--text-2); font-weight: 500;
}
.atb-kpi-foot strong { color: var(--text-0); font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.atb-kpi-foot-split { justify-content: space-between; }
.atb-sep { color: var(--text-3); }
.atb-slow-tag { margin-left: auto; color: var(--warning); font-weight: 600; }
.atb-ok-tag { margin-left: auto; color: var(--success); font-size: 11px; font-weight: 600; }

.atb-ring-svg { flex: none; filter: drop-shadow(0 0 5px color-mix(in srgb, var(--success) 45%, transparent)); }
.atb-ring-track { stroke: var(--overlay-track, var(--bg-2)); }
.atb-ring-fill { stroke: var(--success); transition: stroke-dashoffset 0.9s var(--ease-out); }
.atb-ring-text { fill: var(--text-0); font-size: 13px; font-weight: 700; font-family: var(--font-mono); }

.atb-latency-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 6px; }
.atb-latency-cell {
  display: flex; flex-direction: column; gap: 2px;
  padding: 5px 8px; border-radius: 8px;
  background: var(--surface-input, var(--bg-0));
  border: 1px solid var(--border-strong, var(--border));
}
.atb-latency-name { font-size: 10.5px; font-weight: 600; color: var(--mention-color, var(--text-2)); }
.atb-latency-val { font-size: 12.5px; font-weight: 700; font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--text-0); }

.atb-channels { display: grid; gap: 6px; }
.atb-channel-row { display: grid; gap: 3px; }
.atb-channel-meta { display: flex; justify-content: space-between; font-size: 11px; color: var(--text-1); font-weight: 500; }
.atb-channel-meta strong { font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--text-0); }

.atb-bar-track { position: relative; height: 2.5px; border-radius: 999px; background: var(--overlay-track, var(--bg-2)); overflow: hidden; }
.atb-bar-fill {
  position: relative; height: 100%; border-radius: 999px;
  background: var(--mention-color, var(--accent));
  color: var(--mention-color, var(--accent));
  transition: width 0.55s var(--ease-out);
  box-shadow: 0 0 6px color-mix(in srgb, currentColor 45%, transparent);
}
.atb-bar-fill::before {
  content: ''; position: absolute; inset: 0; border-radius: inherit;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.6), transparent);
  background-size: 45% 100%; background-repeat: no-repeat;
  animation: atbBarGlide 2.2s ease-in-out infinite;
}
.atb-bar-accent { background: var(--accent-gradient, var(--accent)); color: var(--accent); }

.atb-mid-grid { display: grid; grid-template-columns: minmax(0, 7fr) minmax(0, 5fr); gap: 10px; }
@media (max-width: 960px) { .atb-mid-grid { grid-template-columns: minmax(0, 1fr); } }
.atb-panel {
  border-radius: 12px; padding: 12px;
  background: var(--surface-raised);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-card);
  display: flex; flex-direction: column; gap: 8px;
}
.atb-panel-head { display: flex; align-items: flex-start; justify-content: space-between; gap: 8px; }
.atb-panel-head h3 { margin: 0; font-size: 12.5px; font-weight: 700; color: var(--text-0); }
.atb-panel-head p { margin: 2px 0 0; font-size: 11px; color: var(--text-2); }
.atb-link-btn { border: 0; background: transparent; padding: 0; color: var(--accent-text); font-size: 11px; font-weight: 600; cursor: pointer; }
.atb-link-btn:hover { text-decoration: underline; }

.atb-stacked-bar {
  position: relative; display: flex; gap: 2px; height: 4px; border-radius: 999px;
  background: var(--overlay-track, var(--bg-2)); overflow: hidden;
}
.atb-stacked-bar::after {
  content: ''; position: absolute; inset: 0; width: 28%;
  background: linear-gradient(90deg, transparent, rgba(255, 255, 255, 0.38), transparent);
  animation: atbSweep 3.2s ease-in-out infinite; pointer-events: none;
}
.atb-stacked-seg { height: 100%; border-radius: 999px; background: var(--mention-color, var(--accent)); transition: width 0.45s var(--ease-out); }

.atb-type-pills { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 6px; }
@media (max-width: 560px) { .atb-type-pills { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.atb-type-pill {
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  padding: 6px 9px; border-radius: 8px;
  background: var(--surface-input, var(--bg-0));
  border: 1px solid var(--border-strong, var(--border));
  cursor: pointer; transition: border-color 0.18s ease, box-shadow 0.18s ease, background 0.18s ease;
}
.atb-type-pill:hover, .atb-type-pill.active {
  border-color: var(--mention-color, var(--accent));
  background: var(--mention-background, var(--accent-bg));
  box-shadow: 0 0 12px var(--accent-glow);
}
.atb-type-pill-left { display: flex; align-items: center; gap: 6px; min-width: 0; }
.atb-type-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--mention-color, var(--accent)); box-shadow: 0 0 6px var(--mention-color, var(--accent)); flex: none; }
.atb-type-name { font-size: 11px; font-weight: 600; color: var(--mention-color, var(--text-1)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.atb-type-count { font-size: 11px; font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--text-0); }

.atb-proj-list { display: grid; gap: 6px; }
.atb-proj-item {
  width: 100%; text-align: left; padding: 7px 9px; border-radius: 8px;
  display: grid; gap: 5px;
  background: var(--surface-input, var(--bg-0));
  border: 1px solid var(--border-strong, var(--border));
  cursor: pointer; transition: border-color 0.18s ease, background 0.18s ease;
}
.atb-proj-item:hover, .atb-proj-item.active { border-color: var(--accent); background: var(--accent-bg); }
.atb-proj-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 11.5px; }
.atb-proj-title { font-weight: 700; color: var(--text-0); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.atb-proj-active { font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--accent-text); flex: none; }
.atb-proj-sub { display: flex; justify-content: space-between; font-size: 11px; color: var(--text-2); }
.atb-proj-sub strong { color: var(--text-0); font-family: var(--font-mono); }
.atb-empty-mini { padding: 18px 8px; text-align: center; font-size: 11.5px; color: var(--text-3); }

.atb-radar { position: relative; display: inline-flex; width: 5px; height: 5px; color: var(--accent); }
.atb-radar::before { content: ''; position: absolute; inset: 0; border-radius: 50%; background: currentColor; animation: atbRadar 1.8s cubic-bezier(0, 0, 0.2, 1) infinite; }
.atb-radar::after { content: ''; position: relative; width: 100%; height: 100%; border-radius: 50%; background: currentColor; }

.atb-sheen { position: relative; overflow: hidden; }
.atb-sheen::after {
  content: ''; position: absolute; top: -50%; left: -65%; width: 42%; height: 200%;
  background: linear-gradient(105deg, transparent 20%, rgba(255, 255, 255, 0.14) 50%, transparent 80%);
  transform: rotate(18deg); pointer-events: none; opacity: 0;
}
.atb-sheen:hover::after { opacity: 1; animation: atbGlassSheen 0.85s var(--ease-out) forwards; }

@keyframes atbSpinBorder { to { --atb-angle: 360deg; } }
@keyframes atbTextShimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
@keyframes atbBarGlide { 0% { background-position: -90% 0; } 100% { background-position: 190% 0; } }
@keyframes atbSweep { 0% { transform: translateX(-120%); } 100% { transform: translateX(340%); } }
@keyframes atbRadar { 0% { transform: scale(1); opacity: 0.85; } 80%, 100% { transform: scale(2.8); opacity: 0; } }
@keyframes atbGlassSheen { 0% { left: -65%; } 100% { left: 135%; } }
@media (prefers-reduced-motion: reduce) {
  .atb-kpi-frame, .atb-shimmer-num, .atb-bar-fill::before, .atb-stacked-bar::after, .atb-radar::before { animation: none !important; }
}
</style>
