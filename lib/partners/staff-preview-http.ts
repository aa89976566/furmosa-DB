import { readStaffPreview, type StaffPreviewGrant, type StaffPreviewSnapshot } from './staff-reconciliation.ts'
import { startSyntheticPreviewHttp } from './loopback-preview-http.ts'

type SyntheticOptions = {
  tenant: string
  now: () => number
  grants: readonly StaffPreviewGrant[]
  load: (tenant: string) => Promise<StaffPreviewSnapshot>
  template: string
}

// Local acceptance harness only. There is deliberately no Next route,
// production auth, DB URL, configurable host, write endpoint or public tunnel.
export async function startSyntheticStaffPreview(options: SyntheticOptions) {
  const { tenant, now, load, template } = options
  return startSyntheticPreviewHttp({
    path: '/partners/staff/reconciliation', grants: options.grants,
    read: grant => readStaffPreview(grant, tenant, now(), load, template),
  })
}
