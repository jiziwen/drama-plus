import { randomUUID } from 'node:crypto'
import { signJimengOpenApiRequest } from '../jimeng-openapi.js'
import { jimengAgentVideoModel } from '../jimeng-agent-video-models.js'
import type { AIConfig, ProviderRequest, VideoGenerationRecord, VideoGenResponse, VideoPollResponse, VideoProviderAdapter } from './types'

const ORIGIN = 'https://jimeng.jianying.com'

export class JimengAgentResponseError extends Error {}

function credentials(config: AIConfig) {
  let value: any
  try { value = JSON.parse(config.apiKey) } catch { throw new Error('请配置即梦 OpenAPI Access Key 和 Secret Key') }
  if (typeof value?.accessKey !== 'string' || !value.accessKey.trim() || typeof value?.secretKey !== 'string' || !value.secretKey.trim()) {
    throw new Error('请配置即梦 OpenAPI Access Key 和 Secret Key')
  }
  return { accessKey: value.accessKey.trim(), secretKey: value.secretKey.trim() }
}

function request(config: AIConfig, path: string, body: unknown): ProviderRequest {
  const url = new URL(path, ORIGIN)
  const headers = signJimengOpenApiRequest({ method: 'POST', url, body: JSON.stringify(body), credentials: credentials(config),
    timestamp: String(Math.floor(Date.now() / 1000)), nonce: randomUUID() })
  return { url: url.href, method: 'POST', headers, body }
}

function urls(raw?: string | null): string[] {
  if (!raw) return []
  let value: unknown
  try { value = JSON.parse(raw) } catch { throw new Error('即梦参考素材格式无效') }
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) throw new Error('即梦参考素材格式无效')
  return value.map(item => item.trim())
}

function validateUrl(value: string) {
  if (/^asset:\/\/[A-Za-z0-9][A-Za-z0-9._/-]*$/u.test(value)) return
  let url: URL
  try { url = new URL(value) } catch { throw new Error('即梦参考素材需要公网 HTTP(S) 地址或 asset:// 素材 ID') }
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
      host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host === '::1' || host === '::' ||
      /^f[cd][0-9a-f]{0,2}:/iu.test(host) || /^fe[89ab][0-9a-f]:/iu.test(host) ||
      /^(?:127|10|0)\./u.test(host) || /^192\.168\./u.test(host) || /^169\.254\./u.test(host) || /^172\.(?:1[6-9]|2\d|3[01])\./u.test(host)) {
    throw new Error('即梦参考素材需要公网 HTTP(S) 地址或 asset:// 素材 ID')
  }
}

function envelope(result: any) {
  if (String(result?.code) !== '0') {
    throw new JimengAgentResponseError(`即梦 OpenAPI 请求失败：${typeof result?.message === 'string' ? result.message : '未知错误'}${result?.code != null ? `（${String(result.code)}）` : ''}`)
  }
  if (!result.data || typeof result.data !== 'object') throw new Error('即梦 OpenAPI 未返回任务数据')
  return result.data
}

export class JimengAgentVideoAdapter implements VideoProviderAdapter {
  provider = 'jimeng-agent'

  buildGenerateRequest(config: AIConfig, record: VideoGenerationRecord): ProviderRequest {
    const model = (record.model || config.model || '').trim()
    const spec = jimengAgentVideoModel(model)
    if (!spec) throw new Error('请选择即梦 OpenAPI 支持的 Seedance 模型')
    const prompt = (record.prompt || '').trim()
    if (!prompt) throw new Error('即梦视频生成需要提示词')
    if (record.referenceFileUrl || record.referenceLinkUrl || record.seed != null || record.promptExtend != null || record.watermark != null) {
      throw new Error('即梦 OpenAPI 不支持文件链接、随机种子、提示词扩展或水印参数')
    }
    const images = urls(record.referenceImageUrls)
    const videos = urls(record.referenceVideoUrls)
    const audios = urls(record.referenceAudioUrls)
    const first = record.firstFrameUrl?.trim()
    const last = record.lastFrameUrl?.trim()
    if (last && !first) throw new Error('尾帧需要搭配首帧')
    if (first && (images.length || videos.length || audios.length || record.imageUrl)) throw new Error('首尾帧模式不能与参考素材同时使用')
    if (record.imageUrl && images.length) throw new Error('单张图片与参考图片不能同时使用')
    if (!first && record.imageUrl) images.push(record.imageUrl.trim())
    if (first) images.push(first, ...(last ? [last] : []))
    if (images.length > spec.images || videos.length > spec.videos || audios.length > spec.audios) {
      throw new Error(`即梦参考素材超限：图片≤${spec.images}、视频≤${spec.videos}、音频≤${spec.audios}`)
    }
    for (const value of [...images, ...videos, ...audios]) validateUrl(value)
    const duration = record.duration ?? 5
    if (!Number.isInteger(duration) || (duration !== -1 && (duration < 4 || duration > spec.maxDuration))) {
      throw new Error(`即梦视频时长须为 4–${spec.maxDuration} 秒，或 -1 自动选择`)
    }
    const ratio = record.aspectRatio || 'adaptive'
    if (!['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'].includes(ratio)) throw new Error('即梦视频画幅无效')
    const resolution = (record.resolution || '720P').toUpperCase()
    if (!spec.resolutions.includes(resolution)) throw new Error(`所选模型支持 ${spec.resolutions.join('、')}`)
    const input = { prompt, model, duration, ratio, resolution, generate_type: first ? 'first_last_frame' : 'reference',
      generate_audio: record.generateAudio !== 0 && record.generateAudio !== false,
      ...(images.length && { image_url_list: images }), ...(videos.length && { video_url_list: videos }),
      ...(audios.length && { audio_url_list: audios }) }
    return request(config, '/agent_openapi/v1/video/submit', { capability_key: 'direct_model', action_key: 'generate_video', run_id: randomUUID(), input })
  }

  parseGenerateResponse(result: any): VideoGenResponse {
    const data = envelope(result)
    const taskId = typeof data.task_id === 'string' && data.task_id.trim() ? data.task_id.trim()
      : typeof data.run_id === 'string' && data.run_id.trim() ? `run:${data.run_id.trim()}` : ''
    if (!taskId) throw new Error('No task_id in Jimeng OpenAPI response')
    return { isAsync: true, taskId }
  }

  buildPollRequest(config: AIConfig, taskId: string): ProviderRequest {
    if (!taskId?.trim()) throw new Error('即梦视频任务编号无效')
    return request(config, '/agent_openapi/v1/video/query', taskId.startsWith('run:') ? { run_id: taskId.slice(4) } : { task_id: taskId })
  }

  parsePollResponse(result: any): VideoPollResponse {
    const data = envelope(result)
    const status = String(data.status || '').toUpperCase()
    if (status === 'SUCCESS') {
      const videoUrl = this.extractVideoUrl(result)
      if (!videoUrl) throw new Error('即梦已完成但未返回视频地址')
      const duration = Number(data.video_artifact?.duration)
      return { status: 'completed', videoUrl, ...(Number.isFinite(duration) && duration > 0 && { duration }) }
    }
    if (['FAILED', 'CANCELED', 'EXPIRED'].includes(status)) return { status: 'failed',
      error: `即梦视频生成失败：${typeof data.err_msg === 'string' ? data.err_msg : status}${data.err_code ? `（${String(data.err_code)}）` : ''}` }
    if (['CREATED', 'QUEUED'].includes(status)) return { status: 'pending' }
    if (status === 'RUNNING') return { status: 'processing' }
    throw new Error('即梦返回了无法识别的视频任务状态')
  }

  extractVideoUrl(result: any): string | null {
    const url = result?.data?.video_artifact?.url
    return typeof url === 'string' && /^https?:\/\//i.test(url) ? url : null
  }
}
