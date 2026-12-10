<template>
  <div class="atb-lists">
    <!-- Active tasks detail table (read-only) -->
    <section class="atb-list-card">
      <div class="atb-list-head">
        <div class="atb-list-title-group">
          <h3>实时任务明细</h3>
          <span class="atb-count-pill">显示 {{ items.length }} / {{ totalCount }} 项</span>
        </div>
        <div class="atb-list-controls">
          <div class="atb-search-wrap">
            <Search :size="12" aria-hidden="true" />
            <input
              :value="search"
              type="search"
              placeholder="搜索项目、分集、片段、渠道或模型…"
              aria-label="搜索进行中任务"
              @input="emit('update:search', ($event.target as HTMLInputElement).value)"
            />
          </div>
          <div class="atb-status-seg" role="radiogroup" aria-label="按状态筛选">
            <button
              v-for="opt in statusOptions"
              :key="opt.value"
              type="button"
              role="radio"
              class="atb-seg-btn"
              :class="{ active: statusFilter === opt.value }"
              :aria-checked="statusFilter === opt.value"
              @click="emit('update:statusFilter', opt.value)"
            >
              {{ opt.label }}
            </button>
          </div>
        </div>
      </div>

      <div v-if="items.length" class="atb-rows">
        <article
          v-for="item in items"
          :key="item.id"
          class="atb-row"
          :class="{ 'is-running': item.status === 'running', 'is-slow': item.slow }"
          :data-reference-asset-kind="ACTIVE_TASK_TYPE_META[item.type].assetKind"
        >
          <div class="atb-row-main">
            <div class="atb-row-body">
              <div class="atb-row-top">
                <span class="atb-type-badge">{{ ACTIVE_TASK_TYPE_META[item.type].label }}</span>
                <strong class="atb-row-title" :title="item.title">{{ item.title }}</strong>
                <span v-if="item.slow" class="atb-state-badge is-slow">耗时较长</span>
                <span v-else-if="item.status === 'running'" class="atb-state-badge is-running">
                  <span class="atb-radar" aria-hidden="true" />
                  <span>执行中</span>
                </span>
                <span v-else class="atb-state-badge is-queued">排队中</span>
              </div>

              <div class="atb-row-meta">
                <span class="atb-meta-proj">《{{ item.projectTitle }}》· {{ item.episodeLabel }}</span>
                <span>{{ item.provider }} · {{ item.model }}</span>
                <span class="atb-meta-elapsed" :class="{ 'is-slow': item.slow }">
                  已耗时 {{ formatTaskElapsed(elapsedFor(item)) }}
                </span>
              </div>

              <div class="atb-row-progress">
                <div class="atb-bar-track">
                  <div
                    v-if="item.progress !== null"
                    class="atb-bar-fill"
                    :class="{ 'is-slow': item.slow }"
                    :style="{ width: `${item.progress}%` }"
                  />
                  <div v-else class="atb-bar-queued" :class="{ 'is-running-indet': item.status === 'running' }" />
                </div>
                <span class="atb-pct">{{ item.progress !== null ? `${item.progress}%` : item.status === 'running' ? '处理中' : '排队中' }}</span>
                <span class="atb-stage" :title="item.stage">· {{ item.stage }}</span>
              </div>
            </div>

            <div class="atb-row-actions">
              <button
                v-if="item.targetRoute"
                type="button"
                class="atb-btn"
                @click="emit('navigate', item)"
              >
                <ExternalLink :size="11" aria-hidden="true" />
                <span>前往查看</span>
              </button>
              <button
                type="button"
                class="atb-btn"
                @click="toggleExpand(item.id)"
              >
                {{ expandedIds.has(item.id) ? '收起' : '详情' }}
              </button>
            </div>
          </div>

          <div class="atb-drawer" :class="{ open: expandedIds.has(item.id) }">
            <div>
              <div class="atb-detail-box">
                <div>
                  <span class="atb-detail-k">上游任务 ID</span>
                  <div class="atb-detail-v atb-detail-id">
                    <code>{{ item.upstreamId }}</code>
                    <button type="button" class="atb-copy-btn" @click="copyId(item.upstreamId)">
                      <Copy :size="11" aria-hidden="true" />
                      <span>复制</span>
                    </button>
                  </div>
                </div>
                <div>
                  <span class="atb-detail-k">开始时间 / 发起人</span>
                  <div class="atb-detail-v">{{ formatClockTime(item.startedAt) }} · {{ item.owner }}</div>
                </div>
                <div>
                  <span class="atb-detail-k">当前执行阶段</span>
                  <div class="atb-detail-v">{{ item.stage }}</div>
                </div>
                <div>
                  <span class="atb-detail-k">通道 / 模型</span>
                  <div class="atb-detail-v">{{ item.provider }} · {{ item.model }}</div>
                </div>
              </div>
            </div>
          </div>
        </article>
      </div>

      <div v-else class="atb-empty">
        <CheckCircle2 :size="18" aria-hidden="true" />
        <strong>{{ totalCount > 0 ? '没有符合筛选条件的进行中任务' : '当前没有进行中的任务' }}</strong>
        <p>{{ totalCount > 0 ? '可清空搜索词或切换上方筛选条件查看全部任务。' : '发起生视频、生图、生分镜、提取资产或配音后，此处会自动实时呈现。' }}</p>
      </div>
    </section>

    <!-- Collapsible recent finished feed (last 30m) -->
    <details v-if="recentFinished.length" class="atb-recent">
      <summary class="atb-recent-summary">
        <span class="atb-recent-title">
          <span>近 30 分钟刚结束动态</span>
          <span v-if="recentOkCount" class="atb-pill-ok">完成 {{ recentOkCount }}</span>
          <span v-if="recentFailCount" class="atb-pill-err">失败 {{ recentFailCount }}</span>
        </span>
        <span class="atb-recent-toggle">点击展开 / 收起</span>
      </summary>
      <div class="atb-recent-rows">
        <div
          v-for="row in recentFinished"
          :key="row.id"
          class="atb-recent-row"
          :data-reference-asset-kind="ACTIVE_TASK_TYPE_META[row.type].assetKind"
        >
          <div class="atb-recent-left">
            <span class="atb-type-badge">{{ ACTIVE_TASK_TYPE_META[row.type].label }}</span>
            <strong class="atb-recent-name" :title="row.title">{{ row.title }}</strong>
            <span class="atb-recent-proj">《{{ row.projectTitle }}》· {{ row.episodeLabel }}</span>
            <span v-if="row.reason" class="atb-recent-reason" :title="row.reason">· {{ row.reason }}</span>
          </div>
          <div class="atb-recent-right">
            <span>{{ row.provider }}</span>
            <span v-if="row.durationSec !== null">· {{ formatTaskElapsed(row.durationSec) }}</span>
            <span class="atb-res-tag" :class="row.ok ? 'is-ok' : 'is-err'">{{ row.ok ? '成功' : '失败' }}</span>
            <span>{{ formatRelativeTime(row.finishedAt) }}</span>
          </div>
        </div>
      </div>
    </details>
  </div>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { CheckCircle2, Copy, ExternalLink, Search } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import {
  ACTIVE_TASK_TYPE_META,
  formatClockTime,
  formatRelativeTime,
  formatTaskElapsed,
  type ActiveTaskFilterStatus,
  type ActiveTaskItem,
  type ActiveTaskRecentItem,
} from '~/utils/activeTasksBoard'

const props = defineProps<{
  items: readonly ActiveTaskItem[]
  totalCount: number
  recentFinished: readonly ActiveTaskRecentItem[]
  search: string
  statusFilter: ActiveTaskFilterStatus
  elapsedFor: (item: ActiveTaskItem) => number
}>()

const emit = defineEmits<{
  'update:search': [value: string]
  'update:statusFilter': [value: ActiveTaskFilterStatus]
  navigate: [item: ActiveTaskItem]
}>()

const expandedIds = ref<Set<string>>(new Set())

const statusOptions: Array<{ value: ActiveTaskFilterStatus; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'running', label: '执行中' },
  { value: 'queued', label: '排队中' },
  { value: 'slow', label: '耗时较长' },
]

const recentOkCount = computed(() => props.recentFinished.filter(i => i.ok).length)
const recentFailCount = computed(() => props.recentFinished.filter(i => !i.ok).length)

function toggleExpand(id: string) {
  const next = new Set(expandedIds.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expandedIds.value = next
}

async function copyId(id: string) {
  try {
    await navigator.clipboard.writeText(id)
    toast.success(`已复制任务 ID：${id}`)
  } catch {
    toast.error('复制失败，请手动复制')
  }
}
</script>

<style scoped>
.atb-lists { display: grid; gap: 10px; }
.atb-list-card {
  position: relative;
  border-radius: 12px;
  background: var(--surface-raised);
  border: 1px solid var(--border);
  box-shadow: var(--shadow-card);
  overflow: hidden;
}
.atb-list-card::before {
  content: ''; position: absolute; top: 0; left: 0; width: 28%; height: 1px; z-index: 2;
  background: linear-gradient(90deg, transparent, var(--accent), var(--info, var(--accent)), transparent);
  animation: atbScanLine 3.8s ease-in-out infinite alternate; pointer-events: none;
}
.atb-list-head {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
  padding: 8px 12px; border-bottom: 1px solid var(--border);
  background: color-mix(in srgb, var(--surface-muted, var(--bg-1)) 65%, transparent);
}
.atb-list-title-group { display: flex; align-items: center; gap: 8px; }
.atb-list-title-group h3 { margin: 0; font-size: 12.5px; font-weight: 700; color: var(--text-0); }
.atb-count-pill {
  padding: 1px 8px; border-radius: 999px;
  background: var(--button-bg, var(--bg-2)); border: 1px solid var(--border-strong, var(--border));
  color: var(--text-1); font-size: 11px; font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-weight: 600;
}
.atb-list-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.atb-search-wrap {
  display: flex; align-items: center; gap: 6px; width: 220px; max-width: 100%;
  height: 26px; padding: 0 8px; border-radius: 8px;
  background: var(--surface-input, var(--bg-0)); border: 1px solid var(--border-strong, var(--border));
  color: var(--text-2);
}
.atb-search-wrap:focus-within { border-color: var(--border-focus, var(--accent)); }
.atb-search-wrap input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--text-0); font: inherit; font-size: 11px; }
.atb-search-wrap input::placeholder { color: var(--text-3); }

.atb-status-seg {
  display: inline-flex; padding: 2px; border-radius: 8px;
  background: var(--surface-input, var(--bg-0)); border: 1px solid var(--border-strong, var(--border));
}
.atb-seg-btn {
  padding: 2px 8px; border: 0; border-radius: 6px; background: transparent;
  color: var(--text-1); font: inherit; font-size: 11px; font-weight: 500; cursor: pointer;
}
.atb-seg-btn.active { background: var(--accent-gradient, var(--accent)); color: var(--on-accent, #fff); font-weight: 700; }

.atb-rows { display: flex; flex-direction: column; }
.atb-row {
  position: relative; padding: 10px 14px;
  transition: background-color 0.18s ease;
}
.atb-row + .atb-row { border-top: 1px solid var(--border); }
.atb-row:hover { background: var(--bg-hover, color-mix(in srgb, var(--accent) 5%, transparent)); }
.atb-row.is-running::before {
  content: ''; position: absolute; top: 10px; bottom: 10px; left: 0; width: 2px; border-radius: 0 2px 2px 0;
  background: linear-gradient(180deg, transparent, var(--mention-color, var(--accent)), #fff, var(--mention-color, var(--accent)), transparent);
  background-size: 100% 220%; animation: atbVBeam 2.6s ease-in-out infinite;
  box-shadow: 0 0 7px color-mix(in srgb, var(--mention-color, var(--accent)) 50%, transparent);
}
.atb-row.is-slow { background: color-mix(in srgb, var(--warning) 6%, transparent); }
.atb-row.is-slow::before { background: linear-gradient(180deg, transparent, var(--warning), #fff, var(--warning), transparent); }

.atb-row-main { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.atb-row-body { flex: 1; min-width: 220px; display: grid; gap: 4px; }
.atb-row-top { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.atb-type-badge {
  padding: 1px 6px; border-radius: 5px; font-size: 10.5px; font-weight: 600;
  background: var(--mention-background, var(--accent-bg));
  color: var(--mention-color, var(--accent-text));
  border: 1px solid color-mix(in srgb, var(--mention-color, var(--accent)) 38%, transparent);
}
.atb-row-title { font-size: 12.5px; font-weight: 700; color: var(--text-0); }
.atb-state-badge { display: inline-flex; align-items: center; gap: 4px; padding: 1px 6px; border-radius: 5px; font-size: 10.5px; font-weight: 600; }
.atb-state-badge.is-running { background: var(--accent-bg); color: var(--accent-text); border: 1px solid color-mix(in srgb, var(--accent) 34%, transparent); }
.atb-state-badge.is-queued { background: var(--button-bg, var(--bg-2)); color: var(--text-1); border: 1px solid var(--border-strong, var(--border)); }
.atb-state-badge.is-slow { background: var(--warning-bg); color: var(--warning); border: 1px solid color-mix(in srgb, var(--warning) 40%, transparent); }

.atb-row-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 11px; color: var(--text-2); font-weight: 500; }
.atb-meta-proj { color: var(--text-1); font-weight: 600; }
.atb-meta-elapsed { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-weight: 600; color: var(--text-1); }
.atb-meta-elapsed.is-slow { color: var(--warning); }

.atb-row-progress { display: flex; align-items: center; gap: 8px; padding-top: 2px; }
.atb-bar-track { flex: 1; max-width: 280px; height: 2.5px; border-radius: 999px; background: var(--overlay-track, var(--bg-2)); overflow: hidden; }
.atb-bar-fill {
  position: relative; height: 100%; border-radius: 999px;
  background: var(--mention-color, var(--accent)); color: var(--mention-color, var(--accent));
  transition: width 0.55s var(--ease-out);
  box-shadow: 0 0 6px color-mix(in srgb, currentColor 45%, transparent);
}
.atb-bar-fill.is-slow { background: var(--warning); color: var(--warning); }
.atb-bar-fill::after {
  content: ''; position: absolute; top: 50%; right: -1px; width: 4.5px; height: 4.5px; border-radius: 50%;
  background: #fff; transform: translateY(-50%); box-shadow: 0 0 5px #fff, 0 0 8px currentColor;
}
.atb-bar-queued { position: relative; width: 100%; height: 100%; }
.atb-bar-queued::after {
  content: ''; position: absolute; inset: 0; width: 40%; border-radius: inherit;
  background: linear-gradient(90deg, transparent, var(--mention-color, var(--accent)), transparent);
  animation: atbSweep 1.6s ease-in-out infinite;
}
.atb-bar-queued.is-running-indet::after {
  background: linear-gradient(90deg, transparent, var(--mention-color, var(--accent)), #fff, var(--mention-color, var(--accent)), transparent);
  animation-duration: 1.35s;
}
.atb-pct { font-size: 11px; font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-weight: 700; color: var(--text-0); }
.atb-stage { font-size: 11px; color: var(--text-2); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.atb-row-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.atb-btn {
  display: inline-flex; align-items: center; gap: 4px;
  height: 24px; padding: 0 9px; border-radius: 7px;
  border: 1px solid var(--border-strong, var(--border));
  background: var(--button-bg, var(--bg-2)); color: var(--button-text, var(--text-0));
  font: inherit; font-size: 11px; font-weight: 600; cursor: pointer;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.12s ease;
}
.atb-btn:hover { border-color: var(--accent); box-shadow: 0 0 12px var(--accent-glow); transform: translateY(-1px); }

.atb-drawer { display: grid; grid-template-rows: 0fr; opacity: 0; transition: grid-template-rows 0.24s var(--ease-out), opacity 0.2s ease, margin-top 0.2s ease; }
.atb-drawer.open { grid-template-rows: 1fr; opacity: 1; margin-top: 8px; }
.atb-drawer > div { overflow: hidden; }
.atb-detail-box {
  display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px;
  padding: 9px 11px; border-radius: 8px;
  background: var(--surface-input, var(--bg-0)); border: 1px solid var(--border-strong, var(--border));
  font-size: 11px;
}
@media (max-width: 820px) { .atb-detail-box { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
.atb-detail-k { display: block; color: var(--text-3); font-weight: 500; }
.atb-detail-v { margin-top: 2px; color: var(--text-0); font-weight: 600; word-break: break-all; }
.atb-detail-id { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.atb-detail-id code { font-family: var(--font-mono); color: var(--text-0); }
.atb-copy-btn { display: inline-flex; align-items: center; gap: 3px; border: 0; background: transparent; padding: 0; color: var(--accent-text); font-size: 11px; font-weight: 600; cursor: pointer; }
.atb-copy-btn:hover { text-decoration: underline; }

.atb-empty { display: grid; place-items: center; gap: 4px; padding: 28px 16px; text-align: center; color: var(--text-2); }
.atb-empty strong { font-size: 12.5px; color: var(--text-0); }
.atb-empty p { margin: 0; font-size: 11px; color: var(--text-3); }

.atb-recent { border-radius: 12px; background: var(--surface-raised); border: 1px solid var(--border); overflow: hidden; }
.atb-recent-summary {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  padding: 8px 12px; font-size: 11.5px; font-weight: 600; color: var(--text-0); cursor: pointer; user-select: none;
}
.atb-recent-title { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.atb-pill-ok { padding: 1px 7px; border-radius: 999px; background: var(--success-bg); color: var(--success); font-size: 10.5px; font-family: var(--font-mono); }
.atb-pill-err { padding: 1px 7px; border-radius: 999px; background: var(--error-bg); color: var(--error); font-size: 10.5px; font-family: var(--font-mono); }
.atb-recent-toggle { font-size: 11px; font-weight: 500; color: var(--text-2); }
.atb-recent-rows { border-top: 1px solid var(--border); }
.atb-recent-row { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; padding: 7px 12px; font-size: 11px; }
.atb-recent-row + .atb-recent-row { border-top: 1px solid var(--border); }
.atb-recent-left { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
.atb-recent-name { color: var(--text-0); font-weight: 600; }
.atb-recent-proj { color: var(--text-2); }
.atb-recent-reason { color: var(--error); font-weight: 600; }
.atb-recent-right { display: flex; align-items: center; gap: 6px; color: var(--text-2); font-family: var(--font-mono); font-variant-numeric: tabular-nums; }
.atb-res-tag { padding: 1px 6px; border-radius: 5px; font-size: 10.5px; font-weight: 600; }
.atb-res-tag.is-ok { background: var(--success-bg); color: var(--success); }
.atb-res-tag.is-err { background: var(--error-bg); color: var(--error); }

.atb-radar { position: relative; display: inline-flex; width: 5px; height: 5px; color: var(--accent); }
.atb-radar::before { content: ''; position: absolute; inset: 0; border-radius: 50%; background: currentColor; animation: atbRadar 1.8s cubic-bezier(0, 0, 0.2, 1) infinite; }
.atb-radar::after { content: ''; position: relative; width: 100%; height: 100%; border-radius: 50%; background: currentColor; }

@keyframes atbScanLine { 0% { left: 0%; opacity: 0.35; } 50% { opacity: 1; } 100% { left: 72%; opacity: 0.35; } }
@keyframes atbVBeam { 0%, 100% { background-position: 0 0%; } 50% { background-position: 0 100%; } }
@keyframes atbSweep { 0% { transform: translateX(-120%); } 100% { transform: translateX(340%); } }
@keyframes atbRadar { 0% { transform: scale(1); opacity: 0.85; } 80%, 100% { transform: scale(2.8); opacity: 0; } }
@media (prefers-reduced-motion: reduce) {
  .atb-list-card::before, .atb-row.is-running::before, .atb-bar-queued::after, .atb-radar::before { animation: none !important; }
}
</style>
