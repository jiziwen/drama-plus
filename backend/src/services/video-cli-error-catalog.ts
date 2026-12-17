export type VideoCliProvider = 'jimeng' | 'libtv'

const JIMENG_CODE_REASONS: Record<string, string> = {
  '2': '请求参数无效或当前即梦 CLI 版本不支持该命令',
  '3': '即梦账号登录态已失效，请重新授权',
  '1006': '即梦请求参数或画布资源校验未通过',
  '20001': '即梦请求参数校验失败，请检查提示词、时长、画幅或参考素材',
  '20002': '即梦画布或参考资源不存在，请重新提交',
  '20005': '即梦账号积分不足或会员权益受限，请检查账户余额',
  '20010': '即梦视频生成失败（上游渲染异常，非积分不足），请重试',
  '20011': '当前即梦账号会员等级暂不支持该模型或清晰度',
  '20020': '内容未通过即梦平台安全审核，请调整提示词或参考素材',
  '20021': '提示词未通过即梦内容安全审核，请修改后重试',
  '20022': '参考素材未通过即梦内容安全审核，请更换后重试',
  '20078': '当前账号所在区域暂未开放该即梦功能',
  '20089': '即梦生成或素材导入结果暂未确认，请先核对原任务，切勿重复扣费提交',
  '20115': '生成视频版权校验未通过（画面或音色可能涉及版权保护）',
  '20116': '生成视频未通过平台内容安全审核，请调整画面描述或素材',
  '20117': '参考人脸或人物形象未通过即梦合规审核',
  '20118': '生成视频涉嫌违规或敏感内容，已被平台拦截',
  '22001': '参考音频或生成音频未通过平台审核',
  '40003': '本地记录的原即梦账号或区域身份无法验证，已停止自动操作',
  '40008': '即梦服务端处理超时（请求较复杂或队列繁忙），请稍后重试',
  '40011': '等待即梦网页授权超时，请重新确认授权',
  '40012': '即梦服务端未返回确认回执（网络波动或响应超时），结果暂无法确认',
  '40014': '即梦本次授权链接已过期，请重新发起授权',
  '40016': '即梦当前账号或空间与原任务不一致，请切回原账号/空间后重试',
  '40018': '即梦积分授权未通过或账户积分不足，请检查账号积分和会员状态',
  '40020': '即梦本地工作文件正被另一任务占用，请稍后重试',
  '40022': '当前环境不支持即梦渲染导出，请前往即梦画布手动操作',
  '429': '即梦请求过于频繁或并发额度已满，请稍后重试',
  '500': '即梦服务端内部异常，请稍后重试',
  '502': '即梦服务网关异常，请稍后重试',
  '503': '即梦服务当前繁忙或维护中，请稍后重试',
  '504': '即梦服务端响应超时，请稍后重试',
}

const JIMENG_REASON_MAP: Record<string, string> = {
  auth_required: '即梦账号尚未授权或登录态已失效，请重新授权',
  insufficient_credits: '即梦账号积分不足，请检查余额后重试',
  vip_membership_required: '当前即梦账号缺少使用该模型所需的会员权益',
  account_changed: '即梦授权账号已变更，请确认当前账号后重试',
  dns_resolution_failed: '服务端 DNS 解析即梦域名失败，请检查服务器网络配置',
  network_permission_denied: '服务端缺少访问即梦的网络权限',
  network_timeout: '连接即梦服务端超时，请稍后重试',
  credential_store_permission_denied: '服务端即梦凭据目录缺少读写权限',
  credential_store_unavailable: '服务端即梦凭据存储不可用，请检查运行环境',
  credential_store_corrupt: '服务端即梦本地凭据已损坏，请检查并重新授权',
  rate_limited: '即梦请求过于频繁或并发已满，请稍后重试',
  too_many_requests: '即梦请求过于频繁或并发已满，请稍后重试',
  content_moderation: '内容未通过即梦平台安全审核，请调整提示词或参考素材',
  safety_rejected: '内容未通过即梦平台安全审核，请调整提示词或参考素材',
  risk_rejected: '请求触发即梦风控拦截，请检查账号状态或内容后重试',
  timeout: '等待即梦官方 CLI 响应超时（网络波动或服务端繁忙），请稍后重试',
  unavailable: '当前服务环境无法运行即梦官方画布 CLI，请检查安装与执行权限',
}

const LIBTV_CODE_REASONS: Record<string, string> = {
  '400': 'LibTV 请求参数无效，请检查提示词、时长、画幅或参考素材',
  '401': 'LibTV 登录态已失效，请在「设置 → AI 服务」重新授权',
  '403': '当前 LibTV 账号无权访问目标画布或缺少对应模型权限',
  '404': 'LibTV 目标画布或原任务节点不存在',
  '408': 'LibTV 服务端请求超时，请稍后重试',
  '422': 'LibTV 参数或参考素材不符合模型限制（如时长、格式或数量约束）',
  '429': 'LibTV 账号并发额度已满或请求过于频繁，请等当前任务完成后重试',
  '500': 'LibTV 服务端内部异常，请稍后重试',
  '502': 'LibTV 服务网关异常，请稍后重试',
  '503': 'LibTV 服务当前繁忙或排队拥堵，请稍后重试',
  '504': 'LibTV 服务端响应超时，请稍后重试',
  '10001': 'LibTV 账号积分或算力余额不足，请检查账户余额',
  '10002': 'LibTV 账号当前会员权益不足，无法使用该模型或清晰度',
  '10003': 'LibTV 任务触发内容安全审核拦截，请调整提示词或参考素材',
}

const LIBTV_REASON_MAP: Record<string, string> = {
  auth_required: 'LibTV 登录态已失效，请在「设置 → AI 服务」重新授权',
  timeout: '等待 LibTV 官方 CLI 响应超时（网络波动或服务端繁忙），请稍后重试',
  unavailable: '服务端尚未安装或无法运行 LibTV 官方 CLI，请检查安装和执行权限',
  account_busy: '当前 LibTV 账号有任务正在提交或运行，请稍后重试',
  rate_limited: 'LibTV 账号并发已满或触发限流，请稍后重试',
  insufficient_credits: 'LibTV 账号积分或算力余额不足',
  content_moderation: '内容未通过 LibTV 平台安全审核，请调整提示词或参考素材',
}

const ENGLISH_MESSAGE_TRANSLATIONS: readonly { provider?: VideoCliProvider; pattern: RegExp; text: string }[] = [
  { provider: 'jimeng', pattern: /^Video generation failed\.?$/iu, text: '即梦视频生成失败（上游渲染异常，可重试）' },
  { provider: 'jimeng', pattern: /^The operation outcome could not be confirmed\.?$/iu, text: JIMENG_CODE_REASONS['40012'] },
  { provider: 'jimeng', pattern: /^Generated video copyright verification failed\.?$/iu, text: '生成视频版权校验未通过' },
  { provider: 'jimeng', pattern: /^This operation does not have the required approval\.?$/iu, text: '即梦积分授权未通过或缺少有效确认凭证' },
  { provider: 'jimeng', pattern: /^Authentication is required\.?$/iu, text: '即梦账号尚未授权或登录态已失效，请重新授权' },
  { pattern: /^Request timed out\.?$|^Gateway Time-?out\.?$|^ETIMEDOUT$/iu, text: '服务端响应超时，请稍后重试' },
  { pattern: /^Too Many Requests\.?$|^Rate limit exceeded\.?$/iu, text: '平台请求过于频繁或并发已满，请稍后重试' },
  { pattern: /^Internal Server Error\.?$|^Service Unavailable\.?$/iu, text: '平台服务端临时繁忙或异常，请稍后重试' },
]

function hasChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/u.test(text)
}

export function lookupVideoCliCodeReason(provider: VideoCliProvider, identifiers: readonly string[]): string | undefined {
  const codeMap = provider === 'jimeng' ? JIMENG_CODE_REASONS : LIBTV_CODE_REASONS
  const reasonMap = provider === 'jimeng' ? JIMENG_REASON_MAP : LIBTV_REASON_MAP
  for (const id of identifiers) {
    const normalized = id.trim()
    if (!normalized || normalized.includes('=')) continue
    if (codeMap[normalized]) return codeMap[normalized]
  }
  for (const id of identifiers) {
    const normalized = id.trim().toLowerCase()
    if (!normalized || normalized.includes('=')) continue
    if (reasonMap[normalized]) return reasonMap[normalized]
  }
  return undefined
}

export function translateVideoCliMessages(
  provider: VideoCliProvider,
  messages: readonly string[],
  identifiers: readonly string[],
): string[] {
  const translated: string[] = []
  for (const raw of messages) {
    const matched = ENGLISH_MESSAGE_TRANSLATIONS.find(entry =>
      (!entry.provider || entry.provider === provider) && entry.pattern.test(raw))
    const text = matched ? matched.text : raw
    if (text && !translated.includes(text)) translated.push(text)
  }
  const mappedReason = lookupVideoCliCodeReason(provider, identifiers)
  if (!mappedReason) return translated
  if (!translated.length) return [mappedReason]
  // 平台仅返回英文或抽象提示时，前置中文原因映射；若已有中文具体诊断则不覆盖。
  if (!translated.some(hasChinese) && !translated.includes(mappedReason)) {
    return [mappedReason, ...translated]
  }
  return translated
}
