export function isUpdreamProjectId(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,159}$/u.test(value)
}

export function parseUpdreamProjectId(settings: string | null | undefined): string | undefined {
  if (!settings) return
  try {
    const projectId = JSON.parse(settings)?.updreamProjectId
    if (isUpdreamProjectId(projectId)) return projectId
  } catch { /* Ignore unreadable legacy settings. */ }
}
