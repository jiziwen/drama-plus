import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { listCanvasImageModels, type CanvasImageProvider } from './canvas-image-models.js'
import {
  createJimengCanvas, createJimengImageDraft, getJimengPersonalSpaceAccountId, inspectJimengImage, JimengCliError,
  readJimengImageModels, runJimengVideo, uploadJimengReference, withJimengAccount,
} from './jimeng-cli.js'
import { bindJimengPrompt, resolveReference } from './jimeng-video.js'
import {
  bindLibTVPrompt, LibTVCliError, readLibTVImage, returnedNode, runLibTVCli, withLibTVAccount,
  withLibTVCanvas, withLibTVGenerationCanvas, withLibTVRunSlot,
} from './libtv-cli.js'
import { withRotatingVideoCanvas } from './video-canvas-rotation.js'

type Request = {
  provider: CanvasImageProvider; profileId: string; model: string; prompt: string; size: string; referenceImages: string[]
}
export type CanvasImageTask = Pick<Request, 'provider' | 'profileId'> & { projectId: string; taskId: string }
type Controls = { remember: (task: CanvasImageTask) => void; canceled: () => boolean }
type Result = { imageUrl?: string; base64?: string }
export class CanvasImagePending extends Error {}

function ratioFor(size: string, choices: string[]) {
  const [width, height] = size.split(/[xX×:]/).map(Number)
  if (!(width > 0 && height > 0)) throw new Error('图片尺寸无效，请选择画幅')
  const candidates = choices.filter(r => /^\d+:\d+$/.test(r)).map(value => {
    const [x, y] = value.split(':').map(Number)
    return { value, difference: Math.abs(Math.log((width / height) / (x / y))) }
  }).sort((a, b) => a.difference - b.difference)
  if (!candidates.length || candidates[0].difference > 0.08) throw new Error('此模型不支持所选图片比例，请更换画幅或模型')
  return candidates[0].value
}

async function inScratch<T>(action: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(path.join(tmpdir(), 'drama-image-'))
  try { return await action(directory) }
  finally { await rm(directory, { recursive: true, force: true }).catch(() => {}) }
}

export function ensureJimengReferencePlaceholders(boundPrompt: string, references: readonly string[]): string {
  if (!references.length) return boundPrompt
  const missing = references.filter(id => !boundPrompt.includes(`{{res:${id}}}`))
  if (!missing.length) return boundPrompt
  const tags = missing.map(id => `{{res:${id}}}`).join('、')
  const trimmed = boundPrompt.trim()
  if (missing.length === references.length) {
    return trimmed
      ? `严格参考${tags}，完全锁定核心主体外貌、结构与画风一致：\n${trimmed}`
      : `严格参考${tags}进行生成`
  }
  return `同时参考${tags}。\n${trimmed}`
}

export function ensureLibTVReferencePlaceholders(boundPrompt: string, keys: readonly string[]): string {
  if (!keys.length) return boundPrompt
  const missing = keys
    .map((key, index) => ({ key, index }))
    .filter(({ key }) => !boundPrompt.includes(`{{Node ${key}}}`))
  if (!missing.length) return boundPrompt
  const tags = missing.map(({ key, index }) => `@图片${index + 1}{{Node ${key}}}`).join('、')
  const trimmed = boundPrompt.trim()
  if (missing.length === keys.length) {
    return trimmed
      ? `严格参考${tags}，完全锁定核心主体外貌、结构与画风一致：\n${trimmed}`
      : `严格参考${tags}进行生成`
  }
  return `同时参考${tags}。\n${trimmed}`
}

async function jimeng(input: Request, files: string[], controls: Controls) {
  const { profileId, provider, model, size } = input
  const item = (await readJimengImageModels()).find(m => m.id === model)
  const mode = item?.modes.find(m => m.name === (files.length ? 'i2i' : 't2i'))
  if (!mode) throw new Error('即梦当前模型不支持此生图方式，请同步模型或重新选择')
  if (mode.maxReferences != null && files.length > mode.maxReferences) throw new Error('即梦此模型最多支持 ' + mode.maxReferences + ' 张参考图')
  const ratio = ratioFor(size, mode.ratios)
  const resolution = mode.resolutions.find(r => r.toUpperCase() === '2K') || mode.resolutions[0]
  if (!resolution) throw new Error('即梦未返回此模型的图片分辨率')
  const accountId = await getJimengPersonalSpaceAccountId()
  const profile = process.env.JIMENG_CLI_PROFILE?.trim() || 'drama-plus'
  const draft = await withRotatingVideoCanvas({
    provider: 'jimeng', scope: JSON.stringify(['image', profile, profileId, accountId]), title: '小李短剧 · 生图',
    create: async ({ id, title, markDispatched }) => {
      markDispatched()
      return (await createJimengCanvas(title, id)).projectId
    },
  }, async (projectId, markUsed) => {
    const references: string[] = []
    for (const file of files) references.push(await uploadJimengReference(projectId, file, 'image'))
    const boundPrompt = bindJimengPrompt(input.prompt, references.map(resourceId => ({ kind: 'image', resourceId })))
    const prompt = ensureJimengReferencePlaceholders(boundPrompt, references)
    markUsed()
    return createJimengImageDraft({ projectId, model, prompt, ratio, resolution, references }, accountId)
  })
  const task = { provider, profileId, projectId: draft.projectId, taskId: draft.submitId }
  try { await runJimengVideo(draft, () => controls.remember(task), true) }
  catch (error) {
    if (!(error instanceof JimengCliError && error.possiblySubmitted)) throw error
  }
  return pollCanvasImage(task, controls.canceled)
}

type LibImageSchema = { properties?: {
  ratio?: { enum?: (string | { value: string })[] }
  modeType?: { items?: { image2image?: [number, number] } }
} }
async function libtv(input: Request, files: string[], controls: Controls) {
  const { provider, profileId, model } = input
  const item = (await listCanvasImageModels('libtv', profileId)).find(m => m.id === model)
  if (!item) throw new Error('LibTV 模型不可用，请同步图片模型后再试')
  const details = await runLibTVCli(['model', item.id])
  if (details.modelKey !== model || details.modality !== 'image') throw new Error('LibTV 返回的模型与所选图片模型不一致')
  const props = (details.schema as LibImageSchema)?.properties
  const range = props?.modeType?.items?.image2image
  if (files.length && range && (files.length < range[0] || files.length > range[1])) throw new Error('该模型需要 ' + range.join('–') + ' 张参考图')
  const ratios = props?.ratio?.enum?.map(v => typeof v === 'string' ? v : v.value) ?? []
  const ratio = ratioFor(input.size, ratios)
  const mode = files.length ? 'image2image' : 'text2image'
  const node = await withLibTVGenerationCanvas((projectId, markUsed) => withLibTVCanvas(async () => {
    const name = '小李短剧-生图-' + randomUUID().slice(0, 8)
    const keys: string[] = []
    for (const [i, file] of files.entries()) {
      keys.push(returnedNode(await runLibTVCli(['upload', name + '-' + (i + 1), '--project', projectId, '--type', 'image', '--file', file])))
    }
    const boundPrompt = bindLibTVPrompt(input.prompt, keys.map(key => ({ kind: 'image', key })))
    const prompt = ensureLibTVReferencePlaceholders(boundPrompt, keys)
    markUsed()
    const nodeKey = returnedNode(await runLibTVCli([
      'node', 'create', name, '--project', projectId, '--type', 'image', '-s', 'model=' + item.name,
      '-s', 'modeType=' + mode, '-s', 'ratio=' + ratio, '-s', 'count=1',
      ...keys.flatMap(key => ['--left', key]), '--prompt=' + prompt,
    ]))
    return { projectId, nodeKey, profileId }
  }, undefined, projectId))
  const task = { provider, profileId, projectId: node.projectId, taskId: node.nodeKey }
  controls.remember(task)
  try {
    const imageUrl = await readLibTVImage(node, true)
    if (imageUrl) return { imageUrl }
  } catch (error) {
    if (!(error instanceof LibTVCliError) || error.terminal) throw error
  }
  return pollCanvasImage(task, controls.canceled)
}

export async function submitCanvasImage(input: Request, controls: Controls) {
  return inScratch(async directory => {
    const files: string[] = []
    for (const [i, source] of input.referenceImages.entries()) {
      files.push(await resolveReference({ kind: 'image', source }, directory, i))
    }
    if (controls.canceled()) return
    if (input.provider === 'jimeng-image') return withJimengAccount(input.profileId, () => jimeng(input, files, controls))
    return withLibTVAccount(input.profileId, () => withLibTVRunSlot(() => controls.canceled() ? Promise.resolve(undefined) : libtv(input, files, controls)))
  })
}

// 恢复只查询已记录的项目和提交编号，绝不再次运行节点。
export async function pollCanvasImage(task: CanvasImageTask, canceled: () => boolean): Promise<Result | undefined> {
  const { projectId, taskId, profileId } = task
  if (!projectId || !taskId || !profileId) throw new Error('原图片任务信息不完整')
  const deadline = Date.now() + 600_000
  return inScratch(async directory => {
    let errors = 0
    while (!canceled() && Date.now() < deadline) {
      try {
        if (task.provider === 'jimeng-image') {
          const file = path.join(directory, randomUUID() + '.png')
          const buffer = await withJimengAccount(profileId, () => inspectJimengImage(projectId, taskId, file))
          if (buffer) return { base64: buffer.toString('base64') }
        } else {
          const imageUrl = await withLibTVAccount(profileId, () => readLibTVImage({ projectId, nodeKey: taskId, profileId }))
          if (imageUrl) return { imageUrl }
        }
        errors = 0
      } catch (error) {
        if ((error instanceof JimengCliError && error.reason === 'image_failed') ||
            (error instanceof LibTVCliError && error.terminal)) throw error
        if (++errors >= 3) break
      }
      await delay(5000)
    }
    if (!canceled()) throw new CanvasImagePending('尚未取回图片，请稍后查询原任务，避免重复扣费')
  })
}
