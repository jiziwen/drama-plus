import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AccessControlError, getCurrentAccessContext, type AccessContext } from './user-access.js'

export const AGY_CLI_PROVIDER = 'agy-cli'
export const AGY_CLI_VIRTUAL_CONFIG_ID = 900_000_001
export const AGY_CLI_CONFIG_NAME = 'Antigravity CLI'
export const DEFAULT_AGY_CLI_MODEL = 'gemini-4-neon-high'
export const DEFAULT_AGY_ASSET_MODEL = 'gemini-4-neon-medium'

const DEFAULT_MAX_CONCURRENCY = 4
const MIN_CONCURRENCY = 1
const MAX_CONCURRENCY = 16

export function isAgyCliConfigId(configId?: number | null): boolean {
  return configId === AGY_CLI_VIRTUAL_CONFIG_ID
}

function isAgyCliDisabled(): boolean {
  return process.env.AGY_CLI_DISABLED?.trim() === '1'
    || (process.env.NODE_ENV === 'production' && process.env.HUOBAO_DESKTOP !== '1')
}

export function resolveAgyCliBinary(): string {
  if (isAgyCliDisabled()) throw new AccessControlError('此环境已禁用 Agy CLI', 403, 'AGY_CLI_FORBIDDEN')
  const configured = process.env.AGY_CLI_BIN?.trim()
  if (configured) return configured
  return path.join(os.homedir(), '.local', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy')
}

export function isAgyCliBinaryAvailable(): boolean {
  if (isAgyCliDisabled()) return false
  const binary = resolveAgyCliBinary()
  if (!path.isAbsolute(binary)) return false
  try {
    fs.accessSync(binary, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function getAgyCliMaxConcurrency(): number {
  const raw = process.env.AGY_MAX_CONCURRENCY?.trim()
  if (!raw) return DEFAULT_MAX_CONCURRENCY
  const parsed = Number.parseInt(raw, 10)
  if (!Number.isFinite(parsed)) return DEFAULT_MAX_CONCURRENCY
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, parsed))
}

/**
 * Single-owner access gate for local Antigravity CLI usage:
 * - Production servers and AGY_CLI_DISABLED=1 always deny access, including the owner.
 * - AGY_OWNER_USER=<username>:
 *   - Under enforced multi-account mode: ONLY that exact username is allowed.
 *   - Under unenforced local/desktop single-user mode: allowed on loopback.
 * - Without AGY_OWNER_USER:
 *   - Strictly local loopback only, and only for single-user mode or local site admin.
 *   - Remote/public multi-user gateway requests are always denied.
 */
export function isAgyCliAllowed(ctx: AccessContext | undefined = getCurrentAccessContext()): boolean {
  if (isAgyCliDisabled()) return false
  if (!ctx) return false

  const ownerUser = process.env.AGY_OWNER_USER?.trim()
  if (ownerUser) {
    if (ctx.enforce) return Boolean(ctx.username) && ctx.username === ownerUser
    return ctx.isLoopback !== false
  }

  if (ctx.isLoopback === false) return false
  return !ctx.enforce || ctx.isAdmin
}

export function assertAgyCliAllowed(ctx: AccessContext | undefined = getCurrentAccessContext()): void {
  if (!isAgyCliAllowed(ctx)) {
    throw new AccessControlError('Antigravity CLI 仅限授权本机单人账号使用', 403, 'AGY_CLI_FORBIDDEN')
  }
  if (!isAgyCliBinaryAvailable()) {
    throw new Error(`未找到本机 Antigravity CLI 可执行文件（${resolveAgyCliBinary()}）`)
  }
}

export function isAgyCliUsable(ctx: AccessContext | undefined = getCurrentAccessContext()): boolean {
  return isAgyCliAllowed(ctx) && isAgyCliBinaryAvailable()
}

/**
 * Resolve a script-to-video text model selection safely across local/online environments.
 * When a residual Antigravity CLI virtual configId is persisted on an episode or project
 * but the current host/user does not have agy CLI enabled, transparently fall back to the
 * current account's default text model (`configId: undefined, model: undefined`).
 */
export function resolveScriptVideoTextSelection(
  selection: { configId?: number; model?: string },
  ctx: AccessContext | undefined = getCurrentAccessContext(),
): { configId?: number; model?: string; fellBackFromAgy: boolean } {
  if (isAgyCliConfigId(selection.configId) && !isAgyCliUsable(ctx)) {
    return { configId: undefined, model: undefined, fellBackFromAgy: true }
  }
  return { configId: selection.configId, model: selection.model, fellBackFromAgy: false }
}

/**
 * Parse a persisted project textSelection string (`"<configId>:<model>"`) into `{ configId, model }`.
 */
export function parseTextSelectionKey(raw?: string | null): { configId?: number; model?: string } {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed) return {}
  const separator = trimmed.indexOf(':')
  if (separator <= 0) return { model: trimmed }
  const id = Number.parseInt(trimmed.slice(0, separator), 10)
  const model = trimmed.slice(separator + 1).trim()
  if (!Number.isSafeInteger(id) || id <= 0 || !model) return {}
  return { configId: id, model }
}
