const RELOAD_STAMP_KEY = 'drama-plus:chunk-reload-at'
const RELOAD_COOLDOWN_MS = 30_000

function reloadOnceForStaleChunk() {
  if (typeof window === 'undefined' || navigator.onLine === false) return
  try {
    const now = Date.now()
    const last = Number(window.sessionStorage.getItem(RELOAD_STAMP_KEY) || '0')
    if (Number.isFinite(last) && now - last < RELOAD_COOLDOWN_MS) return
    window.sessionStorage.setItem(RELOAD_STAMP_KEY, String(now))
  } catch {
    // Ignore storage access errors in private mode and still avoid crashing.
  }
  window.location.reload()
}

export default defineNuxtPlugin((nuxtApp) => {
  nuxtApp.hook('app:chunkError', () => {
    reloadOnceForStaleChunk()
  })

  window.addEventListener('vite:preloadError', (event) => {
    event.preventDefault()
    reloadOnceForStaleChunk()
  })

  window.addEventListener('error', (event) => {
    const target = event.target
    if (target instanceof HTMLLinkElement && target.rel === 'stylesheet' && target.href.includes('/_nuxt/')) {
      reloadOnceForStaleChunk()
      return
    }
    if (target instanceof HTMLScriptElement && target.src.includes('/_nuxt/')) {
      reloadOnceForStaleChunk()
    }
  }, true)
})
