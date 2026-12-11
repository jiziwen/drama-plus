// Updream uses these numeric user levels in personal workspaces.
const tiers = ['Origin', 'Pro', 'Max', 'Ultra']

export function updreamModelTierError(userLevel: unknown, minTier: unknown, model: string): string | undefined {
  if (typeof userLevel !== 'number' || !Number.isInteger(userLevel) || userLevel < 0 || typeof minTier !== 'string') return
  const requiredLevel = tiers.findIndex(tier => tier.toLowerCase() === minTier)
  if (userLevel < requiredLevel) {
    return `Updream 模型 ${model} 需要 ${tiers[requiredLevel]} 或更高档会员，当前 API Key 对应 ${tiers[userLevel]} 账号`
  }
}

export function updreamPermissionMessage(backendCode: unknown): string | undefined {
  switch (backendCode) {
    case 'MODEL_LEVEL_INSUFFICIENT':
      return 'Updream 当前账号的会员等级不足，无法使用所选模型'
    case 'API_KEY_NOT_ALLOWED':
      return 'Updream 不允许使用 API Key 执行此操作'
  }
}
