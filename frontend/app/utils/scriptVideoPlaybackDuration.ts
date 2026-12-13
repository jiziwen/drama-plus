import type { PlaybackDuration } from '../../../backend/src/services/script-video-playback-duration'

export type ProjectPlaybackDuration = PlaybackDuration & { estimatedSeconds?: number }

function hoursLabel(seconds: number) {
  const hours = seconds / 3600
  return hours > 0 && hours < 0.01 ? '<0.01' : hours.toFixed(2)
}

function preciseDuration(seconds: number) {
  const whole = Math.round(seconds)
  return `${Math.floor(whole / 3600)} 小时 ${Math.floor(whole / 60) % 60} 分 ${whole % 60} 秒`
}

export function playbackDurationLabel(stats: ProjectPlaybackDuration) {
  const { measured, pending, unavailable, seconds } = stats
  const total = measured + pending + unavailable
  const estimate = stats.estimatedSeconds
  const prefix = estimate === undefined ? '' : `预计 ${hoursLabel(estimate)}`
  const detail = estimate === undefined ? '' : `全项目分镜预计 ${preciseDuration(estimate)}。\n`
  if (pending) return {
    short: prefix ? `${prefix} 小时 · 实际统计中` : '出片统计中…',
    detail: detail + `正在读取视频时长，已检查 ${total - pending}/${total} 段`,
  }
  if (unavailable && !measured) return {
    short: prefix ? `${prefix} 小时 · 实际待读取` : '时长待读取',
    detail: detail + `${unavailable} 段视频无法读取，暂时无法统计时长`,
  }
  return {
    short: `${prefix ? prefix + ' · 实际' : '已出片'} ${hoursLabel(seconds)} 小时${unavailable ? ' *' : ''}`,
    detail: detail + (!total ? '当前项目暂无已选用的成片'
      : `实际已出片 ${preciseDuration(seconds)}，共计 ${measured} 段` +
        (unavailable ? `，另有 ${unavailable} 段无法读取，未计入` : '，仅计当前选用版本')),
  }
}
