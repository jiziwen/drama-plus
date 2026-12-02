import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const read = (relativePath) => readFileSync(new URL(relativePath, import.meta.url), 'utf8')

test('设置页接入大于 10 秒黑屏占位视频全局开关，且剧本转视频编辑器与最终提示词完整展示参考视频', () => {
  const api = read('../app/composables/useApi.ts')
  assert.match(api, /export const blackVideoOver10sAPI = \{[\s\S]*\/settings\/black-video-over-10s/)

  const settings = read('../app/components/SettingsContent.vue')
  assert.match(settings, /blackVideoOver10sAPI/)
  assert.match(settings, /toggleBlackVideoOver10s/)
  assert.match(settings, /settings\.general\.blackVideoLabel/)

  const zh = JSON.parse(read('../app/locales/zh.json'))
  assert.ok(zh.settings.general.blackVideoLabel)
  assert.ok(zh.settings.general.blackVideoNote)

  const editor = read('../app/components/ScriptVideoPreviewEditor.vue')
  assert.match(editor, /SCRIPT_VIDEO_BLACK_REFERENCE_KEY/)
  assert.match(editor, /directFinalDelivery\?\.videos\?\.length/)
  assert.match(editor, /\.\.\.\(draft\.delivery\.videos \?\? \[\]\)/)
  assert.match(editor, /kind === 'video'/)

  const finalPrompt = read('../app/components/ScriptVideoFinalPrompt.vue')
  assert.match(finalPrompt, /videos\?: readonly NumberedMedia\[\]/)
  assert.match(finalPrompt, /reference\.kind === 'video'/)

  const mention = read('../app/components/MentionTextarea.vue')
  assert.match(mention, /preview\.option\.videoUrl/)

  const page = read('../app/pages/preview/script-to-video.vue')
  assert.match(page, /videoPromptMode\.value,\s*voiceSettingsRevision\.value/)
})
