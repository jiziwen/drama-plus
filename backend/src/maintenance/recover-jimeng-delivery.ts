import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { and, desc, eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { canRecoverOriginalVideoTask, recoverVideoTask } from '../services/generation.js'
import { sameScriptVideoVoiceOwner, scriptVideoVoiceRequest } from '../services/script-video-voice-generation.js'

export type DeliveryTaskRow = typeof schema.sysTask.$inferSelect

export type RecoverableJimengDeliverySummary = {
  id: number
  isVoice: boolean
  projectId: string | null
  assetId: string | null
  submitId: string
  profileId: string
  errorMsg: string
  updatedAt: string
}

/**
 * 筛选出所有可安全恢复的即梦 delivery_failed 任务（不重复扣费，仅重新下载并上传 COS / 提取角色音频）。
 * 自动排除已有更新任务覆盖的角色音频旧记录。
 */
export function selectRecoverableJimengDeliveryTasks(
  rows: readonly DeliveryTaskRow[],
  options: { only40019?: boolean } = {},
): RecoverableJimengDeliverySummary[] {
  const sorted = [...rows].sort((a, b) => b.id - a.id)
  const seenVoices: NonNullable<ReturnType<typeof scriptVideoVoiceRequest>>[] = []
  const result: RecoverableJimengDeliverySummary[] = []

  for (const row of sorted) {
    const voice = scriptVideoVoiceRequest(row.params)
    const isSupersededVoice = Boolean(voice && seenVoices.some(newer => sameScriptVideoVoiceOwner(newer, voice)))
    if (voice) seenVoices.push(voice)
    if (isSupersededVoice) continue

    if (row.type !== 'video' || row.provider !== 'jimeng') continue
    if (row.status !== 'failed' || row.errorCode !== 'delivery_failed') continue
    if (!canRecoverOriginalVideoTask(row)) continue
    if (options.only40019 && !/40019|could not be written|could not be published/i.test(row.errorMsg ?? '')) continue

    let profileId = 'default'
    try {
      const parsed = row.params ? JSON.parse(row.params) : {}
      profileId = String(parsed?.videoCliAccountId || parsed?.jimeng?.profileId || 'default')
    } catch { /* fallback to default */ }

    result.push({
      id: row.id,
      isVoice: Boolean(voice),
      projectId: voice?.projectId ?? null,
      assetId: voice?.assetId ?? null,
      submitId: row.taskId ?? '',
      profileId,
      errorMsg: row.errorMsg ?? '',
      updatedAt: row.updatedAt,
    })
  }

  return result.reverse()
}

async function waitForTaskSettlement(taskId: number, timeoutMs = 180_000): Promise<{ status: string; localPath: string | null; errorMsg: string | null }> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const fresh = db.select({
      status: schema.sysTask.status,
      localPath: schema.sysTask.localPath,
      errorMsg: schema.sysTask.errorMsg,
    }).from(schema.sysTask).where(eq(schema.sysTask.id, taskId)).get()
    if (!fresh) return { status: 'missing', localPath: null, errorMsg: '任务记录不存在' }
    if (fresh.status !== 'processing') {
      return { status: fresh.status ?? 'unknown', localPath: fresh.localPath, errorMsg: fresh.errorMsg }
    }
    await new Promise(resolve => setTimeout(resolve, 1000))
  }
  return { status: 'timeout', localPath: null, errorMsg: '等待恢复超时' }
}

async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const only40019 = args.includes('--only-40019')
  const limitArg = args.find(a => a.startsWith('--limit='))
  const limit = limitArg ? Math.max(1, Number(limitArg.slice('--limit='.length)) || 0) : undefined

  const rows = db.select().from(schema.sysTask)
    .where(and(eq(schema.sysTask.type, 'video'), eq(schema.sysTask.provider, 'jimeng')))
    .orderBy(desc(schema.sysTask.id))
    .all()

  let targets = selectRecoverableJimengDeliveryTasks(rows, { only40019 })
  if (limit) targets = targets.slice(0, limit)

  console.log(`[recover-jimeng-delivery] 模式=${apply ? 'APPLY(正式拉取恢复)' : 'DRY-RUN(仅预览)'} 命中=${targets.length} 条`)
  for (const item of targets) {
    console.log(`  - task#${item.id} [${item.isVoice ? '角色音频' : '视频'}] account=${item.profileId} submitId=${item.submitId} err=${item.errorMsg.slice(0, 90)}`)
  }
  if (!apply || !targets.length) {
    if (!apply && targets.length) {
      console.log('如需正式拉取已生成的成片并写入 COS，请追加 --apply 参数运行。')
    }
    return
  }

  let okCount = 0
  let failCount = 0
  for (const item of targets) {
    console.log(`[recover-jimeng-delivery] 开始恢复 task#${item.id} (${item.isVoice ? '角色音频' : '视频'})...`)
    try {
      await recoverVideoTask(item.id)
      const final = await waitForTaskSettlement(item.id)
      if (final.status === 'completed') {
        okCount += 1
        console.log(`  ✔ task#${item.id} 恢复成功 → ${final.localPath ?? '(无路径)'}`)
      } else {
        failCount += 1
        console.error(`  ✘ task#${item.id} 恢复未完成 (${final.status}): ${final.errorMsg ?? ''}`)
      }
    } catch (error) {
      failCount += 1
      console.error(`  ✘ task#${item.id} 触发恢复失败:`, error instanceof Error ? error.message : String(error))
    }
  }
  console.log(`[recover-jimeng-delivery] 完成：成功 ${okCount} 条，失败 ${failCount} 条`)
  if (failCount > 0) process.exitCode = 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  void main()
}
