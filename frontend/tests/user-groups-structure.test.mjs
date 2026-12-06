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
  const createUserCard = read('components/UserGroupCreateUserCard.vue')
  const matrixPanel = read('components/UserGroupMemberMatrix.vue')
  const assignPanel = read('components/UserGroupResourceAssignPanel.vue')
  const groupList = read('components/UserGroupResourceGroupList.vue')
  const caddyfile = readFileSync(new URL('../../deploy/tencent-public/Caddyfile', import.meta.url), 'utf8')

  assert.match(settings, /tab === 'groups' && canPublishUpdates/)
  assert.match(settings, /<UserGroupSettings \/>/)
  assert.match(settings, /id: 'groups', label: '用户分组'/)
  assert.match(settings, /owner_group_ids/)
  assert.match(settings, /共享到分组/)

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
  assert.doesNotMatch(listPanel, /空组 · 仅管理员可见/)
  assert.match(listPanel, /manageResources/)
  assert.match(createUserCard, /userGroupAPI\.createUser/)
  assert.doesNotMatch(createUserCard, /<select\b/)
  assert.match(matrixPanel, /<UserGroupCreateUserCard/)
  assert.match(matrixPanel, /userGroupAPI\.setUserGroups\(/)
  assert.match(matrixPanel, /userGroupAPI\.resetUserPassword\(/)
  assert.match(matrixPanel, /userGroupAPI\.setUserDisabled\(/)
  assert.match(matrixPanel, /userGroupAPI\.deleteUser\(/)
  assert.doesNotMatch(matrixPanel, /<select\b/)
  assert.match(assignPanel, /userGroupAPI\.assignResources\(/)
  assert.match(assignPanel, /追加共享/)
  assert.match(assignPanel, /<UserGroupResourceGroupList/)
  assert.match(assignPanel, /disabled: g\.members\.length === 0/)
  assert.doesNotMatch(assignPanel, /empty_groups/)
  assert.match(assignPanel, /ai_config: 'AI 服务配置'/)
  assert.match(assignPanel, /<BaseSelect/)
  assert.doesNotMatch(assignPanel, /<select\b/)
  assert.doesNotMatch(groupList, /<select\b/)
  assert.match(groupList, /toggleSection/)
  assert.match(groupList, /toggleExpand/)
  assert.match(caddyfile, /handle @sitePasswordLogin \{\s*reverse_proxy 127\.0\.0\.1:5679 \{\s*header_up -X-Drama-Authenticated-User/)

  assert.match(read('composables/useSiteSession.ts'), /resetActiveGroup\(\)/)
  assert.match(read('composables/useActiveGroup.ts'), /ensureLoaded/)
  assert.match(read('components/SettingsContent.vue'), /watch\(groupRevision/)
  assert.match(read('layouts/cinematic.vue'), /watch\(groupRevision/)
  assert.match(read('layouts/default.vue'), /watch\(groupRevision/)
  assert.match(read('components/ScriptVideoPreviewModelSelect.vue'), /groupRevision/)

  for (const [name, content] of [
    ['UserGroupSettings.vue', panel],
    ['UserGroupListPanel.vue', listPanel],
    ['UserGroupCreateUserCard.vue', createUserCard],
    ['UserGroupMemberMatrix.vue', matrixPanel],
    ['UserGroupResourceAssignPanel.vue', assignPanel],
    ['UserGroupResourceGroupList.vue', groupList],
    ['SiteSessionMenu.vue', menu],
    ['backend/src/routes/user-groups.ts', readFileSync(new URL('../../backend/src/routes/user-groups.ts', import.meta.url), 'utf8')],
    ['backend/src/routes/site-session.ts', readFileSync(new URL('../../backend/src/routes/site-session.ts', import.meta.url), 'utf8')],
    ['backend/src/services/site-user-auth.ts', readFileSync(new URL('../../backend/src/services/site-user-auth.ts', import.meta.url), 'utf8')],
    ['backend/src/services/user-group-service.ts', readFileSync(new URL('../../backend/src/services/user-group-service.ts', import.meta.url), 'utf8')],
    ['backend/src/services/user-group-resources.ts', readFileSync(new URL('../../backend/src/services/user-group-resources.ts', import.meta.url), 'utf8')],
    ['backend/src/services/ai-config-groups.ts', readFileSync(new URL('../../backend/src/services/ai-config-groups.ts', import.meta.url), 'utf8')],
    ['backend/src/services/user-access.ts', readFileSync(new URL('../../backend/src/services/user-access.ts', import.meta.url), 'utf8')],
    ['backend/src/services/video-cli-account-access.ts', readFileSync(new URL('../../backend/src/services/video-cli-account-access.ts', import.meta.url), 'utf8')],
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
