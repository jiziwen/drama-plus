import type { VideoCliAccountEntry, VideoCliAccountProvider } from './video-cli-accounts.js'

export type ChannelConfig = { id: number; name: string | null; accountId: string | null; isActive: boolean | null; visible: boolean }

/** 已绑定账号只允许使用自己的配置。可见的独立账号可以借用同平台的模型设置，登录身份始终来自所选账号。 */
export function voiceChannelsForProvider(provider: VideoCliAccountProvider, accounts: VideoCliAccountEntry[], configs: ChannelConfig[]) {
  const fallback = configs.find(c => c.visible && c.isActive)
  const platform = provider === 'jimeng' ? '即梦积分' : 'LibTV'
  return accounts.flatMap((account, i) => {
    const bound = configs.find(c => (c.accountId || 'default') === account.id)
    if (bound && !bound.visible) return []
    const config = bound ?? fallback
    const title = bound?.name?.trim()
    const suffix = title && title !== platform && title !== account.name ? ' · ' + title : ''
    return [{
      provider, accountId: account.id, configId: config?.id ?? 0,
      label: `${platform} ${i + 1} · ${account.name}${suffix}`,
      disabledReason: !config ? '未配置视频服务' : !config.isActive ? '服务已停用' : '',
    }]
  })
}
