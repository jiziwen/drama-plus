<template>
  <section class="atb-root">
    <header class="atb-head">
      <div class="atb-head-left">
        <div class="atb-title-row">
          <h2 class="atb-title">任务监控看板</h2>
          <span class="atb-readonly-pill">只读实时视图</span>
          <span v-if="board" class="atb-live-summary">
            <span class="atb-radar" aria-hidden="true" />
            <span>执行中 {{ board.summary.runningCount }} · 排队 {{ board.summary.queuedCount }}</span>
          </span>
        </div>
        <p class="atb-desc">全局监控生视频、生图、生分镜、生资产与配音的实时进度、通道负载及今日产出。</p>
      </div>

      <div class="atb-head-right">
        <span class="atb-updated">{{ lastUpdatedText }}</span>
        <label class="atb-toggle">
          <input v-model="autoRefresh" type="checkbox" />
          <span>5s 同步</span>
        </label>
        <label class="atb-toggle">
          <input v-model="liveTick" type="checkbox" />
          <span>实时跳动</span>
        </label>
        <button type="button" class="btn btn-primary btn-sm atb-refresh-btn" :disabled="loading" @click="load(true)">
          <RefreshCw :size="12" :class="{ 'atb-spin': loading || refreshSpin }" aria-hidden="true" />
          <span>刷新</span>
        </button>
      </div>
    </header>

    <p v-if="error" class="atb-error" role="alert">
      <span>{{ error }}</span>
      <button type="button" class="btn btn-sm" @click="load(true)">重试</button>
    </p>

    <div v-if="!board && loading" class="atb-loading" role="status">
      <LoaderCircle :size="16" class="animate-spin" aria-hidden="true" />
      <span>正在汇总全局进行中任务…</span>
    </div>

    <template v-else-if="board">
      <ActiveTasksBoardKpi
        :board="board"
        v-model:selected-type="selectedType"
        v-model:selected-project="selectedProject"
      />
      <ActiveTasksBoardList
        :items="filteredItems"
        :total-count="board.items.length"
        :recent-finished="board.recentFinished"
        v-model:search="search"
        v-model:status-filter="statusFilter"
        :elapsed-for="elapsedFor"
        @navigate="navigateToTask"
      />
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { LoaderCircle, RefreshCw } from 'lucide-vue-next'
import ActiveTasksBoardKpi from './ActiveTasksBoardKpi.vue'
import ActiveTasksBoardList from './ActiveTasksBoardList.vue'
import { useActiveTasksBoard } from '~/composables/useActiveTasksBoard'
import {
  filterActiveTasks,
  type ActiveTaskFilterStatus,
  type ActiveTaskItem,
  type ActiveTaskType,
} from '~/utils/activeTasksBoard'

const router = useRouter()
const { close: closeSettings } = useSettingsPanel()
const emit = defineEmits<{ 'active-count': [count: number] }>()

const {
  board,
  loading,
  error,
  autoRefresh,
  liveTick,
  refreshSpin,
  lastUpdatedText,
  load,
  elapsedFor,
} = useActiveTasksBoard()

const selectedType = ref<ActiveTaskType | 'all'>('all')
const selectedProject = ref<string | 'all'>('all')
const statusFilter = ref<ActiveTaskFilterStatus>('all')
const search = ref('')

watch(
  () => board.value?.summary.activeTotal,
  (count) => {
    if (typeof count === 'number') emit('active-count', count)
  },
  { immediate: true },
)

const filteredItems = computed(() =>
  board.value
    ? filterActiveTasks(board.value.items, {
        type: selectedType.value,
        project: selectedProject.value,
        status: statusFilter.value,
        search: search.value,
      })
    : [],
)

async function navigateToTask(item: ActiveTaskItem) {
  if (!item.targetRoute) return
  closeSettings()
  await router.push(item.targetRoute)
}
</script>

<style scoped>
.atb-root { display: grid; gap: 10px; padding-bottom: 12px; }
.atb-head { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 8px; }
.atb-head-left { min-width: 0; }
.atb-title-row { display: flex; align-items: center; flex-wrap: wrap; gap: 7px; }
.atb-title {
  margin: 0; font-size: 15px; font-weight: 800; letter-spacing: -0.01em;
  background: linear-gradient(110deg, var(--text-0) 20%, var(--accent-text) 50%, var(--text-0) 80%);
  background-size: 240% 100%; -webkit-background-clip: text; background-clip: text; color: transparent;
  animation: atbHeadShimmer 5s ease-in-out infinite;
}
.atb-readonly-pill {
  padding: 1px 7px; border-radius: 999px;
  background: var(--button-bg, var(--bg-2)); border: 1px solid var(--border-strong, var(--border));
  color: var(--text-2); font-size: 10.5px; font-weight: 500;
}
.atb-live-summary {
  display: inline-flex; align-items: center; gap: 5px;
  padding: 1px 8px; border-radius: 999px;
  background: var(--accent-bg); color: var(--accent-text);
  border: 1px solid color-mix(in srgb, var(--accent) 34%, transparent);
  font-size: 11px; font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-weight: 600;
}
.atb-desc { margin: 3px 0 0; font-size: 11px; color: var(--text-2); }
.atb-head-right { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; }
.atb-updated { font-size: 11px; font-family: var(--font-mono); font-variant-numeric: tabular-nums; color: var(--text-2); }
.atb-toggle {
  display: inline-flex; align-items: center; gap: 4px;
  height: 26px; padding: 0 8px; border-radius: 8px;
  background: var(--button-bg, var(--bg-2)); border: 1px solid var(--border-strong, var(--border));
  color: var(--text-1); font-size: 11px; font-weight: 500; cursor: pointer; user-select: none;
}
.atb-toggle input { accent-color: var(--accent); }
.atb-refresh-btn { position: relative; overflow: hidden; min-height: 26px; height: 26px; padding: 0 10px; font-size: 11px; }
.atb-refresh-btn::after {
  content: ''; position: absolute; inset: 0; width: 42%;
  background: linear-gradient(105deg, transparent, rgba(255, 255, 255, 0.5), transparent);
  transform: translateX(-160%) skewX(-18deg); animation: atbBtnSweep 3.4s ease-in-out infinite;
}
.atb-spin { animation: atbSpin 0.65s linear infinite; }

.atb-error {
  display: flex; align-items: center; justify-content: space-between; gap: 8px;
  margin: 0; padding: 8px 12px; border-radius: 10px;
  background: var(--error-bg); border: 1px solid color-mix(in srgb, var(--error) 40%, transparent);
  color: var(--error); font-size: 12px;
}
.atb-loading {
  display: flex; align-items: center; justify-content: center; gap: 8px;
  padding: 40px 16px; border-radius: 12px;
  background: var(--surface-raised); border: 1px solid var(--border);
  color: var(--text-2); font-size: 12px;
}

.atb-radar { position: relative; display: inline-flex; width: 5px; height: 5px; color: var(--accent); }
.atb-radar::before { content: ''; position: absolute; inset: 0; border-radius: 50%; background: currentColor; animation: atbRadar 1.8s cubic-bezier(0, 0, 0.2, 1) infinite; }
.atb-radar::after { content: ''; position: relative; width: 100%; height: 100%; border-radius: 50%; background: currentColor; }

@keyframes atbHeadShimmer { 0% { background-position: 200% 0; } 100% { background-position: -200% 0; } }
@keyframes atbBtnSweep { 0%, 60% { transform: translateX(-160%) skewX(-18deg); } 100% { transform: translateX(360%) skewX(-18deg); } }
@keyframes atbSpin { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
@keyframes atbRadar { 0% { transform: scale(1); opacity: 0.85; } 80%, 100% { transform: scale(2.8); opacity: 0; } }
</style>
