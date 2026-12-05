import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { compare, hash } from 'bcryptjs'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import {
  isSiteAdministratorUsername,
  localSiteCredentials,
  localSiteMember,
  type LocalSiteCredentials,
} from '../utils/private-access.js'

const SITE_USERNAME_RE = /^[a-zA-Z0-9_.@-]{1,128}$/u
const BCRYPT_HASH_RE = /^\$2[aby]\$(?:0[4-9]|[12][0-9]|3[01])\$[./A-Za-z0-9]{53}$/u
const BCRYPT_ROUNDS = 10
const RATE_WINDOW_MS = 15 * 60 * 1000
const MAX_FAILS_PER_USER_IP = 10
const MAX_FAILS_PER_IP = 30

interface CaddyAccessCache {
  path: string
  mtimeMs: number
  hashes: Map<string, string>
}

let caddyAccessCache: CaddyAccessCache | null = null
const failedAttempts = new Map<string, number[]>()

export function isValidSiteUsername(username: string): boolean {
  return SITE_USERNAME_RE.test(username)
}

export function parseBasicAuthHeader(authorization?: string): { username: string; password: string } | undefined {
  const basic = /^Basic ([A-Za-z0-9+/]+={0,2})$/iu.exec(authorization ?? '')?.[1]
  if (!basic || basic.length > 1024) return undefined
  const decoded = Buffer.from(basic, 'base64').toString('utf8')
  const separator = decoded.indexOf(':')
  if (separator < 0) return undefined
  const username = decoded.slice(0, separator)
  const password = decoded.slice(separator + 1)
  if (!SITE_USERNAME_RE.test(username) || !password || password.length > 512) return undefined
  return { username, password }
}

export function loadCaddyAccessHashes(): Map<string, string> {
  const filePath = process.env.SITE_ACCESS_CADDY_FILE?.trim()
  if (!filePath) return new Map()
  try {
    const stat = statSync(filePath)
    if (caddyAccessCache && caddyAccessCache.path === filePath && caddyAccessCache.mtimeMs === stat.mtimeMs) {
      return caddyAccessCache.hashes
    }
    const content = readFileSync(filePath, 'utf8')
    const hashes = new Map<string, string>()
    for (const rawLine of content.split(/\r?\n/u)) {
      const line = rawLine.trim()
      if (!line || line.startsWith('#') || line.startsWith('basic_auth') || line === '{' || line === '}') continue
      const match = /^(\S+)\s+(\$2[aby]\$\S+)$/u.exec(line)
      if (!match) continue
      const [, user, pwHash] = match
      if (SITE_USERNAME_RE.test(user) && BCRYPT_HASH_RE.test(pwHash)) {
        hashes.set(user, pwHash)
      }
    }
    caddyAccessCache = { path: filePath, mtimeMs: stat.mtimeMs, hashes }
    return hashes
  } catch {
    return new Map()
  }
}

export function listStaticCredentialUsernames(): string[] {
  const result = new Set<string>()
  const local = localSiteCredentials()
  if (local && local.mode !== 'invalid') {
    if (local.mode === 'snapshot') {
      for (const user of Object.keys(local.hashes)) result.add(user)
    } else {
      result.add(local.administrator)
      result.add(localSiteMember)
    }
  }
  for (const user of loadCaddyAccessHashes().keys()) {
    result.add(user)
  }
  return [...result]
}

export function isStaticCredentialUser(username: string): boolean {
  const clean = username.trim()
  if (!clean) return false
  const local = localSiteCredentials()
  if (local && local.mode !== 'invalid') {
    if (local.mode === 'snapshot') return Object.hasOwn(local.hashes, clean)
    return clean === local.administrator || clean === localSiteMember
  }
  return loadCaddyAccessHashes().has(clean)
}

export function isSiteUserDisabled(username: string): boolean {
  const clean = username.trim()
  if (!clean || isSiteAdministratorUsername(clean)) return false
  const row = db.select({ disabled: schema.siteUsers.disabled })
    .from(schema.siteUsers)
    .where(eq(schema.siteUsers.username, clean))
    .get()
  return Boolean(row?.disabled)
}

export async function verifyDbSiteUser(
  username: string,
  password: string,
): Promise<'valid' | 'invalid' | 'disabled' | 'not_managed'> {
  const row = db.select({
    passwordHash: schema.siteUsers.passwordHash,
    disabled: schema.siteUsers.disabled,
  }).from(schema.siteUsers).where(eq(schema.siteUsers.username, username)).get()
  if (!row) return 'not_managed'
  if (row.disabled && !isSiteAdministratorUsername(username)) return 'disabled'
  if (!row.passwordHash) return 'not_managed'
  const ok = await compare(password, row.passwordHash)
  return ok ? 'valid' : 'invalid'
}

export async function verifyLocalStaticCredentials(
  username: string,
  password: string,
  credentials: LocalSiteCredentials,
): Promise<boolean> {
  if (credentials.mode === 'snapshot') {
    return Object.hasOwn(credentials.hashes, username) && await compare(password, credentials.hashes[username])
  }
  const expected = username === credentials.administrator
    ? credentials.adminPassword
    : username === localSiteMember
      ? credentials.memberPassword
      : undefined
  if (!expected) return false
  return timingSafeEqual(
    createHash('sha256').update(password).digest(),
    createHash('sha256').update(expected).digest(),
  )
}

export async function verifyCaddyAccessCredentials(username: string, password: string): Promise<boolean> {
  const hashes = loadCaddyAccessHashes()
  const expectedHash = hashes.get(username)
  if (!expectedHash) return false
  return await compare(password, expectedHash)
}

export async function hashSitePassword(password: string): Promise<string> {
  return await hash(password, BCRYPT_ROUNDS)
}

export function revokeUserSessions(username: string) {
  const clean = username.trim()
  if (!clean) return
  db.delete(schema.siteSessions).where(eq(schema.siteSessions.username, clean)).run()
}

function pruneWindow(timestamps: number[], nowMs: number) {
  const cutoff = nowMs - RATE_WINDOW_MS
  let idx = 0
  while (idx < timestamps.length && timestamps[idx]! < cutoff) idx++
  return idx > 0 ? timestamps.slice(idx) : timestamps
}

export function isLoginRateLimited(clientKey: string, username: string, nowMs = Date.now()): boolean {
  const ipList = pruneWindow(failedAttempts.get(`ip:${clientKey}`) ?? [], nowMs)
  if (ipList.length >= MAX_FAILS_PER_IP) return true
  const userList = pruneWindow(failedAttempts.get(`u:${clientKey}:${username}`) ?? [], nowMs)
  return userList.length >= MAX_FAILS_PER_USER_IP
}

export function recordLoginFailure(clientKey: string, username: string, nowMs = Date.now()) {
  for (const key of [`ip:${clientKey}`, `u:${clientKey}:${username}`]) {
    const pruned = pruneWindow(failedAttempts.get(key) ?? [], nowMs)
    pruned.push(nowMs)
    failedAttempts.set(key, pruned)
  }
  if (failedAttempts.size > 2000) {
    for (const [key, list] of failedAttempts.entries()) {
      if (!pruneWindow(list, nowMs).length) failedAttempts.delete(key)
    }
  }
}

export function clearLoginRateLimit(clientKey: string, username: string) {
  failedAttempts.delete(`u:${clientKey}:${username}`)
}

export function resetAllLoginRateLimits() {
  failedAttempts.clear()
  caddyAccessCache = null
}
