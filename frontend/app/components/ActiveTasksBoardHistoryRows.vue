<template>
  <div v-if="pagedItems.length" class="atb-rows">
    <article
      v-for="item in pagedItems"
      :key="item.id"
      class="atb-row"
      :class="{ 'is-failed': !item.ok }"
      :data-reference-asset-kind="ACTIVE_TASK_TYPE_META[item.type].assetKind"
    >
      <div class="atb-row-main">
        <div class="atb-row-body">
          <div class="atb-row-top">
            <span class="atb-type-badge">{{ ACTIVE_TASK_TYPE_META[item.type].label }}</span>
            <strong class="atb-row-title" :title="item.title">{{ item.title }}</strong>
            <span class="atb-state-badge" :class="item.ok ? 'is-ok' : 'is-err'">
              {{ item.ok ? '已完成' : '失败' }}
            </span>
          </div>

          <div class="atb-row-meta">
            <span class="atb-meta-proj">《{{ item.projectTitle }}》· {{ item.episodeLabel }}</span>
            <span>{{ item.provider }} · {{ item.model }}</span>
            <span class="atb-meta-elapsed">
              <template v-if="item.durationSec !== null">耗时 {{ formatTaskElapsed(item.durationSec) }} · </template>
              结束于 {{ formatHistoryTime(item.finishedAt) }}
            </span>
          </div>

          <div v-if="item.reason" class="atb-fail-reason" :title="item.reason">
            失败原因：{{ item.reason }}
          </div>
        </div>

        <div class="atb-row-actions">
          <button
            v-if="item.targetRoute"
            type="button"
            class="atb-btn"
            @click="emit('navigate', item.targetRoute)"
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
              <span class="atb-detail-k">起止时间 / 发起人</span>
              <div class="atb-detail-v">
                {{ formatHistoryTime(item.startedAt) }} → {{ formatClockTime(item.finishedAt) }} · {{ item.owner }}
              </div>
            </div>
            <div>
              <span class="atb-detail-k">执行结果</span>
              <div class="atb-detail-v" :class="{ 'is-err': !item.ok }">
                {{ item.ok ? '生成成功' : (item.reason || '执行失败') }}
              </div>
            </div>
            <div>
              <span class="atb-detail-k">通道 / 模型</span>
              <div class="atb-detail-v">{{ item.provider }} · {{ item.model }}</div>
            </div>
          </div>
        </div>
      </div>
    </article>

    <div v-if="totalPages > 1" class="atb-pagination">
      <span>第 {{ page }} / {{ totalPages }} 页 · 共 {{ items.length }} 条记录</span>
      <div class="atb-pagination-actions">
        <button type="button" class="atb-btn" :disabled="page <= 1" @click="page -= 1">上一页</button>
        <button type="button" class="atb-btn" :disabled="page >= totalPages" @click="page += 1">下一页</button>
      </div>
    </div>
  </div>

  <div v-else class="atb-empty">
    <CheckCircle2 :size="18" aria-hidden="true" />
    <strong>{{ totalCount > 0 ? '没有符合筛选条件的历史任务' : '所选时间范围内暂无历史任务记录' }}</strong>
    <p>{{ totalCount > 0 ? '可清空搜索词或切换上方筛选条件查看全部记录。' : '可切换上方时间范围（昨天、近 7 天、近 30 天或自定义日期）查看更多历史任务。' }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { CheckCircle2, Copy, ExternalLink } from 'lucide-vue-next'
import { toast } from 'vue-sonner'
import {
  ACTIVE_TASK_TYPE_META,
  formatClockTime,
  formatHistoryTime,
  formatTaskElapsed,
  type ActiveTaskHistoryItem,
} from '~/utils/activeTasksBoard'

const PAGE_SIZE = 10

const props = defineProps<{
  items: readonly ActiveTaskHistoryItem[]
  totalCount: number
}>()

const emit = defineEmits<{
  navigate: [targetRoute: string]
}>()

const expandedIds = ref<Set<string>>(new Set())
const page = ref(1)

const totalPages = computed(() => Math.max(1, Math.ceil(props.items.length / PAGE_SIZE)))
const pagedItems = computed(() => {
  const safePage = Math.min(page.value, totalPages.value)
  const start = (safePage - 1) * PAGE_SIZE
  return props.items.slice(start, start + PAGE_SIZE)
})

watch(() => props.items.length, () => {
  if (page.value > totalPages.value) page.value = 1
})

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
.atb-rows { display: flex; flex-direction: column; }
.atb-row { position: relative; padding: 10px 14px; transition: background-color 0.18s ease; }
.atb-row + .atb-row { border-top: 1px solid var(--border); }
.atb-row:hover { background: var(--bg-hover, color-mix(in srgb, var(--accent) 5%, transparent)); }
.atb-row.is-failed { background: color-mix(in srgb, var(--error) 4%, transparent); }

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
.atb-state-badge.is-ok { background: var(--success-bg); color: var(--success); border: 1px solid color-mix(in srgb, var(--success) 38%, transparent); }
.atb-state-badge.is-err { background: var(--error-bg); color: var(--error); border: 1px solid color-mix(in srgb, var(--error) 40%, transparent); }

.atb-row-meta { display: flex; flex-wrap: wrap; gap: 4px 12px; font-size: 11px; color: var(--text-2); font-weight: 500; }
.atb-meta-proj { color: var(--text-1); font-weight: 600; }
.atb-meta-elapsed { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-weight: 600; color: var(--text-1); }
.atb-fail-reason { font-size: 11px; color: var(--error); font-weight: 500; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }

.atb-row-actions { display: flex; align-items: center; gap: 6px; flex: none; }
.atb-btn {
  display: inline-flex; align-items: center; gap: 4px;
  height: 24px; padding: 0 9px; border-radius: 7px;
  border: 1px solid var(--border-strong, var(--border));
  background: var(--button-bg, var(--bg-2)); color: var(--button-text, var(--text-0));
  font: inherit; font-size: 11px; font-weight: 600; cursor: pointer;
  transition: border-color 0.16s ease, box-shadow 0.16s ease, transform 0.12s ease;
}
.atb-btn:hover:not(:disabled) { border-color: var(--accent); box-shadow: 0 0 12px var(--accent-glow); transform: translateY(-1px); }
.atb-btn:disabled { opacity: 0.42; cursor: not-allowed; }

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
.atb-detail-v.is-err { color: var(--error); }
.atb-detail-id { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.atb-detail-id code { font-family: var(--font-mono); color: var(--text-0); }
.atb-copy-btn { display: inline-flex; align-items: center; gap: 3px; border: 0; background: transparent; padding: 0; color: var(--accent-text); font-size: 11px; font-weight: 600; cursor: pointer; }
.atb-copy-btn:hover { text-decoration: underline; }

.atb-pagination {
  display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;
  padding: 8px 12px; border-top: 1px solid var(--border);
  background: color-mix(in srgb, var(--surface-muted, var(--bg-1)) 45%, transparent);
  font-size: 11px; color: var(--text-2); font-family: var(--font-mono); font-variant-numeric: tabular-nums;
}
.atb-pagination-actions { display: flex; align-items: center; gap: 6px; }

.atb-empty { display: grid; place-items: center; gap: 4px; padding: 28px 16px; text-align: center; color: var(--text-2); }
.atb-empty strong { font-size: 12.5px; color: var(--text-0); }
.atb-empty p { margin: 0; font-size: 11px; color: var(--text-3); }
</style>
