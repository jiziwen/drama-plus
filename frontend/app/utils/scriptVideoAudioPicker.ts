import type { ProjectAudioItem } from '../../../backend/src/services/script-video-cross-project-audio'

export type { ProjectAudioItem }
export type PickedAudio = { file: File } | { audio: ProjectAudioItem['audio'] }
export const audioKinds = { character: '角色', creature: '生物', audio: '独立音频' }

export function referenceAudioError(file: Pick<File, 'name' | 'size'>) {
  return /\.(?:mp3|wav)$/iu.test(file.name) && file.size > 0 && file.size <= 15 * 1024 * 1024
    ? '' : '请选择不超过 15 MB 的 MP3 或 WAV 音频'
}

export function filterProjectAudio(items: readonly ProjectAudioItem[], projectId: string, query: string, kind: string) {
  const words = query.normalize('NFKC').toLowerCase().split(/\s+/u).filter(Boolean)
  const seen = new Set<string>()
  return items.filter(item => {
    if (projectId && item.projectId !== projectId || kind && item.kind !== kind) return false
    const text = [item.name, item.projectTitle, item.audio.name].join(' ').normalize('NFKC').toLowerCase()
    if (!words.every(word => text.includes(word))) return false
    // 同一造型组通常共用一个文件。先搜索再去重，仍可通过任意造型名查找。
    const key = item.projectId + ':' + item.audio.url
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
