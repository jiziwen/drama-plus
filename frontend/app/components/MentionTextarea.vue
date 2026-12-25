<template>
  <div class="mention-textarea" :class="{ 'mention-hover-preview': previewOnHover, 'mention-textarea--readonly': readonly }">
    <!-- 高亮镜像层：渲染与 textarea 完全相同的文本，@引用 着彩色；textarea 文字透明、仅显示光标 -->
    <div ref="backdropEl" :class="[inputClass, 'mention-backdrop']" aria-hidden="true">
      <div class="mention-backdrop-content" v-html="highlightedHtml"></div>
    </div>
    <textarea
      ref="taEl"
      :class="[inputClass, 'mention-input']"
      :rows="rows"
      :placeholder="placeholder"
      :readonly="readonly"
      :value="text"
      :aria-description="hasResolutionRanges ? '在待确认素材标记内按 Alt + Enter 打开选择。' : hasAudioPreviews ? '在参考音频标记内按 Alt + Enter 打开试听。' : undefined"
      :aria-keyshortcuts="searchable && mention.open ? 'Alt+ArrowDown' : undefined"
      @beforeinput="onBeforeInput"
      @input="onInput"
      @compositionstart="onCompositionStart"
      @compositionend="onCompositionEnd"
      @keydown="onKeydown"
      @focus="emit('focus')"
      @blur="onBlur"
      @click="onTextareaClick"
      @scroll="onScroll"
      @mousemove="onPreviewMove"
      @mouseleave="leavePreview"
      @pointerup="onTouchPreview"
    />
    <Teleport :to="popupTarget || 'body'">
      <div
        v-if="preview.reference"
        ref="previewEl"
        role="group"
        :aria-label="resolutionTitle"
        class="mention-dropdown mention-resolution"
        :style="previewStyle"
        @mouseenter="enterPreview"
        @mouseleave="leavePreview"
        @focusout="onResolutionFocusOut"
      >
        <div class="mention-group-label">{{ resolutionTitle }}</div>
        <div class="mention-search">
          <input v-model="resolutionQuery" type="search" placeholder="搜索项目素材" aria-label="搜索项目素材" autocomplete="off" />
        </div>
        <button
          v-for="opt in resolutionOptions"
          :key="opt.id || opt.value"
          type="button"
          class="mention-option"
          :data-reference-asset-kind="mentionTokenGroup(opt.kind)"
          @mousedown.prevent
          @click="chooseReference(opt)"
        >
          <span class="mention-avatar">
            <img v-if="opt.image" :src="thumbOf(opt.image)" alt="" loading="lazy" decoding="async" />
            <component v-else :is="groupIcon(opt.kind)" :size="12" :stroke-width="2" />
          </span>
          <span class="mention-name" :title="opt.label">{{ opt.label }}</span>
          <span class="mention-type">{{ optionType(opt) }}</span>
        </button>
        <div v-if="!resolutionOptions.length" class="mention-empty">没有找到素材</div>
      </div>
      <div
        v-else-if="preview.option"
        ref="previewEl"
        :role="preview.option.audioUrl ? 'group' : 'tooltip'"
        class="mention-preview"
        :class="{ 'mention-preview-audio': preview.option.audioUrl }"
        :style="previewStyle"
        @mouseenter="enterPreview"
        @mouseleave="leavePreview"
      >
        <div v-if="!preview.option.audioUrl" class="mention-preview-image">
          <video v-if="preview.option.videoUrl" :src="preview.option.videoUrl" muted loop playsinline autoplay preload="metadata" class="mention-preview-video" />
          <img v-else-if="preview.option.image && !previewImageFailed" :src="thumbOf(preview.option.image)" :alt="preview.option.label || preview.option.value" loading="lazy" decoding="async" @error="previewImageFailed = true" />
          <component v-else :is="groupIcon(preview.option.kind)" :size="28" :stroke-width="1.5" />
        </div>
        <strong>@{{ preview.option.label || preview.option.value }}</strong>
        <span>{{ preview.option.group }}</span>
        <audio
          v-if="preview.option.audioUrl"
          ref="audioEl"
          :key="preview.option.audioUrl"
          :src="preview.option.audioUrl"
          :aria-label="`试听 ${preview.option.group || preview.option.label}`"
          controls
          preload="none"
          @play="activateScriptVideoAudio"
          @pause="deactivateScriptVideoAudio"
          @ended="deactivateScriptVideoAudio"
        />
      </div>
      <div v-if="mention.open" ref="dropdownEl" class="mention-dropdown" :style="mentionStyle" @focusout="onDropdownFocusOut">
        <div v-if="searchable" ref="searchRowEl" class="mention-search">
          <input
            ref="searchEl"
            v-model="searchQuery"
            type="search"
            :placeholder="t('components.mention.searchAssets')"
            :aria-label="t('components.mention.searchAssets')"
            autocomplete="off"
            @keydown="onMentionKeydown"
          />
        </div>
        <template v-if="groupedFiltered.length">
          <template v-for="(group, gi) in groupedFiltered" :key="group.group">
            <div class="mention-group-label">{{ group.group }}</div>
            <button
              v-for="(opt, oi) in group.options"
              :key="group.group + '-' + opt.value"
              type="button"
              tabindex="-1"
              :class="['mention-option', { highlighted: flatIndex(gi, oi) === highlightIdx }]"
              :data-reference-asset-kind="mentionTokenGroup(opt.kind)"
              @mousedown.prevent
              @click="pick(opt)"
              @mousemove="highlightIdx = flatIndex(gi, oi)"
            >
              <span class="mention-avatar">
                <img v-if="opt.image" :key="opt.image" :src="thumbOf(opt.image)" alt="" loading="lazy" decoding="async" @error="$event.target.style.display = 'none'" />
                <component v-else :is="groupIcon(opt.kind)" :size="12" :stroke-width="2" />
              </span>
              <span class="mention-name">@{{ opt.label }}</span>
              <span class="mention-type">{{ optionType(opt) }}</span>
            </button>
          </template>
        </template>
        <div v-else class="mention-empty">{{ t('components.mention.noMatch') }}</div>
      </div>
    </Teleport>
  </div>
</template>

<script setup>
import { ref, computed, watch, nextTick, onMounted, onBeforeUnmount } from 'vue'
import { User, MapPin, Package, Headphones, Film, Image as ImageIcon } from 'lucide-vue-next'
import { useI18n } from 'vue-i18n'
import { thumbOf } from '~/composables/useMedia'
import { activateScriptVideoAudio, deactivateScriptVideoAudio, useScriptVideoAudioPreview } from '~/composables/useScriptVideoAudioPreview'
import { extractMentionTokenAtOffset } from '~/utils/scriptVideoSuspiciousMentions'

const { t } = useI18n()

// 无图资产在下拉中显示分组图标兜底（场景=定位、道具=包裹、参考图=图片、角色=人物）——按 kind code 判断，不依赖显示文案
const groupIcon = (kind) => (kind === 'scene' ? MapPin : kind === 'prop' ? Package : kind === 'reference' ? ImageIcon : kind === 'audio' ? Headphones : kind === 'video' ? Film : User)
const mentionTokenGroup = kind => kind === 'scene' || kind === 'prop' || kind === 'creature' || kind === 'reference' || kind === 'audio' || kind === 'video' ? kind : 'role'

const props = defineProps({
  modelValue: { type: String, default: '' },
  // value 为插入的 @引用名；image 和 audioUrl 用于悬停预览。
  options: { type: Array, default: () => [] },
  rows: { type: [Number, String], default: 4 },
  placeholder: { type: String, default: '' },
  inputClass: { type: String, default: '' },
  searchable: { type: Boolean, default: false },
  previewOnHover: { type: Boolean, default: false },
  popupTarget: { type: Object, default: null },
  manageHistory: { type: Boolean, default: false },
  // Script-to-video also highlights literal names within spoken lines, without
  // inserting reference syntax into the actor's words or moving the caret.
  resolvePreviewRanges: { type: Function, default: null },
  searchHighlights: { type: Array, default: () => [] },
  pickMentionOnClick: { type: Boolean, default: false },
  readonly: { type: Boolean, default: false },
})
const emit = defineEmits(['update:modelValue', 'commit', 'focus', 'compositionstart', 'compositionend', 'history', 'mention-click'])

const taEl = ref(null)
const backdropEl = ref(null)
const text = ref(props.modelValue)
let lastEmittedText = props.modelValue
let hasComposingInput = false
let commitAfterComposition = false
let beforeEdit
const mention = ref({ open: false, start: 0, end: 0, query: '', top: 0, left: 0 })
const highlightIdx = ref(0)
const dropdownEl = ref(null)
const searchEl = ref(null)
const searchRowEl = ref(null)
const searchInput = ref(null)
const searchQuery = computed({
  get: () => searchInput.value ?? mention.value.query,
  set(query) {
    searchInput.value = query
    resetMentionSelection()
  },
})
const previewEl = ref(null)
const preview = ref({ option: null, reference: null, left: 0, top: 0 })
const previewImageFailed = ref(false)
const hasAudioPreviews = computed(() => props.previewOnHover && props.options.some(option => option.audioUrl))
const highlightRanges = computed(() => props.resolvePreviewRanges?.(text.value))
const hasResolutionRanges = computed(() => highlightRanges.value?.some(hit => hit.resolve))
const resolutionQuery = ref('')
const resolutionTitle = computed(() => `为「${preview.value.reference?.name.replace(/^[@＠]/u, '')}」选择素材`)
const resolutionOptions = computed(() => {
  const reference = preview.value.reference
  if (!reference) return []
  const available = props.options.filter(option => !option.previewOnly && (!reference.kind || reference.kind === option.kind))
  const query = resolutionQuery.value.trim().toLowerCase()
  if (query) return available.filter(option => matchesOption(option, query)).slice(0, 30)
  if (reference.candidateIds.length) {
    const ids = new Set(reference.candidateIds)
    return available.filter(option => ids.has(option.id))
  }
  const name = reference.name.replace(/^[@＠]/u, '').toLowerCase()
  const suggested = available.filter(option => matchesOption(option, name))
  return (suggested.length ? suggested : available).slice(0, 12)
})
const { player: audioEl, scheduleAudioPreview, cancelAudioStart, stopAudioPreview } = useScriptVideoAudioPreview()
let previewDismissal
let pointerInPreview = false
const PREVIEW_WIDTH = 216
const PREVIEW_HEIGHT = 240
const AUDIO_PREVIEW_WIDTH = 280
const AUDIO_PREVIEW_HEIGHT = 96
const PREVIEW_GAP = 10
const PREVIEW_MARGIN = 8
const previewStyle = computed(() => ({
  left: `${preview.value.left}px`,
  top: `${preview.value.top}px`,
}))

function cancelPreviewDismissal() {
  clearTimeout(previewDismissal)
  previewDismissal = undefined
}

function enterPreview() {
  pointerInPreview = true
  cancelPreviewDismissal()
}

function leavePreview() {
  pointerInPreview = false
  if (preview.value.reference && previewEl.value?.contains(document.activeElement)) return
  if (!preview.value.reference && !preview.value.option?.audioUrl) return closePreview()
  cancelAudioStart()
  if (previewDismissal === undefined) previewDismissal = setTimeout(closePreview, preview.value.reference ? 280 : 180)
}

function closePreview() {
  cancelPreviewDismissal()
  stopAudioPreview()
  pointerInPreview = false
  if (preview.value.option || preview.value.reference) preview.value = { option: null, reference: null, left: 0, top: 0 }
}

// The textarea stays above the noninteractive mirror, so editing and selection
// keep their native behavior. Hit-test the exact rendered token rectangles.
function onPreviewMove(event, autoplay = true) {
  if (!props.previewOnHover || mention.value.open || event.buttons) {
    closePreview()
    return
  }
  const ta = taEl.value
  const backdrop = backdropEl.value
  if (!ta || !backdrop) return
  const { clientX: x, clientY: y } = event
  const clip = ta.getBoundingClientRect()
  if (x < clip.left || x >= clip.right || y < clip.top || y >= clip.bottom) {
    leavePreview()
    return
  }
  for (const token of backdrop.querySelectorAll('[data-mention-index], [data-reference-index]')) {
    for (const rect of token.getClientRects()) {
      if (x < rect.left || x >= rect.right || y < rect.top || y >= rect.bottom) continue
      const reference = highlightRanges.value?.[Number(token.dataset.referenceIndex)]
      if (reference?.resolve) {
        showReferenceOptions(reference, rect, clip)
        return
      }
      const option = props.options[Number(token.dataset.mentionIndex)]
      if (!option || !autoplay && !option.audioUrl) continue
      showPreviewOption(option, rect, clip, autoplay)
      return
    }
  }
  leavePreview()
}

function previewPosition(rect, clip, naturalWidth, naturalHeight) {
  const height = Math.min(naturalHeight, window.innerHeight - PREVIEW_MARGIN * 2)
  const width = Math.min(naturalWidth, window.innerWidth - PREVIEW_MARGIN * 2)
  const below = Math.min(rect.bottom, clip.bottom) + PREVIEW_GAP
  const top = below + height <= window.innerHeight - PREVIEW_MARGIN ? below : rect.top - PREVIEW_GAP - height
  return {
    left: Math.max(PREVIEW_MARGIN, Math.min(rect.left, window.innerWidth - width - PREVIEW_MARGIN)),
    top: Math.max(PREVIEW_MARGIN, Math.min(top, window.innerHeight - height - PREVIEW_MARGIN)),
  }
}

function showPreviewOption(option, rect, clip, autoplay) {
  cancelPreviewDismissal()
  if (preview.value.option !== option) {
    previewImageFailed.value = false
    if (autoplay && option.audioUrl) scheduleAudioPreview()
    else stopAudioPreview()
  }
  preview.value = {
    option, reference: null,
    ...previewPosition(rect, clip, option.audioUrl ? AUDIO_PREVIEW_WIDTH : PREVIEW_WIDTH, option.audioUrl ? AUDIO_PREVIEW_HEIGHT : PREVIEW_HEIGHT),
  }
}

function showReferenceOptions(reference, rect, clip) {
  cancelPreviewDismissal()
  if (!sameReference(preview.value.reference, reference)) {
    resolutionQuery.value = ''
    stopAudioPreview()
  }
  preview.value = { option: null, reference, ...previewPosition(rect, clip, 280, 220) }
}

function sameReference(a, b) {
  return a?.start === b.start && a.end === b.end && a.name === b.name
}

function chooseReference(option) {
  const ta = taEl.value
  const reference = preview.value.reference
  if (!ta || !reference || !highlightRanges.value?.some(hit => hit.resolve && sameReference(hit, reference)) || ta.value !== text.value) return closePreview()
  const replacement = `@${option.value}`
  setText(ta.value.slice(0, reference.start) + replacement + ta.value.slice(reference.end), reference.start + replacement.length)
}

function onResolutionFocusOut(event) {
  if (event.relatedTarget === taEl.value || previewEl.value?.contains(event.relatedTarget)) return
  closePreview()
  finishBlur(event)
}

function previewReferenceAtCaret() {
  const ta = taEl.value
  if (!ta || mention.value.open || ta.selectionStart !== ta.selectionEnd) return false
  const index = highlightRanges.value?.findIndex(hit => hit.resolve && hit.start <= ta.selectionStart && ta.selectionStart <= hit.end) ?? -1
  if (index < 0) return false
  const token = backdropEl.value?.querySelector(`[data-reference-index="${index}"]`)
  if (!token) return false
  const clip = ta.getBoundingClientRect()
  const rect = Array.from(token.getClientRects()).find(rect => rect.bottom > clip.top && rect.top < clip.bottom) ?? clip
  showReferenceOptions(highlightRanges.value[index], rect, clip)
  void nextTick(() => previewEl.value?.querySelector('button, input')?.focus({ preventScroll: true }))
  return true
}

function onTouchPreview(event) {
  if (event.pointerType === 'touch') onPreviewMove(event, false)
}

function previewAudioAtCaret() {
  const ta = taEl.value
  const content = backdropEl.value?.querySelector('.mention-backdrop-content')
  if (!hasAudioPreviews.value || !ta || !content || mention.value.open || ta.selectionStart !== ta.selectionEnd) return false
  // Both the native field and the mirror normalize the saved prompt's line breaks.
  const range = document.createRange()
  range.setStart(content, 0)
  const clip = ta.getBoundingClientRect()
  for (const token of content.querySelectorAll('[data-mention-index]')) {
    const option = props.options[Number(token.dataset.mentionIndex)]
    if (!option?.audioUrl) continue
    range.setEndBefore(token)
    const start = range.toString().length
    if (ta.selectionStart < start || ta.selectionStart > start + token.textContent.length) continue
    const rect = Array.from(token.getClientRects()).find(rect => rect.bottom > clip.top && rect.top < clip.bottom)
      ?? { left: clip.left, top: clip.top, bottom: clip.top }
    cancelAudioStart()
    showPreviewOption(option, rect, clip, false)
    void nextTick(() => audioEl.value?.focus({ preventScroll: true }))
    return true
  }
  return false
}

function highlightOption(index) {
  highlightIdx.value = index
  nextTick(() => {
    const dropdown = dropdownEl.value
    const option = dropdown?.querySelector('.mention-option.highlighted')
    if (!option) return
    const boundsTop = dropdown.getBoundingClientRect().top + dropdown.clientTop
    const top = searchRowEl.value?.getBoundingClientRect().bottom ?? boundsTop
    const bottom = boundsTop + dropdown.clientHeight
    const rect = option.getBoundingClientRect()
    if (rect.top < top) dropdown.scrollTop -= top - rect.top
    else if (rect.bottom > bottom) dropdown.scrollTop += rect.bottom - bottom
  })
}

const DROPDOWN_WIDTH = 240
const DROPDOWN_MAX_HEIGHT = 220

// 外层滚动会移动锚点。浏览器也会滚动外层以让输入光标留在视口内。
function closeOnOuterScroll(e) {
  if (e?.target === dropdownEl.value || e?.target === backdropEl.value || e?.target === previewEl.value) return
  if (mention.value.open && e?.target !== taEl.value) {
    if (e?.type === 'scroll' || e?.type === 'resize') {
      const focused = document.activeElement
      if (focused === taEl.value || dropdownEl.value?.contains(focused)) updateMentionState(false)
      else closeMention()
    } else closeMention()
  }
  closePreview()
}
function closePreviewOnEscape(event) {
  if (event.key !== 'Escape') return
  const restoreFocus = previewEl.value?.contains(document.activeElement)
  if (preview.value.reference) event.preventDefault()
  closePreview()
  if (restoreFocus) taEl.value?.focus()
}
onMounted(() => {
  window.addEventListener('scroll', closeOnOuterScroll, true)
  window.addEventListener('resize', closeOnOuterScroll)
  window.addEventListener('resize', syncBackdropMetrics)
  window.addEventListener('keydown', closePreviewOnEscape)
  window.addEventListener('blur', closePreview)
  syncBackdropMetrics()
  if (typeof ResizeObserver === 'function' && taEl.value) {
    backdropResizeObserver = new ResizeObserver(syncBackdropMetrics)
    backdropResizeObserver.observe(taEl.value)
  }
})
onBeforeUnmount(() => {
  cancelPreviewDismissal()
  stopAudioPreview()
  backdropResizeObserver?.disconnect()
  backdropResizeObserver = undefined
  window.removeEventListener('scroll', closeOnOuterScroll, true)
  window.removeEventListener('resize', closeOnOuterScroll)
  window.removeEventListener('resize', syncBackdropMetrics)
  window.removeEventListener('keydown', closePreviewOnEscape)
  window.removeEventListener('blur', closePreview)
})

watch(() => props.modelValue, (v) => {
  lastEmittedText = v
  if (hasComposingInput) return
  if (v !== text.value) {
    text.value = v
    closeMention()
    const listening = preview.value.option?.audioUrl && (pointerInPreview || previewEl.value?.contains(document.activeElement))
    if (!listening) closePreview()
    nextTick(syncBackdropMetrics)
  }
})
watch(text, () => {
  nextTick(syncBackdropMetrics)
})
watch(() => [props.options, props.previewOnHover], () => {
  const shown = preview.value.option
  if (!shown) return
  const option = props.options.find(candidate => shown.id == null ? candidate.value === shown.value : candidate.id === shown.id)
  if (!props.previewOnHover || !option || option.audioUrl !== shown.audioUrl || option.image !== shown.image) closePreview()
  else preview.value.option = option
})

// 可引用名（按长度降序，保证最长匹配优先）及其分组样式（kind code 判断）与所属选项下标
const mentionEntries = computed(() => {
  const seen = new Map()
  const addForm = (form, group, index) => {
    if (form && !seen.has(form)) seen.set(form, { group, index })
  }
  const addVariants = (raw, group, index, collector) => {
    collector(raw, group, index)
    collector(raw.replace(/\(/gu, '（').replace(/\)/gu, '）'), group, index)
    collector(raw.replace(/（/gu, '(').replace(/）/gu, ')'), group, index)
    if (!/[-_－＿]\d+$/u.test(raw)) {
      collector(raw.replace(/[-－·・]/gu, '_'), group, index)
      collector(raw.replace(/[_＿·・]/gu, '-'), group, index)
    }
  }
  for (let i = 0; i < props.options.length; i++) {
    const o = props.options[i]
    if (!o.value || o.previewOnly) continue
    addVariants(o.value, mentionTokenGroup(o.kind), i, addForm)
  }
  const aliasSeen = new Map()
  const ambiguous = new Set()
  const addAliasForm = (form, group, index) => {
    if (!form || seen.has(form)) return
    const prev = aliasSeen.get(form)
    if (prev && prev.index !== index) ambiguous.add(form)
    else aliasSeen.set(form, { group, index })
  }
  for (let i = 0; i < props.options.length; i++) {
    const o = props.options[i]
    if (!o.value || o.previewOnly || !Array.isArray(o.aliases) || !o.aliases.length) continue
    const group = mentionTokenGroup(o.kind)
    for (const rawAlias of o.aliases) {
      const alias = typeof rawAlias === 'string' ? rawAlias.trim() : ''
      if (!alias) continue
      addVariants(alias, group, i, addAliasForm)
    }
  }
  for (const [form, entry] of aliasSeen) {
    if (!ambiguous.has(form) && !seen.has(form)) seen.set(form, entry)
  }
  return [...seen.entries()].sort((a, b) => b[0].length - a[0].length)
})
const mentionNames = computed(() => mentionEntries.value.map(([name, entry]) => [name, entry.group]))

function escapeHtml(s) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}
function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

const highlightRegex = computed(() => {
  if (!mentionNames.value.length) return null
  const alt = mentionNames.value.map(([name]) => escapeRegExp(name)).join('|')
  return new RegExp(`@(${alt})`, 'g')
})

function renderTextWithSearch(source, sliceStart, sliceEnd, searchHits) {
  if (sliceEnd <= sliceStart) return ''
  if (!searchHits?.length) return escapeHtml(source.slice(sliceStart, sliceEnd))
  let out = ''
  let cursor = sliceStart
  for (const hit of searchHits) {
    if (hit.end <= cursor) continue
    if (hit.start >= sliceEnd) break
    const segStart = Math.max(cursor, hit.start)
    const segEnd = Math.min(sliceEnd, hit.end)
    if (segStart > cursor) out += escapeHtml(source.slice(cursor, segStart))
    out += `<mark class="mention-search-hit${hit.active ? ' is-active' : ''}">${escapeHtml(source.slice(segStart, segEnd))}</mark>`
    cursor = segEnd
  }
  if (cursor < sliceEnd) out += escapeHtml(source.slice(cursor, sliceEnd))
  return out
}

// 镜像层高亮 HTML：@引用 包上分组色彩 span，其余文本原样；叠加查找高亮 mark
const highlightedHtml = computed(() => {
  let html = ''
  let last = 0
  const indexOf = new Map(props.options.map((option, index) => [option.value, index]))
  const spans = highlightRanges.value
  const re = highlightRegex.value
  const searchHits = props.searchHighlights?.length
    ? props.searchHighlights
        .filter(hit => hit && hit.end > hit.start && hit.start < text.value.length)
        .sort((a, b) => a.start - b.start)
    : null
  if (spans) {
    const indexById = new Map()
    props.options.forEach((option, index) => {
      if (option.id != null) indexById.set(option.id, index)
    })
    for (const [rangeIndex, hit] of spans.entries()) {
      if (hit.start < last || hit.end <= hit.start || hit.end > text.value.length) continue
      if (hit.resolve) {
        html += renderTextWithSearch(text.value, last, hit.start, searchHits)
        html += `<span class="mention-token mention-token-unresolved" data-reference-index="${rangeIndex}">${renderTextWithSearch(text.value, hit.start, hit.end, searchHits)}</span>`
        last = hit.end
        continue
      }
      const index = indexById.size && hit.id != null ? indexById.get(hit.id) : indexOf.get(hit.name)
      if (index == null) continue
      const group = mentionTokenGroup(props.options[index].kind)
      html += renderTextWithSearch(text.value, last, hit.start, searchHits)
      html += `<span class="mention-token" data-reference-asset-kind="${group}" data-mention-index="${index}">${renderTextWithSearch(text.value, hit.start, hit.end, searchHits)}</span>`
      last = hit.end
    }
  } else if (re) {
    const entryOf = Object.fromEntries(mentionEntries.value)
    for (const match of text.value.matchAll(re)) {
      // An unimported costume suffix must not preview a different base asset.
      if (/[A-Za-z0-9_-]/u.test(text.value[match.index + match[0].length] || '')) continue
      const matchEnd = match.index + match[0].length
      const matched = entryOf[match[1]]
      html += renderTextWithSearch(text.value, last, match.index, searchHits)
      html += `<span class="mention-token" data-reference-asset-kind="${matched?.group ?? 'role'}" data-mention-index="${matched?.index ?? indexOf.get(match[1])}">${renderTextWithSearch(text.value, match.index, matchEnd, searchHits)}</span>`
      last = matchEnd
    }
  }
  html += renderTextWithSearch(text.value, last, text.value.length, searchHits)
  if (html.endsWith('\n')) html += '\u200b'
  return html
})

// 光标前最近一个 @token（@ 后不含空白），命中则处于引用输入态
function activeMention() {
  const ta = taEl.value
  if (!ta) return null
  const pos = ta.selectionStart
  const before = ta.value.slice(0, pos)
  const m = before.match(/@([^\s@]{0,80})$/)
  if (!m) return null
  return { start: pos - m[0].length, end: pos, query: m[1] }
}

// 光标紧邻一个完整 @引用（用于整体删除）
function mentionBeforeCaret() {
  const ta = taEl.value
  const pos = ta.selectionStart
  const parsed = props.resolvePreviewRanges?.(ta.value)
  if (parsed) return parsed.find(hit => hit.end === pos && ta.value[hit.start] === '@')
  const before = ta.value.slice(0, pos)
  for (const [name] of mentionNames.value) {
    if (before.endsWith(`@${name}`)) return { start: pos - name.length - 1, end: pos }
  }
  return null
}
function mentionAfterCaret() {
  const ta = taEl.value
  const pos = ta.selectionStart
  const parsed = props.resolvePreviewRanges?.(ta.value)
  if (parsed) return parsed.find(hit => hit.start === pos && ta.value[pos] === '@')
  const after = ta.value.slice(pos)
  for (const [name] of mentionNames.value) {
    if (after.startsWith(`@${name}`)) return { start: pos, end: pos + name.length + 1 }
  }
  return null
}

const normMentionQuery = s => String(s || '').normalize('NFKC').toLowerCase().replace(/[（【\[]/gu, '(').replace(/[）】\]]/gu, ')').replace(/[-－＿·・]/gu, '_')
const optionType = opt => opt.audioNumber ? `音频${opt.audioNumber}` : opt.group
const matchesOption = (option, query) => {
  const nq = normMentionQuery(query)
  return [option.value, option.label, optionType(option), ...(Array.isArray(option.aliases) ? option.aliases : [])]
    .some(value => normMentionQuery(value).includes(nq))
}
const filteredOptions = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  return props.options.filter(option => !option.previewOnly && (!q || matchesOption(option, q)))
})

const groupedFiltered = computed(() => {
  const groups = []
  for (const opt of filteredOptions.value) {
    const name = opt.menuGroup || opt.group || t('components.mention.fallbackGroup')
    const g = groups.find(item => item.group === name)
    if (g) g.options.push(opt)
    else groups.push({ group: name, options: [opt] })
  }
  return groups
})

const flatList = computed(() => groupedFiltered.value.flatMap(g => g.options))

function flatIndex(gi, oi) {
  let idx = 0
  for (let g = 0; g < gi; g++) idx += groupedFiltered.value[g].options.length
  return idx + oi
}

// 下拉为 fixed 定位（Teleport 到 body），坐标基于视口；下方空间不足时翻到光标上方
const mentionStyle = computed(() => ({
  left: `${mention.value.left}px`,
  maxHeight: `${mention.value.maxHeight}px`,
  ...(mention.value.above ? { bottom: `${window.innerHeight - mention.value.top}px` } : { top: `${mention.value.top}px` }),
}))

// 镜像 div 测量 textarea 光标坐标
function getCaretCoordinates(textarea, position) {
  const div = document.createElement('div')
  const style = getComputedStyle(textarea)
  const propsToCopy = [
    'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth',
    'fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'textIndent', 'fontVariantLigatures', 'tabSize',
  ]
  div.style.position = 'absolute'
  div.style.visibility = 'hidden'
  div.style.boxSizing = 'content-box'
  div.style.borderStyle = 'solid'
  div.style.whiteSpace = 'pre-wrap'
  div.style.wordWrap = 'break-word'
  div.style.top = '0'
  div.style.left = '-9999px'
  for (const p of propsToCopy) div.style[p] = style[p]
  div.style.width = `${Math.max(0, textarea.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight))}px`
  div.textContent = textarea.value.substring(0, position)
  const span = document.createElement('span')
  span.textContent = textarea.value.substring(position) || '.'
  div.appendChild(span)
  document.body.appendChild(div)
  const rect = { top: span.offsetTop, left: span.offsetLeft }
  document.body.removeChild(div)
  const lineHeight = parseFloat(style.lineHeight) || parseFloat(style.fontSize) * 1.7 || 20
  return { ...rect, lineHeight }
}

function updateMentionState(resetSelection = true) {
  const active = activeMention()
  if (!active) { dismissMention(); return }
  const ta = taEl.value
  // @后文本已精确等于某个完整引用名时不再弹列表（如删除引用尾部空格后光标落在完整引用上）
  const numbered = /^音频\d+$/u.test(active.query) &&
    props.resolvePreviewRanges?.(ta.value)?.some(hit => hit.start === active.start && hit.end === active.end)
  if (numbered || mentionNames.value.some(([name]) => name === active.query)) {
    dismissMention()
    return
  }
  const caret = getCaretCoordinates(ta, ta.selectionStart)
  const rect = ta.getBoundingClientRect()
  const width = Math.min(DROPDOWN_WIDTH, window.innerWidth - 16)
  const caretTop = rect.top + caret.top - ta.scrollTop
  if (!resetSelection) {
    const top = Math.max(0, caretTop, rect.top)
    const bottom = Math.min(window.innerHeight, caretTop + caret.lineHeight, rect.bottom)
    const x = Math.min(rect.right - 2, Math.max(rect.left + 2, rect.left + caret.left - ta.scrollLeft))
    const target = document.elementFromPoint(x, (top + bottom) / 2)
    if (bottom <= top || (target !== ta && !dropdownEl.value?.contains(target))) {
      dismissMention()
      return
    }
  }
  const belowTop = caretTop + caret.lineHeight + 4
  const aboveBottom = caretTop - 4
  const belowSpace = window.innerHeight - 8 - belowTop
  const aboveSpace = aboveBottom - 8
  const above = belowSpace < DROPDOWN_MAX_HEIGHT && aboveSpace > belowSpace
  const left = rect.left + Math.min(caret.left - ta.scrollLeft, Math.max(0, rect.width - width))
  mention.value = {
    open: true,
    start: active.start,
    end: active.end,
    query: active.query,
    top: above ? aboveBottom : belowTop,
    left: Math.max(8, Math.min(left, window.innerWidth - width - 8)),
    maxHeight: Math.max(0, Math.min(DROPDOWN_MAX_HEIGHT, above ? aboveSpace : belowSpace)),
    above,
  }
  if (resetSelection) {
    searchInput.value = null
    resetMentionSelection()
  }
}

function resetMentionSelection() {
  highlightIdx.value = 0
  if (dropdownEl.value) dropdownEl.value.scrollTop = 0
}

function closeMention() {
  mention.value.open = false
  searchInput.value = null
}

function onTextareaClick(event) {
  closeMention()
  if (!props.pickMentionOnClick) return
  const ta = taEl.value
  if (!ta || ta.selectionStart !== ta.selectionEnd) return
  const pos = ta.selectionStart
  const knownRanges = highlightRanges.value
    ? highlightRanges.value.filter(hit => hit && ta.value[hit.start] === '@')
    : undefined
  const hit = extractMentionTokenAtOffset(ta.value, pos, knownRanges)
  if (!hit) return
  if (pos === hit.end && (pos === ta.value.length || ta.value[pos] === '\n')) {
    const caret = getCaretCoordinates(ta, pos)
    const rect = ta.getBoundingClientRect()
    const caretViewportX = rect.left + caret.left - ta.scrollLeft
    if (event.clientX - caretViewportX > 18) return
  }
  emit('mention-click', hit)
}

function dismissMention() {
  if (dropdownEl.value?.contains(document.activeElement)) taEl.value?.focus({ preventScroll: true })
  closeMention()
}

function setText(next, caret, option) {
  const ta = taEl.value
  const previous = props.manageHistory ? editingPosition() : undefined
  if (ta) {
    ta.focus({ preventScroll: true })
    replaceTextareaText(ta, next, caret, caret)
  }
  text.value = next
  lastEmittedText = next
  closeMention()
  closePreview()
  emitEdit(next, ta, previous, option)
  // 父组件可在本次编辑中同步补齐同名引用，提交补齐后的正文。
  emit('commit', text.value)
}

function emitEdit(value, target, previous, option) {
  if (props.manageHistory) emit('update:modelValue', value, target, previous, option)
  else emit('update:modelValue', value, target)
}

function onBeforeInput(event) {
  if (!props.manageHistory) return
  if (event.inputType === 'historyUndo' || event.inputType === 'historyRedo') {
    if (event.cancelable) {
      event.preventDefault()
      emit('history', event.inputType === 'historyUndo' ? 'undo' : 'redo')
    }
    return
  }
  if (!hasComposingInput) beforeEdit = editingPosition()
}

function onInput(e) {
  closePreview()
  text.value = e.target.value
  syncBackdropMetrics()
  if (e.isComposing) hasComposingInput = true
  if (hasComposingInput) return
  // 用户重新粘贴相同分镜时，项目的可用造型可能已经不同，仍交给编辑器复核一次。
  if (text.value !== lastEmittedText || (props.manageHistory && e.inputType === 'insertFromPaste')) {
    lastEmittedText = text.value
    emitEdit(text.value, e.target, beforeEdit)
  }
  beforeEdit = undefined
  if (document.activeElement === e.target) updateMentionState()
}

function onCompositionStart() {
  if (props.manageHistory) beforeEdit = editingPosition()
  hasComposingInput = true
  commitAfterComposition = false
  closeMention()
  closePreview()
  emit('compositionstart')
}

function onCompositionEnd(event) {
  if (!hasComposingInput) return
  hasComposingInput = false
  onInput(event)
  emit('compositionend')
  if (commitAfterComposition) {
    commitAfterComposition = false
    emit('commit', text.value, true)
  }
}

let backdropResizeObserver
function syncBackdropScroll() {
  if (backdropEl.value && taEl.value) {
    backdropEl.value.scrollTop = taEl.value.scrollTop
    backdropEl.value.scrollLeft = taEl.value.scrollLeft
  }
}

function syncBackdropMetrics() {
  const ta = taEl.value
  const backdrop = backdropEl.value
  if (!ta || !backdrop) return
  const readStyle = (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function' ? window.getComputedStyle
    : typeof getComputedStyle === 'function' ? getComputedStyle : null)
  if (backdrop.style && readStyle &&
      Number.isFinite(ta.offsetWidth) && Number.isFinite(ta.clientWidth)) {
    const style = readStyle(ta)
    const borderLeft = parseFloat(style.borderLeftWidth) || 0
    const borderRight = parseFloat(style.borderRightWidth) || 0
    const borderTop = parseFloat(style.borderTopWidth) || 0
    const borderBottom = parseFloat(style.borderBottomWidth) || 0
    const scrollbarRight = Math.max(0, ta.offsetWidth - ta.clientWidth - borderLeft - borderRight)
    const scrollbarBottom = Math.max(0, ta.offsetHeight - ta.clientHeight - borderTop - borderBottom)
    // The shared input class sets width: 100%, which wins over a right inset.
    backdrop.style.width = `calc(100% - ${scrollbarRight}px)`
    backdrop.style.bottom = `${scrollbarBottom}px`
  }
  syncBackdropScroll()
}

function onScroll() {
  syncBackdropMetrics()
  if (mention.value.open) updateMentionState(false)
  closePreview()
}

function onKeydown(e) {
  if (e.isComposing || e.keyCode === 229) return
  if (props.manageHistory && (e.ctrlKey || e.metaKey) && !e.altKey) {
    const key = e.key.toLowerCase()
    if (key === 'z' || key === 'y') {
      e.preventDefault()
      emit('history', key === 'y' || e.shiftKey ? 'redo' : 'undo')
      return
    }
  }
  if (e.altKey && e.key === 'Enter' && (previewReferenceAtCaret() || previewAudioAtCaret())) {
    e.preventDefault()
    return
  }
  closePreview()
  const ta = taEl.value
  // @引用整体删除：光标在完整引用后按退格 / 在完整引用前按 Delete，整段一次删除
  if (ta && (e.key === 'Backspace' || e.key === 'Delete') && ta.selectionStart === ta.selectionEnd) {
    const hit = e.key === 'Backspace' ? mentionBeforeCaret() : mentionAfterCaret()
    if (hit) {
      e.preventDefault()
      const next = ta.value.slice(0, hit.start) + ta.value.slice(hit.end)
      setText(next, hit.start)
      return
    }
  }
  if (!mention.value.open) return
  if (e.altKey && e.key === 'ArrowDown' && searchEl.value) {
    e.preventDefault()
    searchEl.value.focus({ preventScroll: true })
    return
  }
  onMentionKeydown(e)
}

function onMentionKeydown(e) {
  if (e.isComposing || e.keyCode === 229) return
  const total = flatList.value.length
  if (e.key === 'ArrowDown') {
    e.preventDefault()
    if (total) highlightOption((highlightIdx.value + 1) % total)
  } else if (e.key === 'ArrowUp') {
    e.preventDefault()
    if (total) highlightOption((highlightIdx.value - 1 + total) % total)
  } else if (e.key === 'Enter' || e.key === 'Tab') {
    if (total) {
      e.preventDefault()
      pick(flatList.value[highlightIdx.value] || flatList.value[0])
    }
  } else if (e.key === 'Escape') {
    e.preventDefault()
    dismissMention()
  }
}

function replaceTargetBeforeMention(before, opt) {
  if (!before || !opt || opt.kind === 'audio') return before
  const candidates = []
  const add = value => {
    const clean = typeof value === 'string' ? value.trim() : ''
    if (clean.length >= 2 && !candidates.includes(clean)) candidates.push(clean)
  }
  add(opt.label)
  add(opt.value)
  add(opt.replaceBase)
  if (typeof opt.label === 'string') {
    const parts = opt.label.split(/[·・\-_（(【\[]/u).map(part => part.trim()).filter(Boolean)
    add(parts[0])
    if (opt.kind === 'scene' && parts.length > 1) add(parts.at(-1))
  }
  candidates.sort((a, b) => b.length - a.length)
  for (const candidate of candidates) {
    if (!before.endsWith(candidate)) continue
    const start = before.length - candidate.length
    if (start > 0 && before[start - 1] === '@') continue
    if (/(?:@图片|图|<Picture )\d+$/u.test(before.slice(0, start))) continue
    return before.slice(0, start)
  }
  return before
}

function pick(opt) {
  const ta = taEl.value
  if (!ta) return
  const before = replaceTargetBeforeMention(ta.value.slice(0, mention.value.start), opt)
  const after = ta.value.slice(mention.value.end)
  const insert = `@${opt.value} `
  const next = before + insert + after
  setText(next, before.length + insert.length, opt)
}

function onBlur(e) {
  if (mention.value.open && dropdownEl.value?.contains(e.relatedTarget)) return
  if (preview.value.reference && previewEl.value?.contains(e.relatedTarget)) return
  finishBlur(e)
}

function onDropdownFocusOut(e) {
  if (e.relatedTarget === taEl.value || dropdownEl.value?.contains(e.relatedTarget)) return
  finishBlur(e)
}

function finishBlur(e) {
  closeMention()
  if (!pointerInPreview && !previewEl.value?.contains(e.relatedTarget)) closePreview()
  if (hasComposingInput) {
    commitAfterComposition = true
    return
  }
  emit('commit', text.value, true)
}

function syncDisplay(value, start, end, direction) {
  const ta = taEl.value
  const focus = document.activeElement
  if (!ta || hasComposingInput || (focus !== ta && !dropdownEl.value?.contains(focus))) return
  text.value = value
  lastEmittedText = value
  replaceTextareaText(ta, value, start, end, direction)
  updateMentionState(focus === ta)
}

function replaceTextareaText(ta, value, start, end, direction) {
  const { scrollTop, scrollLeft } = ta
  if (ta.value !== value) ta.value = value
  if (start != null && end != null) ta.setSelectionRange(start, end, direction)
  ta.scrollTop = scrollTop
  ta.scrollLeft = scrollLeft
  syncBackdropMetrics()
}
function remapDisplay(previous, value, mapOffset) {
  const ta = taEl.value
  if (ta?.value === previous) syncDisplay(value, mapOffset(ta.selectionStart), mapOffset(ta.selectionEnd), ta.selectionDirection)
}

function editingPosition() {
  const ta = taEl.value
  if (!ta) return
  const { selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft } = ta
  return { selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft }
}

function focusEditor(position) {
  const ta = taEl.value
  if (!ta) return
  ta.focus({ preventScroll: true })
  if (!position) return
  const { selectionStart, selectionEnd, selectionDirection, scrollTop, scrollLeft } = position
  ta.setSelectionRange(selectionStart, selectionEnd, selectionDirection)
  const caret = getCaretCoordinates(ta, selectionDirection === 'backward' ? selectionStart : selectionEnd)
  ta.scrollTop = Math.max(caret.top + caret.lineHeight - ta.clientHeight, Math.min(caret.top, scrollTop))
  ta.scrollLeft = scrollLeft
  syncBackdropScroll()
}

function focusUnresolvedReference() {
  const ta = taEl.value
  if (!ta) return
  const ranges = highlightRanges.value?.filter(hit => hit.resolve) ?? []
  const range = ranges.find(hit => hit.start > ta.selectionEnd) ?? ranges[0]
  if (!range) return
  ta.scrollIntoView({ block: 'nearest' })
  focusEditor({ selectionStart: range.start, selectionEnd: range.start, selectionDirection: 'none',
    scrollTop: ta.scrollTop, scrollLeft: ta.scrollLeft })
}

function getSelectedText() {
  const ta = taEl.value
  if (!ta || ta.selectionStart === ta.selectionEnd) return ''
  return ta.value.slice(ta.selectionStart, ta.selectionEnd)
}

function scrollToRange(start, end) {
  const ta = taEl.value
  if (!ta) return
  const safeStart = Math.max(0, Math.min(start, ta.value.length))
  const caret = getCaretCoordinates(ta, safeStart)
  const targetTop = Math.max(0, caret.top - ta.clientHeight / 2 + caret.lineHeight / 2)
  ta.scrollTop = targetTop
  syncBackdropScroll()
}

defineExpose({ syncDisplay, remapDisplay, editingPosition, focusEditor, focusUnresolvedReference, getSelectedText, scrollToRange })
</script>

<style scoped>
.mention-textarea {
  position: relative;
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1;
  min-height: 0;
}
/* 高亮镜像层：与 textarea 同款类名保证排版一致，仅背景/边框透明 */
.mention-backdrop {
  position: absolute;
  inset: 0;
  z-index: 0;
  background: transparent;
  border-color: transparent;
  box-shadow: none;
  overflow: hidden;
  pointer-events: none;
  font-variant-ligatures: none;
}
.mention-backdrop-content {
  white-space: pre-wrap;
  word-wrap: break-word;
  overflow-wrap: break-word;
}
/* textarea 文本透明，只显示光标；高亮由镜像层透出 */
.mention-input {
  position: relative;
  z-index: 1;
  flex: 1;
  min-height: 0;
  width: 100%;
  resize: none;
  background: transparent;
  color: transparent;
  caret-color: var(--text-0);
  white-space: pre-wrap;
  word-wrap: break-word;
  overflow-wrap: break-word;
  font-variant-ligatures: none;
}
.mention-input::placeholder {
  color: var(--text-3);
}
/* @引用 着色：不改字距/字重/内边距，保证与透明文本逐字对齐 */
.mention-backdrop :deep(.mention-token) {
  border-radius: 4px;
  font-weight: inherit;
  color: var(--mention-color, var(--accent-text));
  background: var(--mention-background, var(--accent-bg));
}
.mention-hover-preview .mention-input {
  scrollbar-gutter: stable;
}
.mention-backdrop :deep(.mention-token-unresolved) {
  color: var(--warning);
  background: var(--warning-bg);
  text-decoration: underline dotted;
  text-underline-offset: 3px;
}
.mention-backdrop :deep(.mention-search-hit) {
  border-radius: 3px;
  color: inherit;
  background: color-mix(in srgb, var(--warning, #f59e0b) 28%, transparent);
}
.mention-backdrop :deep(.mention-search-hit.is-active) {
  background: color-mix(in srgb, var(--warning, #f59e0b) 55%, transparent);
  box-shadow: 0 0 0 1px var(--warning, #f59e0b);
}
.mention-dropdown {
  position: fixed;
  z-index: var(--z-menu);
  box-sizing: border-box;
  width: 240px;
  max-width: calc(100vw - 16px);
  max-height: 220px;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding: 5px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-raised);
  box-shadow: var(--shadow-lg);
}
.mention-resolution {
  z-index: var(--z-tooltip, 1200);
  width: 280px;
  max-height: min(220px, calc(100vh - 16px));
}
.mention-resolution .mention-option:hover,
.mention-resolution .mention-option:focus-visible {
  background: var(--mention-background, var(--accent-bg));
}
.mention-resolution .mention-name { overflow-wrap: anywhere; }
.mention-search {
  position: sticky;
  top: 0;
  z-index: 1;
  padding-bottom: 5px;
  background: var(--surface-raised);
}
.mention-search input {
  display: block;
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 28px;
  padding: 3px 7px;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  background: var(--bg-2);
  color: var(--text-0);
  font: inherit;
  font-size: 12px;
}
.mention-search input::placeholder { color: var(--text-3); }
.mention-search input:focus-visible {
  outline: 1px solid var(--accent-text);
  outline-offset: -1px;
}
.mention-preview {
  position: fixed;
  z-index: var(--z-tooltip, 1200);
  box-sizing: border-box;
  width: 216px;
  max-width: calc(100vw - 16px);
  max-height: calc(100vh - 16px);
  overflow: hidden;
  padding: 10px;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  background: var(--surface-raised);
  color: var(--text-0);
  box-shadow: var(--shadow-lg);
  pointer-events: none;
}
.mention-preview-image {
  display: grid;
  place-items: center;
  height: 160px;
  border-radius: var(--radius-sm);
  overflow: hidden;
  background: var(--bg-2);
  color: var(--text-3);
}
.mention-preview-image img,
.mention-preview-video {
  display: block;
  width: 100%;
  height: 100%;
  object-fit: contain;
}
.mention-preview-video {
  background: #000;
}
.mention-preview strong {
  display: block;
  margin-top: 8px;
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
  font-size: 12px;
  line-height: 18px;
}
.mention-preview > span {
  display: block;
  color: var(--text-3);
  font-size: 11px;
  line-height: 17px;
}
.mention-preview-audio { width: 280px; pointer-events: auto; }
.mention-preview-audio strong { margin-top: 0; }
.mention-preview-audio audio { display: block; width: 100%; height: 32px; margin-top: 5px; }
.mention-group-label {
  padding: 6px 8px 3px;
  font-size: 10px;
  font-weight: 600;
  color: var(--text-3);
  letter-spacing: 0.02em;
}
.mention-option {
  display: flex;
  align-items: center;
  gap: 8px;
  width: 100%;
  padding: 5px 8px;
  border: none;
  border-radius: var(--radius-sm);
  background: transparent;
  cursor: pointer;
  text-align: left;
}
.mention-option.highlighted {
  background: var(--mention-background, var(--accent-bg));
}
.mention-option.highlighted .mention-name {
  color: var(--mention-color, var(--text-0));
}
.mention-avatar {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  background: var(--mention-background, var(--accent-bg));
  color: var(--mention-color, var(--accent-text));
  display: inline-flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  font-weight: 700;
  overflow: hidden;
  flex-shrink: 0;
}
.mention-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.mention-name {
  flex: 1;
  min-width: 0;
  font-size: 12px;
  font-weight: 550;
  color: var(--mention-color, var(--text-0));
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.mention-type {
  flex-shrink: 0;
  font-size: 10px;
  color: color-mix(in srgb, var(--mention-color, var(--text-3)) 72%, var(--text-3));
}
.mention-empty {
  padding: 10px;
  font-size: 12px;
  color: var(--text-3);
  text-align: center;
}
</style>
