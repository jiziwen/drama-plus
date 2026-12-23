<template>
  <div class="sdv-root">
    <div v-if="diffResult.identical" class="sdv-empty">
      <CheckCircle2 :size="18" class="sdv-empty-icon" />
      <span>当前内容与修改前一致，没有差异。</span>
    </div>

    <template v-else>
      <div class="sdv-bar">
        <div class="sdv-bar-left">
          <span class="sdv-hint">已自动定位改动位置（红色是原来的写法，绿色是现在的写法）</span>
          <button
            v-if="canSwitchBasis"
            type="button"
            class="sdv-text-btn"
            @click="useBaseline = !useBaseline"
          >
            {{ useBaseline ? '只看最近一次修改' : '查看相比出厂原版的全部修改' }}
          </button>
        </div>

        <button type="button" class="sdv-text-btn" @click="expandAll = !expandAll">
          {{ expandAll ? '收起未改动的段落' : '展开全部原文' }}
        </button>
      </div>

      <div class="sdv-frame">
        <div class="sdv-head">
          <div class="sdv-col-head is-old">
            <span class="sdv-dot is-old" />
            <strong>原来是啥</strong>
          </div>
          <div class="sdv-col-head is-new">
            <span class="sdv-dot is-new" />
            <strong>现在改成了啥</strong>
          </div>
        </div>

        <div class="sdv-body">
          <template v-for="block in diffResult.blocks" :key="block.id">
            <button
              v-if="block.type === 'collapsed' && !expandedBlocks.has(block.id)"
              type="button"
              class="sdv-fold"
              @click="toggleBlock(block.id)"
            >
              <ChevronsUpDown :size="13" />
              <span>中间有 {{ block.collapsedCount }} 行没有改动（点击展开）</span>
            </button>

            <template v-else>
              <div v-for="row in block.sideRows" :key="row.key" class="sdv-row">
                <div class="sdv-cell" :class="`is-${row.oldKind}`">
                  <span class="sdv-text">
                    <template v-for="(sp, sIdx) in row.oldSpans" :key="sIdx">
                      <mark v-if="sp.changed && row.oldKind === 'remove'" class="sdv-mark-del">{{ sp.text }}</mark>
                      <span v-else>{{ sp.text }}</span>
                    </template>
                  </span>
                </div>

                <div class="sdv-cell" :class="`is-${row.newKind}`">
                  <span class="sdv-text">
                    <template v-for="(sp, sIdx) in row.newSpans" :key="sIdx">
                      <mark v-if="sp.changed && row.newKind === 'add'" class="sdv-mark-add">{{ sp.text }}</mark>
                      <span v-else>{{ sp.text }}</span>
                    </template>
                  </span>
                </div>
              </div>
            </template>
          </template>
        </div>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
import { CheckCircle2, ChevronsUpDown } from 'lucide-vue-next'
import { buildDocumentDiff } from '~/utils/textDiff'

const props = defineProps<{
  filePath: string
  currentContent: string
  previousContent: string
  baselineContent: string
  hasRecentDiff: boolean
  hasBaselineDiff: boolean
}>()

const useBaseline = ref(false)
const expandAll = ref(false)
const expandedBlocks = reactive(new Set<string>())

const canSwitchBasis = computed(() =>
  props.hasRecentDiff && props.hasBaselineDiff && props.previousContent !== props.baselineContent,
)

watch(
  () => [props.filePath, props.hasRecentDiff, props.hasBaselineDiff] as const,
  ([, hasRec, hasBase]) => {
    expandedBlocks.clear()
    useBaseline.value = !hasRec && hasBase
  },
  { immediate: true },
)

const oldTargetText = computed(() =>
  useBaseline.value ? props.baselineContent : props.previousContent,
)

const diffResult = computed(() =>
  buildDocumentDiff(oldTargetText.value, props.currentContent, {
    contextLines: 3,
    expandAll: expandAll.value,
  }),
)

function toggleBlock(id: string) {
  if (expandedBlocks.has(id)) expandedBlocks.delete(id)
  else expandedBlocks.add(id)
}
</script>

<style scoped>
.sdv-root { display: flex; flex-direction: column; gap: 10px; }
.sdv-empty {
  padding: 22px 18px; border-radius: 11px; border: 1px dashed var(--border);
  background: var(--surface-soft, var(--bg-1));
  display: flex; align-items: center; gap: 10px; font-size: 13px; color: var(--text-2);
}
.sdv-empty-icon { color: var(--accent-text, var(--accent)); flex-shrink: 0; }
.sdv-bar { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px; padding: 0 2px; }
.sdv-bar-left { display: flex; align-items: center; flex-wrap: wrap; gap: 10px; }
.sdv-hint { font-size: 12.5px; color: var(--text-2); }
.sdv-text-btn {
  border: 0; background: none; padding: 0; cursor: pointer;
  font-size: 12px; font-weight: 600; color: var(--accent-text, var(--accent));
}
.sdv-text-btn:hover { text-decoration: underline; }
.sdv-frame {
  border: 1px solid var(--border); border-radius: 12px;
  background: var(--surface-input, var(--bg-0));
}
.sdv-head {
  position: sticky; top: 0; z-index: 2;
  display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  border-bottom: 1px solid var(--border); border-radius: 11px 11px 0 0;
  background: var(--surface-soft, var(--bg-1));
}
.sdv-col-head { padding: 10px 16px; display: flex; align-items: center; gap: 7px; font-size: 13px; color: var(--text-0); }
.sdv-col-head.is-old { border-right: 1px solid var(--border); background: rgba(239, 68, 68, 0.06); }
.sdv-col-head.is-new { background: rgba(16, 185, 129, 0.07); }
.sdv-dot { width: 8px; height: 8px; border-radius: 999px; flex-shrink: 0; }
.sdv-dot.is-old { background: #ef4444; }
.sdv-dot.is-new { background: #10b981; }
.sdv-body { font-size: 13px; line-height: 1.7; }
.sdv-fold {
  width: 100%; border: 0; border-top: 1px solid var(--border); border-bottom: 1px solid var(--border);
  padding: 7px 14px; background: var(--surface-soft, var(--bg-1)); color: var(--text-2);
  font-size: 12px; display: flex; align-items: center; justify-content: center; gap: 6px; cursor: pointer;
}
.sdv-fold:hover { color: var(--accent-text, var(--accent)); background: var(--bg-hover); }
.sdv-row { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); }
.sdv-row > .sdv-cell:first-child { border-right: 1px solid var(--border); }
.sdv-cell {
  padding: 3px 16px; min-width: 0; white-space: pre-wrap; word-break: break-word; color: var(--text-1);
}
.sdv-cell.is-empty { background: rgba(128, 128, 128, 0.04); }
.sdv-cell.is-remove { background: rgba(239, 68, 68, 0.12); color: var(--text-0); }
.sdv-cell.is-add { background: rgba(16, 185, 129, 0.13); color: var(--text-0); }
.sdv-text { display: block; min-height: 1.4em; }
.sdv-mark-del { background: rgba(239, 68, 68, 0.34); color: inherit; border-radius: 3px; padding: 0 2px; }
.sdv-mark-add { background: rgba(16, 185, 129, 0.36); color: inherit; border-radius: 3px; padding: 0 2px; }
@media (max-width: 760px) {
  .sdv-head, .sdv-row { grid-template-columns: 1fr; }
  .sdv-row > .sdv-cell:first-child { border-right: 0; border-bottom: 1px dashed var(--border); }
}
</style>
