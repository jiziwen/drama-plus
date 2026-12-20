import type { ScriptVideoChange } from '../../../backend/src/services/script-video-sync'

export type ScriptVideoDraft<Project> = {
  account: string
  tabId: string
  projectId: string
  clientId: string
  sequence: number
  base: Project
  local: Project
  sending?: { sequence: number; changes: ScriptVideoChange[]; submitted: Project }
}

type TextDraft = { projectId: string; episodeId: string; script?: string; title?: string }

// pagehide 无法等待 IndexedDB 事务。输入时只同步写当前集手动改过的字段，
// 避免把项目资产和分镜带进 sessionStorage，或用未编辑的旧标题覆盖协作者。
export function openScriptVideoTextDrafts(storage: Storage, account: string, tabId: string) {
  const prefix = 'script-video-text:' + JSON.stringify([account, tabId]) + ':'
  const keyFor = (projectId: string, episodeId: string) => prefix + JSON.stringify([projectId, episodeId])
  const entries = new Map<string, TextDraft>()
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i)
    if (!key?.startsWith(prefix)) continue
    const row = JSON.parse(storage.getItem(key)!) as TextDraft
    if (typeof row?.projectId !== 'string' || typeof row.episodeId !== 'string' ||
        key !== keyFor(row.projectId, row.episodeId) ||
        (row.script !== undefined && typeof row.script !== 'string') ||
        (row.title !== undefined && typeof row.title !== 'string')) throw new Error('剧本临时草稿格式错误')
    entries.set(key, row)
  }
  return {
    rows: () => entries.values(),
    write(projectId: string, episodeId: string, field: 'script' | 'title', value: string) {
      const key = keyFor(projectId, episodeId)
      const row = { ...entries.get(key), projectId, episodeId, [field]: value }
      entries.set(key, row)
      try {
        storage.setItem(key, JSON.stringify(row))
      } catch (error) {
        // 容量不足时不能在刷新后自动提交上一次输入的旧值。
        storage.removeItem(key)
        throw error
      }
    },
    clear(projectId: string) {
      for (const [key, row] of entries) {
        if (row.projectId !== projectId) continue
        storage.removeItem(key)
        entries.delete(key)
      }
    },
  }
}

const storeName = 'project-drafts'
let database: Promise<IDBDatabase> | undefined
function openDatabase() {
  if (!database) {
    database = new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('script-video-local-edits', 1)
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore(storeName, { keyPath: ['account', 'tabId', 'projectId'] })
        store.createIndex('tab', ['account', 'tabId'])
      }
      request.onerror = () => reject(request.error)
      request.onsuccess = () => resolve(request.result)
    }).catch(error => { database = undefined; throw error })
  }
  return database
}

export async function readScriptVideoDrafts<Project>(account: string, tabId: string): Promise<ScriptVideoDraft<Project>[]> {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const request = db.transaction(storeName).objectStore(storeName).index('tab').getAll([account, tabId])
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function writeScriptVideoDraft<Project>(
  account: string, tabId: string, projectId: string, draft?: ScriptVideoDraft<Project>,
) {
  const db = await openDatabase()
  return new Promise<void>((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite')
    const store = tx.objectStore(storeName)
    if (draft) store.put(draft)
    else store.delete([account, tabId, projectId])
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () => reject(tx.error || new Error('本机草稿写入失败'))
  })
}
