<template>
  <div class="dsr-card">
    <div v-if="chapterTitle" class="dsr-bar">
      <strong>{{ chapterTitle }}</strong>
      <button
        v-if="modified"
        type="button"
        class="btn btn-sm"
        @click="emit('open-diff')"
      >
        看这里改了啥
      </button>
    </div>

    <pre v-if="!isMarkdown" class="dsr-raw">{{ content }}</pre>

    <div v-else class="dsr-markdown">
      <pre v-if="parsed.frontmatter" class="dsr-frontmatter">{{ parsed.frontmatter }}</pre>
      <template v-for="(sec, idx) in parsed.sections" :key="idx">
        <h3 v-if="sec.type === 'heading' && sec.level === 1" class="dsr-h1">{{ sec.text }}</h3>
        <h4 v-else-if="sec.type === 'heading' && sec.level === 2" class="dsr-h2">{{ sec.text }}</h4>
        <h5 v-else-if="sec.type === 'heading'" class="dsr-h3">{{ sec.text }}</h5>
        <blockquote v-else-if="sec.type === 'callout'" class="dsr-callout">{{ sec.text }}</blockquote>
        <pre v-else-if="sec.type === 'code'" class="dsr-code">{{ sec.code }}</pre>
        <ul v-else-if="sec.type === 'list'" class="dsr-ul">
          <li v-for="(li, lIdx) in sec.items" :key="lIdx">{{ li }}</li>
        </ul>
        <p v-else-if="sec.type === 'paragraph'" class="dsr-p">{{ sec.text }}</p>
      </template>
    </div>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { parseReadableMarkdownDoc } from '~/utils/markdownPreview'

const props = defineProps<{
  filePath: string
  chapterTitle?: string
  content: string
  modified: boolean
}>()

const emit = defineEmits<{
  'open-diff': []
}>()

const isMarkdown = computed(() => props.filePath.toLowerCase().endsWith('.md'))
const parsed = computed(() => parseReadableMarkdownDoc(props.content || ''))
</script>

<style scoped>
.dsr-card { border: 1px solid var(--border); border-radius: 12px; background: var(--surface-input, var(--bg-0)); }
.dsr-bar {
  padding: 10px 16px; border-bottom: 1px solid var(--border); border-radius: 12px 12px 0 0; background: var(--surface-soft, var(--bg-1));
  display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 13px; color: var(--text-0);
}
.dsr-raw {
  margin: 0; padding: 18px 20px; overflow-x: auto;
  font-family: var(--font-body); font-size: 13px; line-height: 1.7; white-space: pre-wrap; word-break: break-word; color: var(--text-1);
}
.dsr-markdown {
  padding: 18px 22px;
  display: flex; flex-direction: column; gap: 11px; color: var(--text-1); font-size: 13.5px; line-height: 1.75;
}
.dsr-frontmatter {
  margin: 0; padding: 12px 14px; border-radius: 9px;
  background: var(--surface-soft, var(--bg-1)); border: 1px solid var(--border);
  font-family: var(--font-body); font-size: 13px; line-height: 1.65;
  white-space: pre-wrap; word-break: break-word; color: var(--text-1);
}
.dsr-h1 { margin: 4px 0 0; font-size: 16px; color: var(--text-0); padding-bottom: 6px; border-bottom: 1px solid var(--border); }
.dsr-h2 { margin: 8px 0 0; font-size: 14.5px; color: var(--text-0); }
.dsr-h3 { margin: 4px 0 0; font-size: 13.5px; color: var(--text-0); }
.dsr-callout { margin: 0; padding: 10px 14px; border-left: 3px solid var(--accent); border-radius: 0 8px 8px 0; background: var(--accent-bg); color: var(--text-0); font-size: 12.5px; white-space: pre-line; }
.dsr-code { margin: 0; padding: 12px 14px; border-radius: 9px; background: var(--surface-soft, var(--bg-1)); border: 1px solid var(--border); font-family: var(--font-mono, monospace); font-size: 12px; line-height: 1.55; overflow-x: auto; white-space: pre-wrap; }
.dsr-ul { margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 4px; }
.dsr-p { margin: 0; white-space: pre-line; }
</style>
