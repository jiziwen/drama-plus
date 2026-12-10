<template>
  <section class="sv-fr-bar" role="region" aria-label="查找与替换提示词" @keydown.esc.stop.prevent="closeAndReturnFocus">
    <div class="sv-fr-row">
      <div class="sv-fr-input-wrap">
        <Search :size="13" class="sv-fr-icon" aria-hidden="true" />
        <input
          ref="queryInputEl"
          v-model="queryModel"
          type="text"
          class="sv-fr-input"
          placeholder="查找文本或 @错配资产…"
          aria-label="查找内容"
          autocomplete="off"
          spellcheck="false"
          @keydown.enter.exact.prevent="controller.nextMatch()"
          @keydown.shift.enter.prevent="controller.prevMatch()"
        />
        <button v-if="queryModel" type="button" class="sv-fr-clear" title="清空查找" aria-label="清空查找" @click="clearQuery">
          <X :size="11" aria-hidden="true" />
        </button>
      </div>

      <AppMenu
        v-if="hasMatches"
        v-model:open="distributionOpen"
        placement="bottom-start"
        :min-width="240"
        :max-height="280"
        panel-class="sv-fr-dist-menu"
      >
        <template #trigger>
          <button type="button" class="sv-fr-counter has-hits" title="点击查看命中分布并快速跳转">
            <span>第 {{ controller.activeMatchIndex.value + 1 }} / {{ matchCount }} 处</span>
            <span v-if="cardSummaryCount > 1" class="sv-fr-counter-sep">·</span>
            <span v-if="cardSummaryCount > 1">{{ cardSummaryCount }} 段</span>
            <ChevronDown :size="11" aria-hidden="true" />
          </button>
        </template>
        <div class="sv-fr-menu-head">命中分布（点击跳转）</div>
        <div class="sv-fr-menu-list">
          <button
            v-for="item in controller.cardSummaries.value"
            :key="`${item.episodeId}:${item.cardId}`"
            type="button"
            class="app-menu-item sv-fr-dist-item"
            :class="{ active: isCurrentSummary(item) }"
            @click="jumpFromDistribution(item.firstMatchGlobalIndex)"
          >
            <span class="sv-fr-dist-badge">
              <template v-if="controller.scope.value === 'project'">E{{ item.episodeNumber }}-</template>{{ String(item.cardIndex + 1).padStart(2, '0') }}
            </span>
            <span class="sv-fr-dist-title" :title="item.cardTitle">{{ item.cardTitle }}</span>
            <span class="sv-fr-dist-count">{{ item.count }} 处</span>
          </button>
        </div>
      </AppMenu>
      <span v-else class="sv-fr-counter" :class="{ empty: !!queryModel }">
        {{ queryModel ? '0 处匹配' : '输入查找' }}
      </span>

      <div class="sv-fr-nav" role="group" aria-label="跳转匹配">
        <button type="button" class="sv-fr-icon-btn" title="上一处 (Shift+Enter)" aria-label="上一处" :disabled="!hasMatches" @click="controller.prevMatch()">
          <ChevronUp :size="14" aria-hidden="true" />
        </button>
        <button type="button" class="sv-fr-icon-btn" title="下一处 (Enter)" aria-label="下一处" :disabled="!hasMatches" @click="controller.nextMatch()">
          <ChevronDown :size="14" aria-hidden="true" />
        </button>
      </div>

      <div class="sv-fr-scope" role="radiogroup" aria-label="查找范围">
        <button
          v-for="item in scopeOptions"
          :key="item.value"
          type="button"
          role="radio"
          class="sv-fr-scope-btn"
          :class="{ active: controller.scope.value === item.value }"
          :aria-checked="controller.scope.value === item.value"
          @click="controller.setScope(item.value)"
        >
          <LoaderCircle v-if="item.value === 'project' && controller.loadingAllEpisodes.value" :size="11" class="animate-spin" aria-hidden="true" />
          <span>{{ item.label }}</span>
        </button>
      </div>

      <button type="button" class="sv-fr-icon-btn sv-fr-close" title="关闭查找替换 (Esc)" aria-label="关闭查找替换" @click="closeAndReturnFocus">
        <X :size="14" aria-hidden="true" />
      </button>
    </div>

    <div class="sv-fr-row">
      <div class="sv-fr-input-wrap">
        <Replace :size="13" class="sv-fr-icon" aria-hidden="true" />
        <input
          v-model="replacementModel"
          type="text"
          class="sv-fr-input"
          placeholder="替换为（留空即删除匹配项）…"
          aria-label="替换为"
          autocomplete="off"
          spellcheck="false"
          @keydown.enter.exact.prevent="onReplaceCurrent"
          @keydown.meta.enter.prevent="onReplaceAll"
          @keydown.ctrl.enter.prevent="onReplaceAll"
        />
      </div>

      <ScriptVideoFindReplaceAssetPicker
        :assets="assets"
        :episode-asset-ids="episodeAssetIds"
        :selected-value="replacementModel"
        @select="controller.pickReplacementAsset($event)"
      />

      <div class="sv-fr-actions">
        <button type="button" class="sv-fr-btn" :disabled="!canReplace" title="替换当前高亮处 (Enter)" @click="onReplaceCurrent">
          替换当前
        </button>
        <button type="button" class="sv-fr-btn sv-fr-btn-primary" :disabled="!canReplace" title="替换当前范围内全部匹配 (Cmd/Ctrl+Enter)" @click="onReplaceAll">
          全部替换<span v-if="hasMatches"> ({{ matchCount }})</span>
        </button>
        <button
          v-if="controller.lastUndo.value"
          type="button"
          class="sv-fr-btn sv-fr-btn-undo"
          :disabled="controller.replacing.value"
          :title="controller.lastUndo.value.label"
          @click="controller.undoLastReplace()"
        >
          <RotateCcw :size="12" aria-hidden="true" />
          <span>撤销替换</span>
        </button>
      </div>
    </div>

    <div v-if="suspiciousChips.length" class="sv-fr-row sv-fr-suspicious-row">
      <span class="sv-fr-suspicious-label">
        <Sparkles :size="12" aria-hidden="true" />
        <span>疑似错配</span>
      </span>
      <div class="sv-fr-chips">
        <button
          v-for="chip in suspiciousChips"
          :key="chip.token"
          type="button"
          class="sv-fr-chip"
          :class="{ active: queryModel === chip.token }"
          :title="chipTooltip(chip)"
          @click="controller.applySuspiciousChip(chip)"
        >
          <span class="sv-fr-chip-token">{{ chip.token }}</span>
          <span class="sv-fr-chip-count">{{ chip.count }}处</span>
          <template v-if="chip.suggestedAsset">
            <span class="sv-fr-chip-arrow">→</span>
            <span class="sv-fr-chip-suggest" :data-reference-asset-kind="chip.suggestedAsset.kind === 'character' ? 'role' : chip.suggestedAsset.kind">@{{ chip.suggestedAsset.name }}</span>
          </template>
        </button>
      </div>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from "vue";
import { ChevronDown, ChevronUp, LoaderCircle, Replace, RotateCcw, Search, Sparkles, X } from "lucide-vue-next";
import ScriptVideoFindReplaceAssetPicker from "./ScriptVideoFindReplaceAssetPicker.vue";
import type { ScriptVideoFindReplaceController } from "~/composables/useScriptVideoFindReplace";
import type { PreviewAsset } from "~/utils/scriptVideoPreview";
import type { FindReplaceCardSummary, FindReplaceScope, SuspiciousMentionChip } from "~/utils/scriptVideoFindReplace";

const props = defineProps<{
  controller: ScriptVideoFindReplaceController;
  assets: readonly PreviewAsset[];
  episodeAssetIds?: readonly string[];
  activeEpisodeId: string;
  activeCardId: string;
}>();

const emit = defineEmits<{ close: [] }>();
const queryInputEl = ref<HTMLInputElement>();
const distributionOpen = ref(false);

const scopeOptions: Array<{ value: FindReplaceScope; label: string }> = [
  { value: "card", label: "仅本段" },
  { value: "episode", label: "本集全部" },
  { value: "project", label: "全项目" },
];

const queryModel = computed({
  get: () => props.controller.query.value,
  set: (v: string) => { props.controller.query.value = v; },
});
const replacementModel = computed({
  get: () => props.controller.replacement.value,
  set: (v: string) => { props.controller.replacement.value = v; },
});
const matchCount = computed(() => props.controller.matches.value.length);
const hasMatches = computed(() => matchCount.value > 0);
const cardSummaryCount = computed(() => props.controller.cardSummaries.value.length);
const suspiciousChips = computed(() => props.controller.suspiciousChips.value);
const canReplace = computed(
  () => !props.controller.replacing.value && hasMatches.value && Boolean(queryModel.value) && queryModel.value !== replacementModel.value,
);

function chipTooltip(chip: SuspiciousMentionChip) {
  const parts = [`出现 ${chip.count} 处（${chip.cardCount} 个片段）`];
  parts.push(chip.suggestedAsset ? `点击自动填入并推荐替换为 @${chip.suggestedAsset.name}` : "点击自动填入查找框");
  return parts.join(" · ");
}

function isCurrentSummary(item: FindReplaceCardSummary) {
  return item.episodeId === props.activeEpisodeId && item.cardId === props.activeCardId;
}

function jumpFromDistribution(globalIndex: number) {
  distributionOpen.value = false;
  void props.controller.jumpToMatchIndex(globalIndex);
}

function clearQuery() {
  queryModel.value = "";
  queryInputEl.value?.focus();
}

function closeAndReturnFocus() {
  props.controller.closeBar();
  emit("close");
}

function onReplaceCurrent() { if (canReplace.value) void props.controller.replaceCurrent(); }
function onReplaceAll() { if (canReplace.value) void props.controller.replaceAll(); }

function focusQueryInput() {
  void nextTick(() => {
    const input = queryInputEl.value;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  });
}

watch(() => props.controller.focusQueryToken.value, focusQueryInput);
onMounted(focusQueryInput);
</script>

<style scoped>
.sv-fr-bar { display: flex; flex-direction: column; gap: 6px; padding: 8px 22px; border-bottom: 1px solid var(--border); background: var(--surface-1, var(--bg-1)); }
.sv-fr-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; min-width: 0; }
.sv-fr-input-wrap {
  position: relative; display: flex; align-items: center; flex: 1 1 200px; min-width: 160px; max-width: 360px;
  height: 28px; padding: 0 8px; gap: 6px; border: 1px solid var(--border); border-radius: var(--radius-sm, 6px);
  background: var(--surface-raised, var(--bg-2)); transition: border-color 0.15s ease;
}
.sv-fr-input-wrap:focus-within { border-color: var(--accent); }
.sv-fr-icon { flex: none; color: var(--text-3); }
.sv-fr-input { flex: 1; min-width: 0; border: 0; outline: none; background: transparent; color: var(--text-0); font: inherit; font-size: 12px; }
.sv-fr-input::placeholder { color: var(--text-3); }
.sv-fr-clear {
  display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px;
  padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--text-3); cursor: pointer;
}
.sv-fr-clear:hover { background: var(--bg-2); color: var(--text-0); }
.sv-fr-counter {
  display: inline-flex; align-items: center; gap: 3px; height: 26px; padding: 0 8px;
  border: 1px solid transparent; border-radius: var(--radius-sm, 6px); background: transparent;
  color: var(--text-3); font-size: 11px; white-space: nowrap;
}
.sv-fr-counter.has-hits { border-color: var(--border); background: var(--accent-bg); color: var(--accent-text, var(--accent)); font-weight: 550; cursor: pointer; }
.sv-fr-counter.has-hits:hover { border-color: var(--accent); }
.sv-fr-counter.empty { color: var(--warning, #d97706); }
.sv-fr-counter-sep { opacity: 0.55; }
.sv-fr-nav { display: inline-flex; align-items: center; gap: 2px; }
.sv-fr-icon-btn {
  display: inline-flex; align-items: center; justify-content: center; width: 26px; height: 26px; padding: 0;
  border: 1px solid var(--border); border-radius: var(--radius-sm, 6px); background: var(--surface-raised, var(--bg-2));
  color: var(--text-1, var(--text-0)); cursor: pointer;
}
.sv-fr-icon-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent-text, var(--accent)); }
.sv-fr-icon-btn:disabled { opacity: 0.4; cursor: not-allowed; }
.sv-fr-close { margin-left: auto; border-color: transparent; background: transparent; color: var(--text-2); }
.sv-fr-close:hover { background: var(--bg-2); border-color: var(--border); }
.sv-fr-scope { display: inline-flex; align-items: center; padding: 2px; border: 1px solid var(--border); border-radius: var(--radius-sm, 6px); background: var(--bg-2); }
.sv-fr-scope-btn {
  display: inline-flex; align-items: center; gap: 4px; height: 22px; padding: 0 8px; border: 0;
  border-radius: calc(var(--radius-sm, 6px) - 2px); background: transparent; color: var(--text-2);
  font: inherit; font-size: 11px; white-space: nowrap; cursor: pointer;
}
.sv-fr-scope-btn.active { background: var(--surface-raised, var(--surface-0)); color: var(--accent-text, var(--accent)); font-weight: 600; box-shadow: 0 1px 2px rgba(0, 0, 0, 0.12); }
.sv-fr-actions { display: inline-flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sv-fr-btn {
  display: inline-flex; align-items: center; gap: 4px; height: 28px; padding: 0 10px;
  border: 1px solid var(--border); border-radius: var(--radius-sm, 6px); background: var(--surface-raised, var(--bg-2));
  color: var(--text-0); font: inherit; font-size: 12px; white-space: nowrap; cursor: pointer;
}
.sv-fr-btn:hover:not(:disabled) { border-color: var(--accent); color: var(--accent-text, var(--accent)); }
.sv-fr-btn:disabled { opacity: 0.45; cursor: not-allowed; }
.sv-fr-btn-primary { border-color: var(--accent); background: var(--accent); color: var(--accent-fg, #fff); font-weight: 550; }
.sv-fr-btn-primary:hover:not(:disabled) { filter: brightness(1.06); color: var(--accent-fg, #fff); }
.sv-fr-btn-undo { border-color: var(--warning, #d97706); background: var(--warning-bg); color: var(--warning, #d97706); }
.sv-fr-btn-undo:hover:not(:disabled) { filter: brightness(1.05); color: var(--warning, #d97706); }
.sv-fr-suspicious-row { padding-top: 2px; align-items: flex-start; }
.sv-fr-suspicious-label { display: inline-flex; align-items: center; gap: 4px; height: 22px; color: var(--warning, #d97706); font-size: 11px; font-weight: 600; white-space: nowrap; }
.sv-fr-chips { display: flex; flex: 1; flex-wrap: wrap; gap: 5px; min-width: 0; }
.sv-fr-chip {
  display: inline-flex; align-items: center; gap: 4px; max-width: 100%; height: 22px; padding: 0 8px;
  border: 1px solid color-mix(in srgb, var(--warning, #d97706) 35%, var(--border)); border-radius: 999px;
  background: var(--warning-bg); color: var(--text-0); font: inherit; font-size: 11px; cursor: pointer;
}
.sv-fr-chip:hover, .sv-fr-chip.active { border-color: var(--warning, #d97706); box-shadow: 0 0 0 1px color-mix(in srgb, var(--warning, #d97706) 30%, transparent); }
.sv-fr-chip-token { color: var(--warning, #d97706); font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 180px; }
.sv-fr-chip-count { color: var(--text-2); font-size: 10px; }
.sv-fr-chip-arrow { color: var(--text-3); }
.sv-fr-chip-suggest { color: var(--mention-color, var(--accent-text)); font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 140px; }
.sv-fr-menu-head { padding: 5px 8px; font-size: 11px; font-weight: 600; color: var(--text-3); border-bottom: 1px solid var(--border); }
.sv-fr-menu-list { display: flex; flex-direction: column; padding: 4px; max-height: 220px; overflow-y: auto; }
.sv-fr-dist-item { display: flex; align-items: center; gap: 6px; width: 100%; font-size: 12px; }
.sv-fr-dist-item.active { background: var(--accent-bg); color: var(--accent-text, var(--accent)); }
.sv-fr-dist-badge { flex: none; padding: 1px 5px; border-radius: 4px; background: var(--bg-2); color: var(--text-2); font-size: 10px; font-weight: 600; }
.sv-fr-dist-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; text-align: left; }
.sv-fr-dist-count { flex: none; font-size: 11px; color: var(--accent-text, var(--accent)); font-weight: 600; }
</style>
