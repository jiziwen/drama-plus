import { logoutFromSite, readSiteAccount, siteLoginPath, type SiteAccount } from '~/utils/siteSession'
import { useActiveGroup } from '~/composables/useActiveGroup'

export function useSiteSession() {
  const account = useState<SiteAccount | null>('verified-site-account', () => null)
  const { reset: resetActiveGroup } = useActiveGroup()

  async function refresh() {
    account.value = await readSiteAccount()
  }

  async function leave(next?: unknown) {
    await logoutFromSite()
    account.value = null
    resetActiveGroup()
    window.location.replace(siteLoginPath(next))
  }

  return { account, refresh, leave }
}
