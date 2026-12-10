<template>
  <AppMenu
    v-model:open="open"
    placement="bottom-start"
    :min-width="260"
    :max-height="340"
    panel-class="sv-fr-asset-menu"
  >
    <template #trigger>
      <button type="button" class="sv-fr-picker-btn" title="选择项目资产填入替换框">
        <span>选资产</span>
        <ChevronDown :size="12" aria-hidden="true" />
      </button>
    </template>

    <div class="sv-fr-asset-search">
      <Search :size="12" aria-hidden="true" />
      <input
        ref="searchInputEl"
        v-model="searchQuery"
        type="search"
        placeholder="搜索角色、场景、道具…"
        aria-label="搜索项目资产"
        autocomplete="off"
        @keydown.esc.stop="open = false"
      />
    </div>

    <button
      type="button"
      class="app-menu-item sv-fr-clear-option"
      @click="choose(null)"
    >
      <Eraser :size="13" aria-hidden="true" />
      <span>留空（直接删除匹配项）</span>
    </button>

    <div class="sv-fr-asset-list">
      <template v-if="groupedAssets.length">
        <template v-for="group in groupedAssets" :key="group.label">
          <div class="app-menu-group-label">{{ group.label }}</div>
          <button
            v-for="asset in group.items"
            :key="asset.id"
            type="button"
            class="app-menu-item sv-fr-asset-item"
            :class="{ selected: selectedValue === `@${asset.name}` }"
            :data-reference-asset-kind="assetTokenKind(asset)"
            @click="choose(asset)"
          >
            <span class="sv-fr-asset-thumb">
              <img
                v-if="asset.image"
                :src="thumbOf(asset.image)"
                alt=""
                loading="lazy"
                decoding="async"
              />
              <component v-else :is="assetIcon(asset.kind)" :size="12" aria-hidden="true" />
            </span>
            <span class="sv-fr-asset-name" :title="asset.name">@{{ asset.name }}</span>
            <span v-if="episodeAssetIdSet.has(asset.id)" class="sv-fr-asset-tag">本集</span>
          </button>
        </template>
      </template>
      <div v-else class="sv-fr-asset-empty">未找到匹配资产</div>
    </div>
  </AppMenu>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from "vue";
import {
  ChevronDown,
  Eraser,
  Headphones,
  MapPin,
  Package,
  PawPrint,
  Search,
  User,
} from "lucide-vue-next";
import { thumbOf } from "~/composables/useMedia";
import { isScriptVideoPromptUpload } from "../../../backend/src/services/script-video-mentions";
import type { PreviewAsset } from "~/utils/scriptVideoPreview";

const props = defineProps<{
  assets: readonly PreviewAsset[];
  episodeAssetIds?: readonly string[];
  selectedValue: string;
}>();

const emit = defineEmits<{
  select: [asset: PreviewAsset | null];
}>();

const open = ref(false);
const searchQuery = ref("");
const searchInputEl = ref<HTMLInputElement>();

const episodeAssetIdSet = computed(() => new Set(props.episodeAssetIds ?? []));

const kindOrder: Record<string, { label: string; rank: number }> = {
  character: { label: "角色", rank: 1 },
  scene: { label: "场景", rank: 2 },
  prop: { label: "道具", rank: 3 },
  creature: { label: "生物", rank: 4 },
  audio: { label: "音效/音色", rank: 5 },
};

const groupedAssets = computed(() => {
  const q = searchQuery.value.trim().toLowerCase();
  const inEp = episodeAssetIdSet.value;
  const filtered = props.assets.filter((asset) => {
    if (!asset.name) return false;
    if (!q) return true;
    const haystack = [asset.name, ...(asset.aliases ?? []), kindOrder[asset.kind]?.label ?? ""]
      .join(" ")
      .toLowerCase();
    return haystack.includes(q);
  });

  const sorted = [...filtered].sort((a, b) => {
    const aEp = inEp.has(a.id) ? 0 : 1;
    const bEp = inEp.has(b.id) ? 0 : 1;
    if (aEp !== bEp) return aEp - bEp;
    return a.name.localeCompare(b.name, "zh-CN");
  });

  const groups = new Map<string, { rank: number; label: string; items: PreviewAsset[] }>();
  for (const asset of sorted) {
    const meta = kindOrder[asset.kind] ?? { label: "其他资产", rank: 9 };
    const existing = groups.get(meta.label);
    if (existing) existing.items.push(asset);
    else groups.set(meta.label, { rank: meta.rank, label: meta.label, items: [asset] });
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank);
});

function assetTokenKind(asset: PreviewAsset) {
  if (asset.kind !== "audio" && isScriptVideoPromptUpload(asset)) return "reference";
  return asset.kind === "scene" || asset.kind === "prop" || asset.kind === "creature" || asset.kind === "audio"
    ? asset.kind
    : "role";
}

function assetIcon(kind: PreviewAsset["kind"]) {
  if (kind === "scene") return MapPin;
  if (kind === "prop") return Package;
  if (kind === "creature") return PawPrint;
  if (kind === "audio") return Headphones;
  return User;
}

function choose(asset: PreviewAsset | null) {
  emit("select", asset);
  open.value = false;
  searchQuery.value = "";
}

watch(open, (isOpen) => {
  if (!isOpen) {
    searchQuery.value = "";
    return;
  }
  void nextTick(() => searchInputEl.value?.focus({ preventScroll: true }));
});
</script>

<style scoped>
.sv-fr-picker-btn {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  height: 28px;
  padding: 0 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm, 6px);
  background: var(--surface-raised, var(--bg-2));
  color: var(--text-0);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.sv-fr-picker-btn:hover {
  border-color: var(--accent);
  color: var(--accent-text, var(--accent));
}
.sv-fr-asset-search {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 8px;
  border-bottom: 1px solid var(--border);
  color: var(--text-3);
}
.sv-fr-asset-search input {
  flex: 1;
  min-width: 0;
  height: 24px;
  border: 0;
  outline: none;
  background: transparent;
  color: var(--text-0);
  font: inherit;
  font-size: 12px;
}
.sv-fr-clear-option {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  color: var(--text-2);
  font-size: 12px;
  border-bottom: 1px solid var(--border);
  border-radius: 0;
}
.sv-fr-asset-list {
  max-height: 240px;
  overflow-y: auto;
  padding: 4px;
}
.sv-fr-asset-item {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  font-size: 12px;
}
.sv-fr-asset-item.selected {
  background: var(--mention-background, var(--accent-bg));
  color: var(--mention-color, var(--accent-text));
}
.sv-fr-asset-thumb {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--mention-background, var(--bg-2));
  color: var(--mention-color, var(--text-2));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  flex-shrink: 0;
}
.sv-fr-asset-thumb img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.sv-fr-asset-name {
  flex: 1;
  min-width: 0;
  color: var(--mention-color, var(--text-0));
  font-weight: 550;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: left;
}
.sv-fr-asset-tag {
  flex: none;
  padding: 1px 5px;
  border-radius: 999px;
  background: var(--accent-bg);
  color: var(--accent-text, var(--accent));
  font-size: 10px;
}
.sv-fr-asset-empty {
  padding: 14px 8px;
  text-align: center;
  font-size: 12px;
  color: var(--text-3);
}
</style>
