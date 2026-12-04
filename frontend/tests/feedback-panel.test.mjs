import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { compileScript, compileTemplate, parse } from '@vue/compiler-sfc'
import ts from 'typescript'
import * as vue from 'vue'

const source = readFileSync(new URL('../app/components/FeedbackPanel.vue', import.meta.url), 'utf8')

function mountFeedbackScript({ canManage = false, submitted = [], entries = [] } = {}) {
  const { descriptor } = parse(source, { filename: 'FeedbackPanel.vue' })
  assert.ok(descriptor.scriptSetup)
  const stripped = descriptor.scriptSetup.content
    .replace(/^import[^\n]*\n/gm, '')
    .replace(/defineProps<[^>]+>\(\)\s*/g, '')
  const { outputText } = ts.transpileModule(
    `${stripped}\nreturn { draft, screenshots, screenshotInput, draggingScreenshots, screenshotError, receipt, submitError, submitting, canManage, accessReady, entries, editing, screenshotUploadDisabled, entrySummary, openScreenshotPicker, addScreenshots, onScreenshotDragEnter, onScreenshotDragOver, onScreenshotDragLeave, onScreenshotDrop, onFormPaste, removeScreenshot, submitFeedback, loadAccess, toggleEntry }`,
    { compilerOptions: { target: ts.ScriptTarget.ES2022 } },
  )
  let objectId = 0
  const revoked = []
  const ctx = {
    ...vue,
    URLSearchParams,
    useRoute: () => ({ path: '/script-to-video' }),
    onMounted: () => {},
    onBeforeUnmount: () => {},
    URL: {
      createObjectURL: () => `blob:mock-${++objectId}`,
      revokeObjectURL: url => revoked.push(url),
    },
    createImageBitmap: async () => { throw new Error('skip thumbnail in test') },
    feedbackAPI: {
      access: async () => ({ canManage }),
      submit: async (body, files) => {
        submitted.push({ body, files })
        return { id: submitted.length }
      },
      list: async () => ({ items: entries, total: entries.length, pageSize: 20 }),
      save: async (_id, body) => ({ ...entries[0], ...body, revision: body.revision + 1 }),
      screenshotUrl: (id, pos) => `/api/v1/settings/feedback/${id}/screenshots/${pos}`,
    },
  }
  const vm = runInNewContext(`(() => {\n${outputText}\n})()`, ctx)
  return { vm, revoked }
}

test('FeedbackPanel compiles cleanly, removes title for both roles, and supports drag-and-drop screenshots', async () => {
  const { descriptor, errors } = parse(source, { filename: 'FeedbackPanel.vue' })
  assert.deepEqual(errors, [])
  assert.ok(descriptor.template)
  const compiledTemplate = compileTemplate({ source: descriptor.template.content, filename: 'FeedbackPanel.vue', id: 'feedback-panel-test' })
  assert.deepEqual(compiledTemplate.errors, [])
  compileScript(descriptor, { id: 'feedback-panel-test' })

  // No title field in user form; admin header uses entrySummary instead of entry.title
  assert.doesNotMatch(descriptor.template.content, /draft\.title|field-label">标题/)
  assert.match(descriptor.template.content, /entrySummary\(entry\)/)
  assert.match(descriptor.template.content, /@drop\.prevent="onScreenshotDrop"/)
  assert.match(descriptor.template.content, /@click\.stop[\s\S]*?@change="addScreenshots"/)

  // Role 1: ordinary user submits without title and adds screenshots via drag-and-drop
  const submitted = []
  const { vm: member } = mountFeedbackScript({ canManage: false, submitted })
  await member.loadAccess()
  assert.equal(member.accessReady.value, true)
  assert.equal(member.canManage.value, false)

  const png1 = new File([new Uint8Array([1, 2, 3])], 'shot1.png', { type: 'image/png' })
  const jpgNoMime = new File([new Uint8Array([4, 5, 6])], 'shot2.jpg', { type: '' })
  const badPdf = new File([new Uint8Array([7, 8])], 'doc.pdf', { type: 'application/pdf' })

  member.onScreenshotDragEnter({ dataTransfer: { types: ['Files'] } })
  assert.equal(member.draggingScreenshots.value, true)
  member.onScreenshotDragLeave()
  assert.equal(member.draggingScreenshots.value, false)

  // Drop invalid file type -> error, no screenshot added
  member.onScreenshotDrop({ dataTransfer: { files: [badPdf] } })
  assert.match(member.screenshotError.value, /PNG、JPEG 或 WebP/)
  assert.equal(member.screenshots.value.length, 0)

  // Drop valid PNG + extension-fallback JPEG
  member.onScreenshotDrop({ dataTransfer: { files: [png1, jpgNoMime] } })
  assert.equal(member.screenshotError.value, '')
  assert.equal(member.screenshots.value.length, 2)

  // Exceed max 3 screenshots on drop -> rejected cleanly
  member.onScreenshotDrop({ dataTransfer: { files: [png1, png1] } })
  assert.match(member.screenshotError.value, /最多上传 3 张/)
  assert.equal(member.screenshots.value.length, 2)

  // Paste third image
  let pastedPrevented = false
  member.onFormPaste({
    clipboardData: { files: [png1], getData: () => '' },
    preventDefault: () => { pastedPrevented = true },
  })
  assert.equal(pastedPrevented, true)
  assert.equal(member.screenshots.value.length, 3)
  assert.equal(member.screenshotUploadDisabled.value, true)

  // Submit with description only (no title)
  member.draft.description = '  点击导出按钮后没有反应  '
  member.draft.contact = 'wx:demo'
  await member.submitFeedback()
  assert.equal(submitted.length, 1)
  assert.deepEqual(JSON.parse(JSON.stringify(submitted[0].body)), {
    description: '  点击导出按钮后没有反应  ',
    contact: 'wx:demo',
    pagePath: '/script-to-video',
  })
  assert.equal('title' in submitted[0].body, false)
  assert.equal(submitted[0].files.length, 3)
  assert.equal(member.receipt.value?.id, 1)
  assert.equal(member.screenshots.value.length, 0)

  // Role 2: administrator queue derives row summary from description and tolerates empty title / legacy entries
  const adminEntries = [
    {
      id: 11,
      title: '',
      description: '第一行问题描述\n第二行补充步骤',
      contact: '',
      pagePath: '/script-to-video',
      submittedBy: 'member-a',
      status: 'open',
      operatorNote: '',
      revision: 0,
      createdAt: '2026-12-04T05:00:00.000Z',
      screenshotCount: 1,
    },
    {
      id: 10,
      title: '历史遗留标题',
      description: '历史遗留描述内容',
      contact: '',
      pagePath: '/script-to-video',
      submittedBy: 'member-b',
      status: 'resolved',
      operatorNote: '',
      revision: 1,
      createdAt: '2026-12-03T05:00:00.000Z',
      screenshotCount: 0,
    },
    {
      id: 9,
      title: '仅存旧标题',
      description: '   ',
      contact: '',
      pagePath: '/',
      submittedBy: 'member-c',
      status: 'open',
      operatorNote: '',
      revision: 0,
      createdAt: '2026-12-02T05:00:00.000Z',
      screenshotCount: 0,
    },
  ]
  const { vm: admin } = mountFeedbackScript({ canManage: true, entries: adminEntries })
  await admin.loadAccess()
  assert.equal(admin.canManage.value, true)
  assert.equal(admin.entries.value.length, 3)
  assert.equal(admin.entrySummary(adminEntries[0]), '第一行问题描述 第二行补充步骤')
  assert.equal(admin.entrySummary(adminEntries[1]), '历史遗留描述内容')
  assert.equal(admin.entrySummary(adminEntries[2]), '仅存旧标题')
})
