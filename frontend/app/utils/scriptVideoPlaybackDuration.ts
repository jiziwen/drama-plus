import type { PlaybackDuration } from '../../../backend/src/services/script-video-playback-duration'

export type { PlaybackDuration }

export function playbackDurationLabel(stats: PlaybackDuration) {
  const { measured, pending, unavailable, seconds } = stats
  const total = measured + pending + unavailable
  const hours = seconds / 3600
  const value = hours > 0 && hours < 0.01 ? '<0.01' : hours.toFixed(2)
  const whole = Math.round(seconds)
  const precise = `${Math.floor(whole / 3600)} 小时 ${Math.floor(whole / 60) % 60} 分 ${whole % 60} 秒`
  if (pending) return {
    short: '出片统计中…',
    detail: `正在读取视频时长，已检查 ${total - pending}/${total} 段`,
  }
  if (unavailable && !measured) return {
    short: '时长待读取',
    detail: `${unavailable} 段视频无法读取，暂时无法统计时长`,
  }
  return {
    short: `已出片 ${value} 小时${unavailable ? ' *' : ''}`,
    detail: !total ? '当前项目暂无已选用的成片'
      : `全项目已出片 ${precise}，共计 ${measured} 段` +
        (unavailable ? `，另有 ${unavailable} 段无法读取，未计入` : '，仅计当前选用版本'),
  }
}
