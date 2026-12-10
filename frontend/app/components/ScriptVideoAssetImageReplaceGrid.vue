<template>
  <div v-if="loading && !hasAnyItems" class="vp-replace-state" role="status">
    <LoaderCircle :size="20" class="animate-spin" aria-hidden="true" />
    <span>正在读取跨项目资产图库…</span>
  </div>

  <div v-else-if="error && !hasAnyItems" class="vp-replace-state is-error" role="alert">
    <span>{{ error }}</span>
    <button type="button" class="btn btn-sm" :disabled="busy" @click="emit('reload')">重试读取</button>
  </div>

  <template v-else-if="visibleItems.length">
    <div class="vp-replace-grid" role="listbox" aria-label="可选项目图片列表">
      <div
        v-for="item in visibleItems"
        :key="item.key"
        class="vp-replace-card"
        :class="{
          'is-exact': item.matchType === 'exact',
          'is-current': item.isCurrentImage,
        }"
      >
        <div class="vp-replace-thumb-wrap">
          <button
            type="button"
            class="vp-replace-card-pick"
            role="option"
            :aria-selected="item.isCurrentImage"
            :aria-label="`选用 ${item.projectTitle} 的 ${item.name} 图片替换`"
            :disabled="busy || item.isCurrentImage"
            @click="emit('choose', item)"
          >
            <img
              :src="displaySrc(item.image)"
              :alt="`${item.projectTitle} · ${item.name}`"
              loading="lazy"
              decoding="async"
              @error="onThumbError(item.image)"
            />
          </button>
          <div class="vp-replace-badges" aria-hidden="true">
            <span v-if="item.matchBadge" class="vp-replace-badge" :class="`is-${item.matchType}`">{{ item.matchBadge }}</span>
            <span v-if="item.isCurrentImage" class="vp-replace-badge is-active">当前图片</span>
          </div>
          <button
            type="button"
            class="vp-replace-zoom"
            :aria-label="`查看大图 ${item.projectTitle} · ${item.name}`"
            title="查看大图"
            @click.stop="emit('preview', { image: item.image, name: `${item.projectTitle} · ${item.name}`, trigger: $event.currentTarget })"
          >
            <ZoomIn :size="12" aria-hidden="true" />
          </button>
        </div>

        <div class="vp-replace-card-body">
          <div class="vp-replace-card-title-row" :data-reference-asset-kind="item.kind === 'character' ? 'role' : item.kind">
            <strong class="vp-replace-card-name" :title="item.name">{{ item.name }}</strong>
            <span class="vp-replace-kind-pill">{{ CROSS_PROJECT_KIND_LABELS[item.kind] }}</span>
          </div>
          <div class="vp-replace-card-meta">
            <span v-if="item.versionLabel" class="vp-replace-version" :title="item.versionLabel">{{ item.versionLabel }}</span>
            <span class="vp-replace-project" :title="item.projectTitle">{{ item.projectTitle }}</span>
          </div>
          <button
            type="button"
            class="btn btn-sm vp-replace-use-btn"
            :class="{ 'btn-primary': item.matchType === 'exact' && !item.isCurrentImage }"
            :disabled="busy || item.isCurrentImage"
            @click="emit('choose', item)"
          >
            <Check v-if="item.isCurrentImage" :size="12" aria-hidden="true" />
            {{ item.isCurrentImage ? '当前使用中' : '选用此图' }}
          </button>
        </div>
      </div>
    </div>

    <button
      v-if="items.length > visibleLimit"
      type="button"
      class="btn btn-ghost btn-sm vp-replace-more"
      :disabled="busy"
      @click="visibleLimit += PAGE_SIZE"
    >
      显示更多（剩余 {{ items.length - visibleLimit }} 张）
    </button>
  </template>

  <div v-else class="vp-replace-state" role="status">
    <span v-if="hasActiveFilter">没有匹配的候选图片，可调整搜索词或切换分类筛选。</span>
    <span v-else-if="selectedScope === SCOPE_ALL_OTHER">其他项目暂无已生成或已上传的资产图片，可直接在上方上传本地图片。</span>
    <span v-else>所选项目暂无可用的资产图片，可切换其他项目或直接上传本地图片。</span>
    <button v-if="hasActiveFilter" type="button" class="btn btn-ghost btn-sm" @click="emit('reset-filters')">
      清除筛选条件
    </button>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { Check, LoaderCircle, ZoomIn } from 'lucide-vue-next'
import { thumbOf } from '~/composables/useMedia'
import {
  CROSS_PROJECT_KIND_LABELS,
  SCOPE_ALL_OTHER,
  type RankedCrossProjectImageItem,
} from '~/utils/scriptVideoCrossProjectImages'

const PAGE_SIZE = 36

const props = withDefaults(defineProps<{
  items: readonly RankedCrossProjectImageItem[]
  hasAnyItems: boolean
  selectedScope: string
  hasActiveFilter: boolean
  loading?: boolean
  error?: string
  busy?: boolean
}>(), {
  loading: false,
  error: '',
  busy: false,
})

const emit = defineEmits<{
  reload: []
  choose: [item: RankedCrossProjectImageItem]
  'reset-filters': []
  preview: [payload: { image: string; name: string; trigger: EventTarget | null }]
}>()

const visibleLimit = ref(PAGE_SIZE)
const failedThumbs = ref(new Set<string>())

const visibleItems = computed(() => props.items.slice(0, visibleLimit.value))

watch(() => [props.selectedScope, props.items.length], () => {
  visibleLimit.value = PAGE_SIZE
})

function displaySrc(image: string): string {
  return failedThumbs.value.has(image) ? image : thumbOf(image)
}

function onThumbError(image: string) {
  if (failedThumbs.value.has(image)) return
  const next = new Set(failedThumbs.value)
  next.add(image)
  failedThumbs.value = next
}
</script>

<style scoped>
.vp-replace-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(205px, 1fr)); gap: 10px; }
.vp-replace-card { display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--surface-outline); border-radius: 10px; background: var(--surface-input); transition: border-color 0.15s ease; }
.vp-replace-card:hover { border-color: var(--surface-outline-strong); }
.vp-replace-card.is-exact { border-color: color-mix(in srgb, var(--accent) 60%, var(--surface-outline)); }
.vp-replace-thumb-wrap { position: relative; aspect-ratio: 16 / 9; background: color-mix(in srgb, var(--bg-0, #000) 45%, var(--surface-input)); overflow: hidden; }
.vp-replace-card-pick { display: block; width: 100%; height: 100%; padding: 0; border: 0; background: transparent; cursor: pointer; }
.vp-replace-card-pick:disabled { cursor: default; }
.vp-replace-card-pick img { width: 100%; height: 100%; object-fit: contain; display: block; }
.vp-replace-badges { position: absolute; top: 6px; left: 6px; display: flex; flex-wrap: wrap; gap: 4px; pointer-events: none; }
.vp-replace-badge { padding: 2px 7px; border-radius: 999px; font-size: 11px; font-weight: 600; background: rgb(15 23 42 / 78%); color: #f8fafc; backdrop-filter: blur(4px); }
.vp-replace-badge.is-exact { background: var(--accent); color: var(--accent-ink, #0b1220); }
.vp-replace-badge.is-active { background: rgb(16 185 129 / 88%); color: #fff; }
.vp-replace-zoom { position: absolute; top: 6px; right: 6px; display: grid; place-items: center; width: 24px; height: 24px; padding: 0; border: 1px solid rgb(255 255 255 / 18%); border-radius: 6px; background: rgb(15 23 42 / 72%); color: #f8fafc; cursor: pointer; opacity: 0.86; transition: opacity 0.14s ease, background 0.14s ease; }
.vp-replace-zoom:hover { opacity: 1; background: rgb(15 23 42 / 92%); }
.vp-replace-card-body { display: flex; flex-direction: column; gap: 5px; padding: 9px 10px 10px; flex: 1; }
.vp-replace-card-title-row { display: flex; align-items: center; justify-content: space-between; gap: 6px; min-width: 0; }
.vp-replace-card-name { font-size: 12.5px; color: var(--mention-color, var(--text-0)); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.vp-replace-kind-pill { flex-shrink: 0; padding: 1px 6px; border-radius: 5px; background: var(--mention-background, color-mix(in srgb, var(--surface-outline) 65%, transparent)); color: var(--mention-color, var(--text-2)); font-size: 11px; }
.vp-replace-card-meta { display: flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--text-3); min-width: 0; }
.vp-replace-version { padding: 0 5px; border-radius: 4px; background: color-mix(in srgb, var(--accent) 12%, transparent); color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 90px; }
.vp-replace-project { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.vp-replace-use-btn { width: 100%; justify-content: center; margin-top: auto; }
.vp-replace-more { align-self: center; }
.vp-replace-state { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; padding: 32px 16px; border: 1px dashed var(--surface-outline); border-radius: 10px; color: var(--text-3); font-size: 12.5px; text-align: center; }
.vp-replace-state.is-error { color: var(--danger, #f87171); }
</style>
