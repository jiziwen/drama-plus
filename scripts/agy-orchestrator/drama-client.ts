import { DramaClient, resolveAuthConfig } from '../../.agents/skills/video-gen-custody/scripts/lib/client.js'
import type { DramaImportPackResult, DramaProjectSummary } from './types.js'

export interface CreateProjectResponse {
  id: string
  title: string
  revision?: number
}

export function isLoopbackUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    const host = parsed.hostname.toLowerCase()
    return host === '127.0.0.1' || host === 'localhost' || host === '::1' || host === '[::1]'
  } catch {
    return false
  }
}

export class OrchestratorDramaClient {
  readonly baseUrl: string
  readonly raw: DramaClient

  constructor(baseUrl?: string) {
    const auth = resolveAuthConfig({ baseUrl: baseUrl || process.env.DRAMA_BASE_URL || 'http://127.0.0.1:5679' })
    this.baseUrl = auth.baseUrl
    this.raw = new DramaClient(auth)
  }

  async listProjects(): Promise<DramaProjectSummary[]> {
    return await this.raw.request<DramaProjectSummary[]>('GET', '/api/v1/script-video/projects')
  }

  async findProjectByTitle(title: string): Promise<DramaProjectSummary | undefined> {
    const all = await this.listProjects()
    return all.find(p => p.title === title)
  }

  async createProject(title: string, stylePreset?: Record<string, unknown>): Promise<CreateProjectResponse> {
    return await this.raw.request<CreateProjectResponse>('POST', '/api/v1/script-video/projects', {
      title,
      ...(stylePreset ? { stylePreset } : {}),
    })
  }

  async ensureProject(opts: {
    projectId?: string
    projectTitle?: string
    createIfMissing?: boolean
  }): Promise<{ id: string; title: string; created: boolean }> {
    if (opts.projectId) {
      const summary = await this.getProjectSummary(opts.projectId)
      return { id: summary.id, title: summary.title, created: false }
    }
    const targetTitle = opts.projectTitle?.trim()
    if (!targetTitle) {
      throw new Error('必须提供 projectId 或 projectTitle')
    }
    const existing = await this.findProjectByTitle(targetTitle)
    if (existing) {
      return { id: existing.id, title: existing.title, created: false }
    }
    if (!opts.createIfMissing) {
      throw new Error(`未找到线上项目「${targetTitle}」（如需自动创建请加 --create-project）`)
    }
    const created = await this.createProject(targetTitle)
    return { id: created.id, title: created.title || targetTitle, created: true }
  }

  async getProjectSummary(projectId: string): Promise<DramaProjectSummary> {
    return await this.raw.request<DramaProjectSummary>(
      'GET',
      `/api/v1/script-video/projects/${encodeURIComponent(projectId)}?view=summary`,
    )
  }

  async getEpisode(projectId: string, episodeId: string): Promise<Record<string, unknown>> {
    return await this.raw.request<Record<string, unknown>>(
      'GET',
      `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/episodes/${encodeURIComponent(episodeId)}`,
    )
  }

  async previewImportPack(
    projectId: string,
    pack: Record<string, unknown>,
    conflictPolicy: 'update' | 'skip' = 'update',
  ): Promise<Record<string, unknown>> {
    return await this.raw.request<Record<string, unknown>>(
      'POST',
      `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/import-pack/preview`,
      { pack, conflictPolicy, overwriteExistingMedia: false },
    )
  }

  /**
   * Direct JSON commit to shuiqing.tech — eliminates manual export/import clicks!
   */
  async importPackJson(
    projectId: string,
    pack: Record<string, unknown>,
    options?: { conflictPolicy?: 'update' | 'skip'; overwriteExistingMedia?: boolean },
  ): Promise<DramaImportPackResult> {
    return await this.raw.request<DramaImportPackResult>(
      'POST',
      `/api/v1/script-video/projects/${encodeURIComponent(projectId)}/import-pack`,
      {
        pack,
        conflictPolicy: options?.conflictPolicy ?? 'update',
        overwriteExistingMedia: options?.overwriteExistingMedia === true,
      },
    )
  }

  async findEpisodeByNumber(projectId: string, episodeNumber: number): Promise<{ id: string; title: string } | undefined> {
    const summary = await this.getProjectSummary(projectId)
    const found = (summary.episodes ?? []).find(e => (e.number ?? e.episodeNumber) === episodeNumber)
    return found ? { id: found.id, title: found.title } : undefined
  }

  /**
   * Read-only clone of assets (including real images & voice audios via ZIP) from an existing project
   * into a target project (e.g. sequel or trial sandbox). Never mutates the source project.
   */
  async seedAssetsFromProject(
    sourceProjectId: string,
    targetProjectId: string,
    episodeNumbers?: number[],
    sourceBaseUrl?: string,
  ): Promise<{ assetCount: number }> {
    const sourceClient = sourceBaseUrl && sourceBaseUrl !== this.baseUrl
      ? new OrchestratorDramaClient(sourceBaseUrl)
      : this
    const srcSummary = await sourceClient.getProjectSummary(sourceProjectId)
    const epIds = episodeNumbers?.length
      ? (srcSummary.episodes ?? [])
          .filter(e => episodeNumbers.includes(e.number ?? e.episodeNumber ?? -1))
          .map(e => e.id)
      : undefined

    const headers: Record<string, string> = {
      Origin: sourceClient.baseUrl,
      'X-Script-Video-Session': sourceClient.raw.auth.sessionId,
      'Content-Type': 'application/json',
    }
    if (sourceClient.raw.auth.cookie) headers.Cookie = sourceClient.raw.auth.cookie
    if (sourceClient.raw.auth.basicAuth) headers.Authorization = sourceClient.raw.auth.basicAuth

    const exportRes = await fetch(
      `${sourceClient.baseUrl}/api/v1/script-video/projects/${encodeURIComponent(sourceProjectId)}/export-pack`,
      {
        method: 'POST',
        headers,
        body: JSON.stringify({
          format: 'zip',
          ...(epIds?.length ? { episodeIds: epIds, includeAllAssets: false } : { includeAllAssets: true }),
        }),
        redirect: 'manual',
      },
    )
    if (!exportRes.ok) {
      throw new Error(`导出源项目资产包失败 (HTTP ${exportRes.status})`)
    }
    const zipBytes = Buffer.from(await exportRes.arrayBuffer())
    if (zipBytes.length === 0) return { assetCount: 0 }

    const form = new FormData()
    form.append('file', new Blob([zipBytes], { type: 'application/zip' }), 'seed-assets.zip')
    const targetSummary = await this.getProjectSummary(targetProjectId) as unknown as {
      assets?: Array<{ id: string; kind?: string; imageUrl?: string; voiceAudio?: unknown }>
    }
    for (const asset of targetSummary.assets ?? []) {
      if (!asset.imageUrl || (asset.kind === 'character' && !asset.voiceAudio)) {
        form.append('overwriteId', asset.id)
      }
    }

    const importHeaders: Record<string, string> = {
      Accept: 'application/json',
      Origin: this.baseUrl,
      'X-Script-Video-Session': this.raw.auth.sessionId,
    }
    if (this.raw.auth.cookie) importHeaders.Cookie = this.raw.auth.cookie
    if (this.raw.auth.basicAuth) importHeaders.Authorization = this.raw.auth.basicAuth

    const importRes = await fetch(
      `${this.baseUrl}/api/v1/script-video/projects/${encodeURIComponent(targetProjectId)}/import-asset-pack`,
      {
        method: 'POST',
        headers: importHeaders,
        body: form,
        redirect: 'manual',
      },
    )
    const text = await importRes.text()
    if (!importRes.ok) {
      throw new Error(`写入资产包失败 (HTTP ${importRes.status}): ${text.slice(0, 200)}`)
    }
    const afterSummary = await this.getProjectSummary(targetProjectId) as unknown as {
      assets?: Array<{ id: string }>
    }
    return { assetCount: afterSummary.assets?.length ?? 0 }
  }
}
