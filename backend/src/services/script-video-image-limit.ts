// 只识别提交阶段的明确拒绝。轮询、下载、超时与不确定的提交不能据此补发。
export function imageSubmissionLimited(status: number, body: any, gatewayTaskId?: string | null) {
  if (gatewayTaskId || body?.id || body?.task_id || body?.taskId || body?.result || body?.url ||
      body?.data?.id || body?.data?.task_id || body?.data?.taskId || body?.data?.url ||
      (Array.isArray(body?.data) && body.data.length)) return false
  const code = body?.error?.code ?? body?.code
  const message = [code, body?.error?.type, body?.error?.message, body?.message, body?.msg,
    typeof body?.error === 'string' ? body.error : '', typeof body === 'string' ? body : ''].join(' ')
  if (/insufficient[_ ]quota|billing|balance|余额不足|欠费|额度不足|日限额|每日上限/i.test(message)) return false
  if (status === 429 || String(code) === '429') return true
  if (status < 400 && !body?.error && (!code || String(code) === '200')) return false
  return /too many (?:concurrent )?requests|rate[_ -]?limit|concurren(?:t|cy)[_ -]?(?:requests?[_ -]?)?(?:limit|exceeded)|并发.{0,12}(?:上限|超限|已满|过多|限制)|超过.{0,8}并发|限流|请求过于频繁/i.test(message)
}

export function retryAfterTime(header: string | null, now = Date.now()) {
  if (!header) return undefined
  const time = /^\d+$/.test(header) ? now + Number(header) * 1000 : Date.parse(header)
  return Number.isFinite(time) && time > now ? time : undefined
}

// 同一档位的并发拒绝只降一次。不同中转配置分开记账，仍受进程总并发约束。
export class AdaptiveImageLimit {
  active = 0
  epoch = 0
  resumeAt = 0
  limit: number
  private successes = 0
  private probeAt = 0
  private probing = false

  constructor(private readonly maximum: number, private readonly cooldownMs: number) {
    this.limit = maximum
  }

  rejected(epoch: number, now: number, retryAt = 0) {
    this.resumeAt = Math.max(this.resumeAt, retryAt)
    if (epoch !== this.epoch) return
    this.epoch++
    this.successes = 0
    // 试探加一时被拒，回到刚刚稳定的档位。
    this.limit = Math.max(1, this.limit - (this.probing || this.limit <= 5 ? 1 : 5))
    this.probing = false
    this.resumeAt = Math.max(this.resumeAt, now + this.cooldownMs)
    this.probeAt = this.resumeAt + 60_000
  }

  completed(epoch: number, now: number) {
    if (epoch !== this.epoch) return
    if (++this.successes < this.limit) return
    this.probing = false
    if (this.limit >= this.maximum || now < this.probeAt) return
    this.limit++
    this.probing = true
    this.successes = 0
    this.epoch++
    this.probeAt = now + 60_000
  }
}
