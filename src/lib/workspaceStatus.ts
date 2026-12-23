export type AuditSummary = {
  id: string
  prospect_id?: string | null
  website_url: string
  analysis_status: string
  analyzed_at?: string | null
  created_at?: string | null
  error_message?: string | null
  analysis_details?: {
    visual_audit?: { status?: string; analyzed_at?: string }
    screenshot_review?: { pages?: { image_path?: string | null }[] }
  }
}

export function latestReports<T extends AuditSummary>(rows: T[]) {
  const latest = new Map<string, T>()
  const timestamp = (r: T) => Date.parse(r.created_at || r.analyzed_at || '') || 0
  for (const row of rows) {
    const key = row.prospect_id || row.website_url || row.id
    const last = latest.get(key)
    if (!last || timestamp(row) > timestamp(last) || (timestamp(row) === timestamp(last) && row.id > last.id)) {
      latest.set(key, row)
    }
  }
  return Array.from(latest.values()).sort((a, b) => timestamp(b) - timestamp(a))
}

export type RetryKind = 'technical' | 'visual'
export function retryKind(row: AuditSummary): RetryKind | null {
  if (row.analysis_status === 'failed') return 'technical'
  if (row.analysis_status === 'completed' && row.analysis_details?.visual_audit?.status === 'failed') return 'visual'
  return null
}

export function auditIssue(message?: string | null) {
  if (/different domain/i.test(message || '')) return 'This site redirects to a different domain. Verify the business website.'
  if (/hostname could not be resolved|DNS_PROBE|ERR_NAME_NOT_RESOLVED|DNS lookup/i.test(message || '')) return 'Address not found. Verify the domain before trying again.'
  if (/insufficient_quota|billing|credits/i.test(message || '')) return 'The provider has no available credit. Check the billing settings.'
  if (/rate.limit|429/i.test(message || '')) return 'The provider is busy. Try again later.'
  if (/timeout|timed out|AbortError/i.test(message || '')) return 'The request timed out. Try again later.'
  if (/screenshot/i.test(message || '')) return 'Screenshot unavailable. A fresh website analysis may be needed.'
  if (/pagespeed/i.test(message || '')) return 'PageSpeed could not finish this review.'
  return 'The check could not finish. Check the website and try again.'
}

export const deliveryLabels = {
  delivered: 'Delivered', sent: 'Unconfirmed', delivery_delayed: 'Delayed',
  bounced: 'Bounced', failed: 'Failed', complained: 'Complaints', suppressed: 'Suppressed',
}
export type DeliveryState = keyof typeof deliveryLabels
export type DeliveryRow = {
  id: string; direction: string; status?: string | null; recipient_email?: string | null; sent_at: string | null
}
export function deliverySummary(rows: DeliveryRow[]) {
  const counts = { delivered: 0, sent: 0, delivery_delayed: 0, bounced: 0, failed: 0, complained: 0, suppressed: 0 }
  const messages = rows.flatMap(row => {
    const status = row.status?.toLowerCase()
    if (row.direction !== 'outbound' || !status || !Object.hasOwn(counts, status)) return []
    const outcome = status as DeliveryState
    counts[outcome]++
    return [{ ...row, outcome }]
  }).sort((a, b) => (Date.parse(b.sent_at || '') || 0) - (Date.parse(a.sent_at || '') || 0))
  return { counts, messages }
}

export function changedAuditDestination(requested: string, finalUrl?: string | null) {
  if (!finalUrl) return false
  const host = (url: string) => new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  try {
    return host(requested) !== host(finalUrl)
  } catch {
    return true
  }
}
