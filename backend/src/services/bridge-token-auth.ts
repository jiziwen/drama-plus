import { createHash, randomBytes } from 'node:crypto'
import type { Context } from 'hono'
import { and, asc, eq, gt, isNull, lt, or } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { isSiteUserDisabled } from './site-user-auth.js'
import { isSiteAdministratorUsername } from '../utils/private-access.js'

export const BRIDGE_TOKEN_HEADER = 'X-Drama-Bridge-Token'
export const BRIDGE_PERSONAL_PREFIX = 'dbr_'
export const BRIDGE_BIND_CODE_PREFIX = 'dbc_'
export const LOCAL_DEV_BRIDGE_USER = '__local_dev__'

const BIND_CODE_TTL_MS = 15 * 60 * 1000
const PERSONAL_TOKEN_TTL_MS = 365 * 24 * 60 * 60 * 1000
const MAX_TOKENS_PER_USER = 8
const TOUCH_INTERVAL_MS = 60 * 1000

const BOOTSTRAP_ALLOWED_PATHS = new Set([
  '/api/v1/drama-skills/bridge.mjs',
  '/api/v1/drama-skills/bridge/exchange',
  '/api/v1/drama-skills/push-skill/bundle',
])

export interface VerifiedBridgeIdentity {
  username: string
  administrator: boolean
  defaultGroupId?: string | null
  bootstrapOnly?: boolean
}

function hashToken(raw: string): string {
  return createHash('sha256').update(raw).digest('hex')
}

function maskPrefix(raw: string): string {
  return `${raw.slice(0, 10)}••••`
}

function extractRawHeaderToken(c: Context): string {
  const hdr = c.req.header(BRIDGE_TOKEN_HEADER)?.trim() || ''
  if (hdr) return hdr.replace(/^Bearer\s+/iu, '').trim()
  return ''
}

function pruneExpiredBindCodes(now = Date.now()): void {
  try {
    db.delete(schema.siteBridgeTokens)
      .where(and(
        eq(schema.siteBridgeTokens.kind, 'bind_code'),
        lt(schema.siteBridgeTokens.expiresAt, now),
      ))
      .run()
  } catch {
    // Non-critical cleanup
  }
}

function trimExcessUserTokens(username: string): void {
  const rows = db.select({
    tokenHash: schema.siteBridgeTokens.tokenHash,
    createdAt: schema.siteBridgeTokens.createdAt,
  })
    .from(schema.siteBridgeTokens)
    .where(and(
      eq(schema.siteBridgeTokens.username, username),
      eq(schema.siteBridgeTokens.kind, 'token'),
    ))
    .orderBy(asc(schema.siteBridgeTokens.createdAt))
    .all()

  if (rows.length <= MAX_TOKENS_PER_USER) return
  const toDelete = rows.slice(0, rows.length - MAX_TOKENS_PER_USER)
  for (const r of toDelete) {
    db.delete(schema.siteBridgeTokens)
      .where(eq(schema.siteBridgeTokens.tokenHash, r.tokenHash))
      .run()
  }
}

export function getBridgeTokenStatus(username: string): {
  activeCount: number
  latestPrefix: string | null
  defaultGroupId: string | null
  createdAt: string | null
  lastUsedAt: string | null
} {
  const clean = username.trim() || LOCAL_DEV_BRIDGE_USER
  const now = Date.now()
  const rows = db.select()
    .from(schema.siteBridgeTokens)
    .where(and(
      eq(schema.siteBridgeTokens.username, clean),
      eq(schema.siteBridgeTokens.kind, 'token'),
      or(isNull(schema.siteBridgeTokens.expiresAt), gt(schema.siteBridgeTokens.expiresAt, now)),
    ))
    .orderBy(asc(schema.siteBridgeTokens.createdAt))
    .all()

  const latest = rows[rows.length - 1]
  return {
    activeCount: rows.length,
    latestPrefix: latest?.tokenPrefix ?? null,
    defaultGroupId: latest?.defaultGroupId ?? null,
    createdAt: latest ? new Date(latest.createdAt).toISOString() : null,
    lastUsedAt: latest?.lastUsedAt ? new Date(latest.lastUsedAt).toISOString() : null,
  }
}

export function issuePersonalBridgeToken(opts: {
  username: string
  defaultGroupId?: string | null
  revokeExisting?: boolean
}): { token: string; tokenPrefix: string; expiresAt: string } {
  const clean = opts.username.trim() || LOCAL_DEV_BRIDGE_USER
  const now = Date.now()
  const expiresAt = now + PERSONAL_TOKEN_TTL_MS
  const raw = `${BRIDGE_PERSONAL_PREFIX}${randomBytes(32).toString('base64url')}`
  const tokenPrefix = maskPrefix(raw)

  db.transaction((tx) => {
    if (opts.revokeExisting) {
      tx.delete(schema.siteBridgeTokens)
        .where(and(
          eq(schema.siteBridgeTokens.username, clean),
          eq(schema.siteBridgeTokens.kind, 'token'),
        ))
        .run()
    }
    tx.insert(schema.siteBridgeTokens).values({
      tokenHash: hashToken(raw),
      tokenPrefix,
      kind: 'token',
      username: clean,
      defaultGroupId: opts.defaultGroupId?.trim() || null,
      createdAt: now,
      expiresAt,
      lastUsedAt: null,
    }).run()
  }, { behavior: 'immediate' })

  if (!opts.revokeExisting) trimExcessUserTokens(clean)

  return {
    token: raw,
    tokenPrefix,
    expiresAt: new Date(expiresAt).toISOString(),
  }
}

export function issueBridgeBindCode(opts: {
  username: string
  defaultGroupId?: string | null
}): { code: string; expiresAt: string; ttlSeconds: number } {
  const clean = opts.username.trim() || LOCAL_DEV_BRIDGE_USER
  const now = Date.now()
  pruneExpiredBindCodes(now)
  const expiresAt = now + BIND_CODE_TTL_MS
  const code = `${BRIDGE_BIND_CODE_PREFIX}${randomBytes(24).toString('base64url')}`

  db.insert(schema.siteBridgeTokens).values({
    tokenHash: hashToken(code),
    tokenPrefix: maskPrefix(code),
    kind: 'bind_code',
    username: clean,
    defaultGroupId: opts.defaultGroupId?.trim() || null,
    createdAt: now,
    expiresAt,
    lastUsedAt: null,
  }).run()

  return {
    code,
    expiresAt: new Date(expiresAt).toISOString(),
    ttlSeconds: Math.round(BIND_CODE_TTL_MS / 1000),
  }
}

export function exchangeBridgeBindCode(rawCode: string): {
  token: string
  tokenPrefix: string
  username: string
  defaultGroupId: string | null
  expiresAt: string
} | null {
  const cleanCode = rawCode.trim()
  if (!cleanCode.startsWith(BRIDGE_BIND_CODE_PREFIX)) return null
  const now = Date.now()
  const codeHash = hashToken(cleanCode)

  let matched: { username: string; defaultGroupId: string | null } | null = null
  db.transaction((tx) => {
    const row = tx.select()
      .from(schema.siteBridgeTokens)
      .where(and(
        eq(schema.siteBridgeTokens.tokenHash, codeHash),
        eq(schema.siteBridgeTokens.kind, 'bind_code'),
        gt(schema.siteBridgeTokens.expiresAt, now),
      ))
      .get()
    if (!row) return
    tx.delete(schema.siteBridgeTokens)
      .where(eq(schema.siteBridgeTokens.tokenHash, codeHash))
      .run()
    matched = { username: row.username, defaultGroupId: row.defaultGroupId }
  }, { behavior: 'immediate' })

  if (!matched) return null
  const found = matched as { username: string; defaultGroupId: string | null }
  if (found.username !== LOCAL_DEV_BRIDGE_USER && isSiteUserDisabled(found.username)) {
    return null
  }

  const issued = issuePersonalBridgeToken({
    username: found.username,
    defaultGroupId: found.defaultGroupId,
    revokeExisting: false,
  })
  return {
    ...issued,
    username: found.username === LOCAL_DEV_BRIDGE_USER ? '' : found.username,
    defaultGroupId: found.defaultGroupId,
  }
}

function buildVerifiedIdentity(username: string, defaultGroupId: string | null, bootstrapOnly = false): VerifiedBridgeIdentity | null {
  if (username !== LOCAL_DEV_BRIDGE_USER && isSiteUserDisabled(username)) return null
  const isLocalDev = username === LOCAL_DEV_BRIDGE_USER
  return {
    username: isLocalDev ? '' : username,
    administrator: isLocalDev ? true : isSiteAdministratorUsername(username),
    defaultGroupId,
    ...(bootstrapOnly ? { bootstrapOnly: true } : {}),
  }
}

export function verifyBridgeTokenValue(rawToken: string): VerifiedBridgeIdentity | null {
  const clean = rawToken.trim()
  if (!clean.startsWith(BRIDGE_PERSONAL_PREFIX)) return null
  const now = Date.now()
  const tokenHash = hashToken(clean)
  const row = db.select()
    .from(schema.siteBridgeTokens)
    .where(and(
      eq(schema.siteBridgeTokens.tokenHash, tokenHash),
      eq(schema.siteBridgeTokens.kind, 'token'),
      or(isNull(schema.siteBridgeTokens.expiresAt), gt(schema.siteBridgeTokens.expiresAt, now)),
    ))
    .get()
  if (!row) return null

  const identity = buildVerifiedIdentity(row.username, row.defaultGroupId, false)
  if (!identity) return null

  if (!row.lastUsedAt || now - row.lastUsedAt >= TOUCH_INTERVAL_MS) {
    try {
      db.update(schema.siteBridgeTokens)
        .set({ lastUsedAt: now })
        .where(eq(schema.siteBridgeTokens.tokenHash, tokenHash))
        .run()
    } catch {
      // ignore transient write lock on read path
    }
  }
  return identity
}

export function verifyBridgeTokenFromRequest(c: Context): VerifiedBridgeIdentity | null {
  const cached = c.get('bridgeIdentity')
  if (cached && !cached.bootstrapOnly) return cached
  const raw = extractRawHeaderToken(c)
  if (!raw) return null
  return verifyBridgeTokenValue(raw)
}

function extractEffectiveRequestPathname(c: Context): { pathname: string; queryCode: string } {
  const forwarded = c.req.header('X-Forwarded-Uri')?.trim()
  if (forwarded && forwarded.startsWith('/')) {
    try {
      const u = new URL(forwarded, 'https://bridge.invalid')
      return { pathname: u.pathname, queryCode: u.searchParams.get('code')?.trim() || '' }
    } catch {
      // fall through
    }
  }
  return {
    pathname: c.req.path,
    queryCode: c.req.query('code')?.trim() || '',
  }
}

export function verifyBootstrapBindCodeForGateway(c: Context): VerifiedBridgeIdentity | null {
  const { pathname, queryCode } = extractEffectiveRequestPathname(c)
  if (!BOOTSTRAP_ALLOWED_PATHS.has(pathname)) return null

  const candidate = extractRawHeaderToken(c) || queryCode
  if (!candidate) return null
  if (candidate.startsWith(BRIDGE_PERSONAL_PREFIX)) {
    return verifyBridgeTokenValue(candidate)
  }
  if (!candidate.startsWith(BRIDGE_BIND_CODE_PREFIX)) return null

  const now = Date.now()
  const row = db.select()
    .from(schema.siteBridgeTokens)
    .where(and(
      eq(schema.siteBridgeTokens.tokenHash, hashToken(candidate)),
      eq(schema.siteBridgeTokens.kind, 'bind_code'),
      gt(schema.siteBridgeTokens.expiresAt, now),
    ))
    .get()
  if (!row) return null
  return buildVerifiedIdentity(row.username, row.defaultGroupId, true)
}
