import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  buildSharedEpisodeActivity,
  clearCanceledFromActivity,
  collectCardActiveVideoJobIds,
  collectEpisodeActiveVideoJobIds,
  createEmptySharedEpisodeActivity,
  mergeBatchResponseIntoActivity,
  resolveBatchVideoButtonLabel,
  resolvePendingBatchVideoCards,
  resolveSegmentVideoDisplayStatus,
} from '../app/utils/scriptVideoBatchStatus.ts'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')

test('resolvePendingBatchVideoCards skips ready/official videos and active/queued cards', () => {
  const cards = [
    { id: 'c1', status: 'draft' },
    { id: 'c2', status: 'ready', videoUrl: '/static/c2.mp4' },
    { id: 'c3', status: 'draft', videoUrl: '/static/c3.mp4', videoVersions: [{ url: '/static/c3.mp4' }] },
    { id: 'c4', status: 'draft' },
    { id: 'c5', status: 'failed' },
    { id: 'c6', status: 'draft' },
  ]
  const result = resolvePendingBatchVideoCards(cards, {
    activeCardIds: ['c4'],
    queuedCardIds: ['c6'],
    processingCardIds: new Set(),
  })
  assert.deepEqual(result.pendingCards.map(c => c.id), ['c1', 'c5'])
  assert.equal(result.completedCount, 2)
  assert.equal(result.activeCount, 2)
})

test('resolveBatchVideoButtonLabel reflects remaining ungenerated count, active-only count, and full completion', () => {
  assert.equal(resolveBatchVideoButtonLabel({ totalCards: 5, pendingCount: 5, completedCount: 0 }), '批量生成视频')
  assert.equal(resolveBatchVideoButtonLabel({ totalCards: 5, pendingCount: 3, completedCount: 2 }), '批量生成未出片（3 段）')
  assert.equal(resolveBatchVideoButtonLabel({ totalCards: 5, pendingCount: 3, completedCount: 0, activeCount: 2 }), '批量生成未出片（3 段）')
  assert.equal(resolveBatchVideoButtonLabel({ totalCards: 5, pendingCount: 0, completedCount: 2, activeCount: 3 }), '本集片段生成中…')
  assert.equal(resolveBatchVideoButtonLabel({ totalCards: 5, pendingCount: 0, completedCount: 5 }), '本集全部已出片')
  assert.equal(resolveBatchVideoButtonLabel({ totalCards: 5, pendingCount: 5, completedCount: 0, jimengDraftOnly: true }), '批量推送草稿')
  assert.equal(resolveBatchVideoButtonLabel({ totalCards: 5, pendingCount: 3, completedCount: 2, jimengDraftOnly: true }), '批量推草稿（3 段）')
  assert.equal(resolveBatchVideoButtonLabel({ totalCards: 5, pendingCount: 0, completedCount: 2, activeCount: 3, jimengDraftOnly: true }), '本集草稿等待网页生成…')
})

test('resolveSegmentVideoDisplayStatus prioritizes queued over generating and preserves optimistic queued status', () => {
  const card = { id: 'c3', status: 'draft' }
  assert.equal(
    resolveSegmentVideoDisplayStatus({
      card,
      queuedCardIds: ['c3'],
      activeCardIds: ['c1', 'c3'],
      processingSegmentIds: new Set(['c1', 'c3']),
    }),
    'queued',
  )
  assert.equal(
    resolveSegmentVideoDisplayStatus({
      card: { id: 'c1', status: 'draft' },
      queuedCardIds: ['c3'],
      activeCardIds: ['c1', 'c3'],
      processingSegmentIds: new Set(['c1', 'c3']),
    }),
    'generating',
  )
  assert.equal(
    resolveSegmentVideoDisplayStatus({
      card,
      queuedCardIds: [],
      activeCardIds: [],
      processingSegmentIds: new Set(),
      runStatus: 'queued',
    }),
    'queued',
  )
})

test('shared episode activity tracks active video job IDs, merges batch results without flicker, and clears on cancel', () => {
  const scope = 'p1/e1'
  const initial = buildSharedEpisodeActivity(scope, {
    activeCardIds: ['c1', 'c2'],
    queuedCardIds: ['c2'],
    jobs: [
      { id: 'job-1', action: 'video', cardId: 'c1', status: 'running' },
      { id: 'job-2', action: 'video', cardId: 'c2', status: 'queued' },
      { id: 'job-sb', action: 'storyboard', status: 'running' },
    ],
  })
  assert.deepEqual(initial.queuedCardIds, ['c2'])
  assert.deepEqual(initial.activeVideoJobIds, ['job-1', 'job-2'])
  assert.deepEqual(collectCardActiveVideoJobIds('c2', [], initial, scope), ['job-2'])
  assert.deepEqual(collectEpisodeActiveVideoJobIds([{ id: 'job-3', cardId: 'c3', status: 'processing' }], initial, scope), ['job-3', 'job-1', 'job-2'])

  const merged = mergeBatchResponseIntoActivity(createEmptySharedEpisodeActivity(), scope, {
    startedCardIds: ['c1', 'c4'],
    queuedCardIds: ['c2', 'c3'],
  })
  assert.deepEqual(merged.queuedCardIds, ['c2', 'c3'])
  assert.deepEqual(merged.activeCardIds, ['c1', 'c4', 'c2', 'c3'])

  const afterSingleCancel = clearCanceledFromActivity(initial, scope, 'c2')
  assert.deepEqual(afterSingleCancel.queuedCardIds, [])
  assert.deepEqual(afterSingleCancel.activeCardIds, ['c1'])
  assert.deepEqual(afterSingleCancel.activeVideoJobIds, ['job-1'])

  const afterEpisodeCancel = clearCanceledFromActivity(initial, scope)
  assert.deepEqual(afterEpisodeCancel.activeCardIds, [])
  assert.deepEqual(afterEpisodeCancel.queuedCardIds, [])
  assert.deepEqual(afterEpisodeCancel.activeVideoJobIds, [])
})

test('script-to-video.vue and ScriptVideoPreviewEditor.vue wire skipCompleted batching, queued cancel label, and episode cancel button', async () => {
  const pageSrc = await fs.readFile(path.join(repoRoot, 'frontend/app/pages/preview/script-to-video.vue'), 'utf8')
  const editorSrc = await fs.readFile(path.join(repoRoot, 'frontend/app/components/ScriptVideoPreviewEditor.vue'), 'utf8')

  assert.match(pageSrc, /v-if="episodeHasActiveVideo"/u)
  assert.match(pageSrc, /v-if="!episodeHasActiveVideo \|\| pendingBatchVideoCards\.length > 0"/u)
  assert.match(pageSrc, /requestVideoGeneration\(pendingBatchVideoCards\.map\(card => card\.id\), \{ skipCompleted: true, useSceneBatch: true \}\)/u)
  assert.match(pageSrc, /run\.cardStatuses\.set\(item\.cardId, 'queued'\)/u)
  assert.match(pageSrc, /status === 'generating' \|\| status === 'queued'/u)
  assert.match(pageSrc, /\.vp-segment-card\[data-status='queued'\]/u)
  assert.match(editorSrc, /queued \? '取消排队' : jimengDraftWaiting \? '取消等待' : '取消生成'/u)
  assert.match(pageSrc, /:jimeng-draft-only="projectJimengDraftOnly"/u)
  assert.match(editorSrc, /sv-video-draft-banner/u)
})
