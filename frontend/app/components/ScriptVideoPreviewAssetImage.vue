<template>
  <span v-if="audioOnly" class="preview-kind-icon preview-audio-only" aria-hidden="true">
    <Headphones :size="15" :stroke-width="1.8" />
  </span>
  <img
    v-else-if="imageSrc"
    :key="imageSrc"
    class="preview-uploaded"
    :src="imageSrc"
    :alt="asset.name"
    loading="lazy"
    decoding="async"
    @error="onImageError"
  />
  <span v-else-if="kindIconFallback" class="preview-kind-icon" aria-hidden="true">
    <component :is="kindIcons[asset.kind]" :size="14" :stroke-width="1.7" />
  </span>
  <span v-else-if="asset.image" class="preview-initial preview-unavailable" role="img" :aria-label="`${asset.name} 图片暂不可用`">图片暂不可用</span>
  <span v-else-if="asset.kind === 'audio'" class="preview-initial"><Headphones :size="22" aria-hidden="true" /></span>
  <span v-else class="preview-initial">{{ asset.name.slice(0, 1) }}</span>
</template>
<script setup lang="ts">
import { Box, Headphones, MapPin, PawPrint, UserRound } from 'lucide-vue-next'
import { thumbOf } from '~/composables/useMedia'
import type { PreviewAsset } from '~/utils/scriptVideoPreview'

const props = defineProps<{ asset: PreviewAsset; kindIconFallback?: boolean; audioOnly?: boolean }>()
const kindIcons = { character: UserRound, scene: MapPin, prop: Box, creature: PawPrint, audio: Headphones }
const failedSrc = ref<string>()

watch(() => props.asset.image, () => { failedSrc.value = undefined }, { flush: 'sync' })

const imageSrc = computed(() => {
  const original = props.asset.image
  if (!original || failedSrc.value === original) return ''
  const thumbnail = thumbOf(original)
  return failedSrc.value === thumbnail ? original : thumbnail
})

function onImageError(event: Event) {
  const source = (event.currentTarget as HTMLImageElement | null)?.getAttribute('src')
  if (source && source === imageSrc.value) failedSrc.value = source
}
</script>
<style scoped>
.preview-uploaded,
.preview-initial,
.preview-kind-icon {
  display: block;
  width: 100%;
  height: 100%;
}
.preview-uploaded {
  object-fit: cover;
}
.preview-initial {
  display: grid;
  place-items: center;
  background: var(--accent-bg);
  color: var(--accent-text);
  font-size: 22px;
}
.preview-kind-icon {
  display: grid;
  place-items: center;
  background: var(--surface-soft, var(--bg-hover));
  color: var(--text-2);
}
.preview-audio-only {
  background: var(--accent-bg);
  color: var(--accent-text);
}
.preview-unavailable {
  padding: 4px;
  font-size: 11px;
  line-height: 1.2;
  text-align: center;
}
</style>
