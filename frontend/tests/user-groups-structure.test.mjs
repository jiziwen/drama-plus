import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  ACTIVE_GROUP_HEADER,
  ALL_GROUPS_FILTER,
  UNGROUPED_FILTER,
  activeGroupHeaders,
  getActiveGroupHeader,
  setActiveGroupValue,
} from '../app/utils/activeGroup.ts'

const read = (path) => readFileSync(new URL('../app/' + path, import.meta.url), 'utf8')

test('activeGroup helper builds X-Drama-Active-Group header for group and ungrouped views', () => {
  setActiveGroupValue(ALL_GROUPS_FILTER)
  assert.equal(getActiveGroupHeader(), undefined)
  assert.deepEqual(activeGroupHeaders(), {})

  setActiveGroupValue('grp-alpha')
  assert.equal(getActiveGroupHeader(), 'grp-alpha')
  assert.deepEqual(activeGroupHeaders(), { [ACTIVE_GROUP_HEADER]: 'grp-alpha' })

  setActiveGroupValue(UNGROUPED_FILTER)
  assert.deepEqual(activeGroupHeaders(), { [ACTIVE_GROUP_HEADER]: 'ungrouped' })

  setActiveGroupValue(ALL_GROUPS_FILTER)
})

test('settings panel mounts admin-only UserGroupSettings and new UI uses BaseSelect with modular <500 line files', () => {
  const settings = read('components/SettingsContent.vue')
  const menu = read('components/SiteSessionMenu.vue')
  const panel = read('components/UserGroupSettings.vue')
  const listPanel = read('components/UserGroupListPanel.vue')
  const matrixPanel = read('components/UserGroupMemberMatrix.vue')
  const assignPanel = read('components/UserGroupResourceAssignPanel.vue')

  assert.match(settings, /tab === 'groups' && canPublishUpdates/)
  assert.match(settings, /<UserGroupSettings \/>/)
  assert.match(settings, /id: 'groups', label: '用户分组'/)

  assert.match(menu, /<BaseSelect/)
  assert.match(menu, /aria-label="切换工作分组"/)
  assert.match(menu, /value: 'ungrouped'/)
  assert.match(menu, /openSettings\('groups'\)/)
  assert.doesNotMatch(menu, /<select\b/)

  assert.match(panel, /userGroupAPI\.overview\(\)/)
  assert.match(panel, /<UserGroupListPanel/)
  assert.match(panel, /<UserGroupMemberMatrix/)
  assert.match(panel, /<UserGroupResourceAssignPanel/)
  assert.match(listPanel, /userGroupAPI\.createGroup/)
  assert.match(matrixPanel, /userGroupAPI\.setUserGroups\(/)
  assert.match(assignPanel, /userGroupAPI\.assignResources\(/)
  assert.match(assignPanel, /<BaseSelect/)
  assert.doesNotMatch(assignPanel, /<select\b/)

  for (const [name, content] of [
    ['UserGroupSettings.vue', panel],
    ['UserGroupListPanel.vue', listPanel],
    ['UserGroupMemberMatrix.vue', matrixPanel],
    ['UserGroupResourceAssignPanel.vue', assignPanel],
    ['SiteSessionMenu.vue', menu],
  ]) {
    const lines = content.split('\n').length
    assert.ok(lines < 500, `${name} should stay under 500 lines (got ${lines})`)
  }
})

test('all 6 workspace pages and API clients inject active group header and react to groupRevision', () => {
  const apiClient = read('composables/useApi.ts')
  const svClient = read('utils/scriptVideoClient.ts')
  assert.match(apiClient, /activeGroupHeaders\(\)/)
  assert.match(svClient, /activeGroupHeaders\(\)/)

  for (const page of [
    'pages/index.vue',
    'pages/assets.vue',
    'pages/novel-to-script.vue',
    'pages/downmarket-drama.vue',
    'pages/ai-chat.vue',
    'pages/preview/script-to-video.vue',
    'components/ApiCallLogPanel.vue',
  ]) {
    assert.match(read(page), /groupRevision/, `${page} should reload when active group switches`)
  }
})
