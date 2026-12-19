// The desktop app also serves its UI over loopback. Public sites never probe the local CLI.
export function isLocalAgyHost(hostname: string): boolean {
  return ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
}

export const agyLocal = typeof window !== 'undefined' && isLocalAgyHost(window.location.hostname)
