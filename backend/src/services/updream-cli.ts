import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, constants, statSync } from 'node:fs'
import path from 'node:path'
import { updreamModelTierError, updreamPermissionMessage } from './updream-access.js'
import { updreamVideoModel } from './updream-video-models.js'
import { isUpdreamProjectId } from './updream-project-settings.js'
import { ConcurrencyLimiter } from './video-cli-resilience.js'
import { isPublicReferenceHost, publicHttpsUrl, referenceFormats, resolveLocalReference, storedReference,
  type ReferenceKind } from './updream-reference-media.js'

export class UpdreamCliError extends Error {
  constructor(message: string, readonly code: string) {
    super(message)
    this.name = 'UpdreamCliError'
  }
}

export interface UpdreamVideoInput {
  prompt: string
  duration?: number
  resolution?: string
  aspectRatio?: string
  referenceMode?: string
  imageUrl?: string | null
  firstFrameUrl?: string | null
  lastFrameUrl?: string | null
  referenceImageUrls?: readonly string[] | null
  referenceAudioUrls?: readonly string[] | null
  referenceVideoUrls?: readonly string[] | null
  referenceFileUrl?: string | null
  referenceLinkUrl?: string | null
  scriptVideoVoice?: unknown
}

type ValidatedUpdreamVideo = {
  prompt: string
  duration?: number
  resolution?: string
  aspectRatio?: string
  firstFrameUrl?: string
  generateType?: 't2v' | 'i2v' | 'ref2v'
  referenceImageUrls?: string[]
  referenceVideoUrls?: string[]
  referenceAudioUrls?: string[]
}

export type PreparedUpdreamVideo = ValidatedUpdreamVideo & { project: string; model: string }

type CliObject = Record<string, unknown>
type VideoStatus = { state: 'pending' } | { state: 'completed'; url: string } | { state: 'failed'; message: string }

const safeId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u
const safeModel = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,159}$/u
const referenceUploads = new ConcurrencyLimiter(4)
const officialBaseUrl = 'https://www.updream.cn/api'
const cliEnvironment = [
  'HOME', 'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'PATH', 'SystemRoot', 'WINDIR', 'APPDATA', 'LOCALAPPDATA',
  'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY',
  'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'UPDREAM_API_KEY', 'UPDREAM_BASE_URL', 'UPDREAM_PROJECT',
]
const cliErrors = new Map<string, string>([
  ['INVALID_ARGUMENT', 'Updream 不接受当前模型或生成参数，请检查配置'],
  ['AUTH_INVALID', 'Updream API Key 无效或未配置，请检查当前密钥或本机 CLI 登录'],
  ['UPGRADE_REQUIRED', '请更新本机 Updream 官方 CLI'],
  ['PERMISSION_DENIED', 'Updream 当前密钥没有所选项目或模型的权限'],
  ['WORKSPACE_MISMATCH', '当前 Updream 密钥无法访问所选项目，请在「设置 → AI 服务」重新选择项目'],
  ['NOT_FOUND', 'Updream 未找到指定的项目、模型或任务'],
  ['INSUFFICIENT_CREDIT', 'Updream 积分不足'],
  ['CONFLICT', 'Updream 幂等键对应的生成参数已变更'],
  ['NETWORK_ERROR', 'Updream 网络请求失败'],
  ['UPSTREAM_ERROR', 'Updream 服务暂时无法返回结果'],
  ['INTERRUPTED', 'Updream CLI 调用中断'],
  ['TASK_TIMEOUT', '等待 Updream 响应超时'],
])

function supportsCli() {
  return process.platform === 'darwin' || process.platform === 'win32'
}

function isExecutable(filename: string): boolean {
  if (!path.isAbsolute(filename)) return false
  try {
    if (!statSync(filename).isFile()) return false
    accessSync(filename, constants.X_OK)
    return true
  } catch { return false }
}

function findUpdreamExecutable(): string | undefined {
  const configured = process.env.UPDREAM_CLI_PATH?.trim()
  if (configured) return isExecutable(configured) ? configured : undefined
  const name = process.platform === 'win32' ? 'updream.exe' : 'updream'
  for (const entry of (process.env.PATH ?? '').split(path.delimiter)) {
    const directory = entry.replace(/^"|"$/gu, '')
    if (path.isAbsolute(directory)) {
      const candidate = path.join(directory, name)
      if (isExecutable(candidate)) return candidate
    }
  }
}

export function updreamAvailable(): boolean {
  return supportsCli() && !!findUpdreamExecutable()
}

function selectedProject(projectId?: string | null): string | undefined {
  return projectId?.trim() || process.env.UPDREAM_PROJECT?.trim() || undefined
}

export function resolveUpdreamProject(projectId?: string | null): string {
  const project = selectedProject(projectId)
  if (!project) {
    throw new UpdreamCliError('请在「设置 → AI 服务」中为 Updream 选择项目并保存', 'UPDREAM_PROJECT_REQUIRED')
  }
  return checkedProject(project)
}

function checkedProject(project: string) {
  if (!isUpdreamProjectId(project)) {
    throw new UpdreamCliError('Updream 项目 ID 无效', 'INVALID_ARGUMENT')
  }
  return project
}

function cliRuntime(apiKey?: string) {
  if (!supportsCli()) throw new UpdreamCliError('Updream 官方 CLI 当前支持 macOS 和 Windows', 'UPDREAM_UNAVAILABLE')
  const configured = process.env.UPDREAM_CLI_PATH?.trim()
  if (configured && !path.isAbsolute(configured)) {
    throw new UpdreamCliError('UPDREAM_CLI_PATH 必须是 Updream 官方 CLI 的绝对路径', 'UPDREAM_UNAVAILABLE')
  }
  const executable = findUpdreamExecutable()
  if (!executable) throw new UpdreamCliError('本机未找到可执行的 Updream 官方 CLI，请检查安装路径', 'UPDREAM_UNAVAILABLE')
  const env: NodeJS.ProcessEnv = {}
  for (const key of cliEnvironment) {
    if (process.env[key] !== undefined) env[key] = process.env[key]
  }
  const accountKey = apiKey?.trim()
  if (accountKey) {
    if (!/^sk-[^\s\u0000-\u001f\u007f]+$/u.test(accountKey)) throw new UpdreamCliError(cliErrors.get('AUTH_INVALID')!, 'AUTH_INVALID')
    env.UPDREAM_API_KEY = accountKey
    env.UPDREAM_BASE_URL = officialBaseUrl
  }
  return { executable, env }
}

function object(value: unknown): CliObject | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as CliObject
}

function envelope(stdout: string) {
  try {
    const value = object(JSON.parse(stdout))
    if (value?.schema === 'updream.cli/v1') return value
  } catch { /* Updream v0.2.0 writes a single JSON envelope to stdout. */ }
}

function invalidResponse() {
  return new UpdreamCliError('Updream CLI 未返回可确认的结果', 'UPDREAM_INVALID_RESPONSE')
}

function runUpdreamCli(args: string[], { project, timeout = 20_000, signal, apiKey }: {
  project?: string; timeout?: number; signal?: AbortSignal; apiKey?: string
} = {}): Promise<CliObject> {
  const { executable, env } = cliRuntime(apiKey)
  const command = project === undefined ? args : ['--project', checkedProject(project), ...args]
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new UpdreamCliError(cliErrors.get('INTERRUPTED')!, 'INTERRUPTED'))
    const child = execFile(executable, command, {
      env, signal, timeout, windowsHide: true, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGKILL',
    }, (error, stdout) => {
      // Child process errors, raw envelopes and stderr can contain credentials and prompts.
      if (signal?.aborted || error?.name === 'AbortError') {
        return reject(new UpdreamCliError(cliErrors.get('INTERRUPTED')!, 'INTERRUPTED'))
      }
      const output = envelope(stdout)
      const data = object(output?.data)
      if (!error && output?.ok === true && data) return resolve(data)
      const failure = object(output?.error)
      const code = failure?.code
      if (output?.ok === false && typeof code === 'string' && cliErrors.has(code)) {
        const permission = code === 'PERMISSION_DENIED'
          ? updreamPermissionMessage(object(failure?.details)?.backend_code) : undefined
        return reject(new UpdreamCliError(permission ?? cliErrors.get(code)!, code))
      }
      if (error?.code === 'ENOENT' || error?.code === 'EACCES') {
        return reject(new UpdreamCliError('本机未找到可执行的 Updream 官方 CLI，请检查安装路径', 'UPDREAM_UNAVAILABLE'))
      }
      if (error?.killed) return reject(new UpdreamCliError(cliErrors.get('TASK_TIMEOUT')!, 'TASK_TIMEOUT'))
      reject(invalidResponse())
    })
    child.stdin?.end()
  })
}

function checkedModel(model: string) {
  const result = model.trim()
  if (!safeModel.test(result)) throw new UpdreamCliError('请填写 Updream 官方视频模型 ID', 'INVALID_ARGUMENT')
  return result
}

export async function checkUpdreamConnection(model?: string, apiKey?: string, projectId?: string | null): Promise<void> {
  const project = selectedProject(projectId)
  const selected = model === undefined ? undefined : checkedModel(model)
  const options = { project, apiKey }
  const auth = await runUpdreamCli(['auth', 'status'], options)
  if (project) await runUpdreamCli(['project', 'get', project], options)
  if (selected) checkModelTier(auth, await runUpdreamCli(['model', 'get', selected, '--type', 'video'], options), selected)
}

function checkModelTier(auth: CliObject, details: CliObject, model: string) {
  const message = updreamModelTierError(object(auth.user)?.user_level, object(details.model)?.min_tier, model)
  if (message) throw new UpdreamCliError(message, 'MODEL_LEVEL_INSUFFICIENT')
}

export async function assertUpdreamVideoModelAccess(model: string, apiKey?: string): Promise<void> {
  const selected = checkedModel(model)
  const [auth, details] = await Promise.all([
    runUpdreamCli(['auth', 'status'], { apiKey }),
    runUpdreamCli(['model', 'get', selected, '--type', 'video'], { apiKey }),
  ])
  checkModelTier(auth, details, selected)
}

export async function listUpdreamProjects(apiKey?: string, search?: string): Promise<{ id: string; name: string }[]> {
  const projects = new Map<string, { id: string; name: string }>()
  const query = search?.trim()
  if (query && /[\u0000-\u001f\u007f]/u.test(query)) throw new UpdreamCliError('Updream 项目搜索名称无效', 'INVALID_ARGUMENT')
  for (let page = 1; ; page++) {
    const args = ['project', 'list', '--page', String(page), '--size', '100']
    if (query) args.push(`--search=${query}`)
    const result = await runUpdreamCli(args, { apiKey })
    const { projects: rows, total, size } = result
    if (!Array.isArray(rows) || result.page !== page || typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
        typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > 100) throw invalidResponse()
    for (const row of rows) {
      const project = object(row)
      if (!project || !isUpdreamProjectId(project.project_id) || typeof project.name !== 'string') throw invalidResponse()
      const id = project.project_id
      if (!projects.has(id)) projects.set(id, { id, name: project.name.trim() || id })
    }
    if (!rows.length || page * size >= total) return [...projects.values()]
  }
}

export async function createUpdreamProject(name: string, apiKey?: string): Promise<{ id: string; name: string }> {
  const title = name.trim()
  if (!title || /[\u0000-\u001f\u007f]/u.test(title)) throw new UpdreamCliError('Updream 项目名称无效', 'INVALID_ARGUMENT')
  // Do not change the CLI's current project or retry a write whose result is uncertain.
  const result = await runUpdreamCli(['project', 'create', `--name=${title}`], { apiKey, timeout: 60_000 })
  const payload = object(result.data)
  const created = [result, object(result.project), payload, object(payload?.project)]
    .find(project => isUpdreamProjectId(project?.project_id))
  const id = created?.project_id
  if (!isUpdreamProjectId(id)) throw invalidResponse()
  const createdName = typeof created?.name === 'string' ? created.name.trim() : ''
  return { id, name: createdName || title }
}

export async function listUpdreamVideoModels(apiKey?: string): Promise<{ id: string; name: string }[]> {
  const result = await runUpdreamCli(['model', 'list', '--type', 'video'], { apiKey })
  // CLI 0.2.0 wraps the upstream model payload with its own type and JSON envelope.
  const payload = object(result.data)
  const video = payload?.video ?? result.video
  const list = [result.data, payload?.models, video, object(video)?.models, result.models].find(Array.isArray)
  if (!list) throw invalidResponse()
  const models = new Map<string, { id: string; name: string }>()
  for (const row of list) {
    const item = object(row)
    if (!item || typeof item.value !== 'string' || !safeModel.test(item.value) || models.has(item.value)) continue
    const label = typeof item.label === 'string' ? item.label.trim()
      : typeof item.name === 'string' ? item.name.trim() : ''
    models.set(item.value, { id: item.value, name: label || item.value })
  }
  if (list.length && !models.size) throw invalidResponse()
  return [...models.values()]
}

function checkedUrl(value: string, kind: ReferenceKind, firstFrame = false) {
  if (storedReference(value, kind) || publicHttpsUrl(value)) return value
  const { label, names } = referenceFormats[kind]
  throw new UpdreamCliError(`Updream ${firstFrame ? '首帧' : `参考${label}`}需为本地 ${names} ${label}或公网 HTTPS ${label}链接`, 'INVALID_ARGUMENT')
}

function referenceUrls(values: readonly (string | null | undefined)[]) {
  return values.flatMap(value => value?.trim() ? [value.trim().replace(/^\/static\//u, 'static/')] : [])
}

export function validateUpdreamVideo(input: UpdreamVideoInput, model?: string): ValidatedUpdreamVideo {
  const capabilities = model ? updreamVideoModel(model) : undefined
  const prompt = input.prompt.trim()
  if (!prompt || prompt.includes('\0')) throw new UpdreamCliError('请填写有效的 Updream 视频提示词', 'INVALID_ARGUMENT')
  // A Windows child-process command line has a 32,767-character limit, including arguments.
  if (prompt.length > (capabilities?.maxPromptLength ?? 12_000)) throw new UpdreamCliError('Updream 视频提示词过长，请缩短后重试', 'INVALID_ARGUMENT')
  const { duration } = input
  if (duration !== undefined && (!Number.isFinite(duration) || duration <= 0)) {
    throw new UpdreamCliError('Updream 视频时长必须为正数', 'INVALID_ARGUMENT')
  }
  let resolution = input.resolution?.trim() || undefined
  let aspectRatio = input.aspectRatio?.trim() || undefined
  const frames = [...new Set(referenceUrls([input.imageUrl, input.firstFrameUrl]))]
  const images = referenceUrls(input.referenceImageUrls ?? [])
  const videos = referenceUrls(input.referenceVideoUrls ?? [])
  const audios = referenceUrls(input.referenceAudioUrls ?? [])
  if (capabilities) {
    if (images.length !== (input.referenceImageUrls?.length ?? 0) || videos.length !== (input.referenceVideoUrls?.length ?? 0) ||
        audios.length !== (input.referenceAudioUrls?.length ?? 0)) {
      throw new UpdreamCliError('Updream 参考素材缺少文件地址，请重新选择素材', 'INVALID_ARGUMENT')
    }
    if (duration !== undefined && (!Number.isInteger(duration) || duration < capabilities.minDuration || duration > capabilities.maxDuration)) {
      throw new UpdreamCliError(`Updream 所选模型支持 ${capabilities.minDuration}–${capabilities.maxDuration} 秒的视频`, 'INVALID_ARGUMENT')
    }
    resolution = resolution?.toLowerCase()
    aspectRatio = aspectRatio?.toLowerCase()
    if (resolution && !capabilities.resolutions.some(value => value.toLowerCase() === resolution)) {
      throw new UpdreamCliError(`Updream 所选模型支持 ${capabilities.resolutions.join('、')} 分辨率`, 'INVALID_ARGUMENT')
    }
    if (aspectRatio && !capabilities.ratios.includes(aspectRatio)) throw new UpdreamCliError('Updream 所选模型不支持此画幅', 'INVALID_ARGUMENT')
    if (input.lastFrameUrl || input.referenceFileUrl || input.referenceLinkUrl || input.scriptVideoVoice) {
      throw new UpdreamCliError('Updream 目前不支持尾帧、文件、额外链接或独立配音任务', 'INVALID_ARGUMENT')
    }
    const count = images.length + videos.length + audios.length
    if (frames.length > 1 || (frames.length && count)) {
      throw new UpdreamCliError('Updream 首帧模式只能使用一张首帧，不能与多参素材混用', 'INVALID_ARGUMENT')
    }
    if (images.length > capabilities.maxImages || videos.length > capabilities.maxVideos || audios.length > capabilities.maxAudios) {
      throw new UpdreamCliError(`Updream 所选模型最多支持 ${capabilities.maxImages} 张参考图、${capabilities.maxVideos} 段参考视频和 ${capabilities.maxAudios} 段参考音频`, 'INVALID_ARGUMENT')
    }
    if (capabilities.maxTotalReferences !== null && count > capabilities.maxTotalReferences) {
      throw new UpdreamCliError(`Updream 所选模型最多支持 ${capabilities.maxTotalReferences} 个参考素材`, 'INVALID_ARGUMENT')
    }
    if (audios.length && !images.length && !videos.length) throw new UpdreamCliError('Updream 参考音频需同时搭配图片或视频', 'INVALID_ARGUMENT')
    return {
      prompt, duration, resolution, aspectRatio,
      generateType: count ? 'ref2v' : frames.length ? 'i2v' : 't2v',
      ...(frames.length && { firstFrameUrl: checkedUrl(frames[0], 'image', true) }),
      ...(images.length && { referenceImageUrls: images.map(url => checkedUrl(url, 'image')) }),
      ...(videos.length && { referenceVideoUrls: videos.map(url => checkedUrl(url, 'video')) }),
      ...(audios.length && { referenceAudioUrls: audios.map(url => checkedUrl(url, 'audio')) }),
    }
  }
  if (input.lastFrameUrl || input.referenceVideoUrls?.length || input.referenceAudioUrls?.length ||
      input.referenceFileUrl || input.referenceLinkUrl || input.scriptVideoVoice) {
    throw new UpdreamCliError('Updream 支持纯文本或单张首帧，不支持尾帧、参考视频、参考音频、文件或额外链接', 'INVALID_ARGUMENT')
  }
  const uniqueImages = [...new Set([...frames, ...images])]
  if (uniqueImages.length > 1 || (input.referenceImageUrls?.length ?? 0) > 1) {
    throw new UpdreamCliError('Updream 一次只接受一张首帧图片', 'INVALID_ARGUMENT')
  }
  if (resolution && !/^\d{2,4}(?:p|k|x\d{2,4})$/iu.test(resolution) && !/^\d[Kk]$/u.test(resolution)) {
    throw new UpdreamCliError('Updream 视频分辨率格式无效', 'INVALID_ARGUMENT')
  }
  if (aspectRatio && !/^[1-9]\d{0,2}:[1-9]\d{0,2}$/u.test(aspectRatio)) {
    throw new UpdreamCliError('Updream 视频画幅格式无效', 'INVALID_ARGUMENT')
  }
  const firstFrameUrl = uniqueImages.length ? checkedUrl(uniqueImages[0], 'image', true) : undefined
  return { prompt, duration, resolution, aspectRatio, firstFrameUrl }
}

async function localReferencePath(relative: string, kind: ReferenceKind, firstFrame = false) {
  const filename = await resolveLocalReference(relative, kind)
  if (filename) return filename
  const { label, names } = referenceFormats[kind]
  throw new UpdreamCliError(`Updream ${firstFrame ? '首帧' : `参考${label}`}文件无法读取，请重新上传 ${names} 文件`, 'INVALID_ARGUMENT')
}

async function assertPublicHost(source: { hostname: string }) {
  if (!await isPublicReferenceHost(source.hostname)) {
    throw new UpdreamCliError('Updream 素材链接必须指向可解析的公网 HTTPS 地址', 'INVALID_ARGUMENT')
  }
}

type InspectedReference = { url: string } | { filename: string; kind: ReferenceKind }

async function inspectReference(url: string, kind: ReferenceKind, firstFrame = false): Promise<InspectedReference> {
  const relative = storedReference(url, kind)
  if (relative) return { filename: await localReferencePath(relative, kind, firstFrame), kind }
  const source = publicHttpsUrl(url)
  if (!source) throw invalidResponse()
  await assertPublicHost(source)
  return { url: source.url }
}

export async function prepareUpdreamVideo(
  input: UpdreamVideoInput, model: string, signal?: AbortSignal, apiKey?: string, projectId?: string | null,
): Promise<PreparedUpdreamVideo> {
  cliRuntime(apiKey)
  const selected = checkedModel(model)
  const prepared = { ...validateUpdreamVideo(input, selected), project: resolveUpdreamProject(projectId), model: selected }
  if (signal?.aborted) throw new UpdreamCliError(cliErrors.get('INTERRUPTED')!, 'INTERRUPTED')
  const groups = [
    { kind: 'image', urls: prepared.firstFrameUrl ? [prepared.firstFrameUrl] : [], firstFrame: true },
    { kind: 'image', urls: prepared.referenceImageUrls ?? [] },
    { kind: 'video', urls: prepared.referenceVideoUrls ?? [] },
    { kind: 'audio', urls: prepared.referenceAudioUrls ?? [] },
  ] as const
  const inspected = await Promise.all(groups.map(group => Promise.all(group.urls.map(url =>
    inspectReference(url, group.kind, 'firstFrame' in group)))))
  // Validate all files and public addresses before uploading any file. Resolve in input order.
  const controller = new AbortController()
  const uploadSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
  function upload(reference: InspectedReference) {
    if ('url' in reference) return Promise.resolve(reference.url)
    const { filename, kind } = reference
    return referenceUploads.run(async () => {
      // The CLI rejects duplicate asset names in the same project folder.
      const name = `drama-plus-${randomUUID()}${path.extname(filename)}`
      const data = await runUpdreamCli(['asset', 'upload', filename, '--type', kind, '--name', name], {
        project: prepared.project, timeout: 120_000, signal: uploadSignal, apiKey,
      })
      const uploaded = publicHttpsUrl(object(data.asset)?.url)
      if (!uploaded) throw invalidResponse()
      return uploaded.url
    }, { signal: uploadSignal })
  }
  const uploads = inspected.map(group => group.map(upload))
  try {
    const [[firstFrameUrl], images, videos, audios] = await Promise.all(uploads.map(group => Promise.all(group)))
    if (signal?.aborted) throw new UpdreamCliError(cliErrors.get('INTERRUPTED')!, 'INTERRUPTED')
    return {
      ...prepared, firstFrameUrl,
      ...(images.length && { referenceImageUrls: images }),
      ...(videos.length && { referenceVideoUrls: videos }),
      ...(audios.length && { referenceAudioUrls: audios }),
    }
  } catch (error) {
    controller.abort()
    await Promise.allSettled(uploads.flat())
    throw error
  }
}

export async function submitUpdreamVideo(prepared: PreparedUpdreamVideo, idempotencyKey: string, apiKey?: string): Promise<string> {
  if (!safeId.test(idempotencyKey)) throw new UpdreamCliError('Updream 幂等键无效', 'INVALID_ARGUMENT')
  const args = ['generate', 'video', '--model', checkedModel(prepared.model), `--prompt=${prepared.prompt}`, '--idempotency-key', idempotencyKey]
  // Pure generation avoids creating extra canvas nodes when recovering an uncertain submission.
  const videos = prepared.referenceVideoUrls
  const useVideoList = prepared.model === 'sed2-5' || (videos?.length ?? 0) > 1
  for (const [key, value] of Object.entries({
    generate_type: prepared.generateType,
    image: prepared.firstFrameUrl,
    ref_images: prepared.referenceImageUrls,
    ref_video: useVideoList ? undefined : videos?.[0],
    ref_videos: useVideoList ? videos : undefined,
    audio_urls: prepared.referenceAudioUrls,
    duration: prepared.duration,
    resolution: prepared.resolution,
    aspect_ratio: prepared.aspectRatio,
  })) {
    // CLI 0.2.0 parses arrays and numbers, but forwards quoted strings with their quotes intact.
    if (value !== undefined) args.push('--param', `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
  }
  const data = await runUpdreamCli(args, { project: checkedProject(prepared.project), timeout: 60_000, apiKey })
  if (typeof data.task_id !== 'string' || !safeId.test(data.task_id)) throw invalidResponse()
  return data.task_id
}

export async function readUpdreamVideo(taskId: string, project: string, apiKey?: string): Promise<VideoStatus> {
  if (!safeId.test(taskId)) throw new UpdreamCliError('Updream 任务 ID 无效', 'INVALID_ARGUMENT')
  const data = await runUpdreamCli(['task', 'get', taskId], { project: checkedProject(project), apiKey })
  if (data.status === 'completed') {
    const result = Array.isArray(data.result_urls) && publicHttpsUrl(data.result_urls[0])
    if (!result) throw invalidResponse()
    await assertPublicHost(result)
    return { state: 'completed', url: result.url }
  }
  if (data.status === 'failed' || data.status === 'cancelled' || data.status === 'canceled') {
    return { state: 'failed', message: 'Updream 视频生成失败，请在 Updream 查询任务详情' }
  }
  if (typeof data.status === 'string' && ['pending', 'queued', 'processing', 'running', 'submitted'].includes(data.status)) {
    return { state: 'pending' }
  }
  throw invalidResponse()
}
