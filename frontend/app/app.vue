<template>
  <div :inert="(settingsOpen || feedbackOpen) || undefined"><NuxtLayout :name="route.meta.layout === false ? false : isCinematic ? 'cinematic' : 'default'">
    <WorkspacePageOutlet />
  </NuxtLayout></div>
  <Toaster position="top-right" :duration="3000" :theme="resolvedTheme" />
  <SettingsPanel />
  <FeedbackModal />
  <MigrateOverlay />
</template>

<script setup lang="ts">
import { onMounted } from 'vue'
import { Toaster } from 'vue-sonner'
import { useI18n } from 'vue-i18n'
import MigrateOverlay from '~/components/MigrateOverlay.vue'
import { useDesktopBridge } from '~/composables/useDesktopBridge'
import { useMigrateState } from '~/composables/useMigrateState'
import { useTheme } from '~/composables/useTheme'
import { localRuntimeAPI } from '~/composables/useApi'

const { t } = useI18n()
const route = useRoute()
const { resolvedTheme } = useTheme()
const { isOpen: settingsOpen } = useSettingsPanel()
const { isOpen: feedbackOpen } = useFeedbackPanel()
const { isCinematic } = useStudioInterface()
useHead(() => ({ htmlAttrs: { 'data-studio-preview': isCinematic.value ? 'cinematic' : null } }))

// 响应式文档标题（nuxt.config.ts 的静态 title 仅作 SSR/兜底）
useHead(() => ({ title: t('app.title') }))

const bridge = useDesktopBridge()
const { state, begin, update, end } = useMigrateState()

onMounted(() => {
  if (route.meta.layout !== false) void localRuntimeAPI.ensureComfyui().catch(() => {})
  if (!bridge) return
  bridge.onMigrateProgress((p) => {
    if (p.phase === 'done') {
      update(p)
      // 稍等遮罩展示「完成」，再刷新页面让所有数据源指向新目录
      setTimeout(() => { end(); location.reload() }, 800)
      return
    }
    if (p.phase === 'error') {
      end()
      return // 错误 toast 由触发方（设置页）提示
    }
    if (!state.active) begin()
    update(p)
  })
})
</script>

<style>
@import url('./assets/studio.css');
@import url('./assets/soft-studio.css');
@import url('./assets/cinematic.css');
@import url('./assets/cinematic-panels.css');
@import url('./assets/cinematic-episode.css');
@import url('./assets/cinematic-lighting.css');

/* === 应用内引导（driver.js）主题覆写 — 跟随设计 token === */
.huobao-tour-popover {
  background: var(--surface-raised) !important;
  color: var(--text-1) !important;
  border: 1px solid var(--border) !important;
  border-radius: var(--radius-lg) !important;
  box-shadow: var(--shadow-elevated) !important;
  max-width: 340px;
}
.huobao-tour-popover .driver-popover-title {
  color: var(--text-0) !important;
  font: 700 14px/1.3 var(--font-body) !important;
  letter-spacing: -0.01em;
}
.huobao-tour-popover .driver-popover-description {
  color: var(--text-2) !important;
  font: 400 12.5px/1.65 var(--font-body) !important;
}
.huobao-tour-popover .driver-popover-progress-text {
  color: var(--text-3) !important;
  font-size: 10.5px !important;
}
.huobao-tour-popover .driver-popover-close-btn {
  color: var(--text-3) !important;
}
.huobao-tour-popover .driver-popover-navigation-btns {
  gap: 6px;
}
.huobao-tour-popover .driver-popover-navigation-btns button {
  background: var(--button-bg) !important;
  color: var(--button-text) !important;
  border: none !important;
  border-radius: var(--radius-pill) !important;
  padding: 5px 14px !important;
  font: 600 12px var(--font-body) !important;
  text-shadow: none !important;
  cursor: pointer;
}
.huobao-tour-popover .driver-popover-navigation-btns button.driver-popover-next-btn,
.huobao-tour-popover .driver-popover-navigation-btns button.driver-popover-done-btn {
  background: var(--accent-gradient) !important;
  color: var(--on-accent) !important;
}
.driver-overlay {
  background: var(--scrim) !important;
  backdrop-filter: blur(2px);
}
/* 高亮框描边用品牌橙 */
.driver-active-element .driver-popover-arrow svg path,
.driver-active-element .driver-popover-arrow svg polygon {
  fill: var(--accent) !important;
}

@media (max-width: 650px) {
  .huobao-tour-popover { max-width: min(340px, calc(100vw - 24px)); }
  [data-sonner-toaster][data-x-position="right"] {
    inset-inline: 12px;
    width: auto;
  }
  [data-sonner-toaster][data-x-position="right"] [data-sonner-toast] { width: 100%; }
}
</style>
