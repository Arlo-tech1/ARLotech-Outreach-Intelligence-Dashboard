import { describe, expect, it } from 'vitest'
import { latestReports, retryKind, deliverySummary, changedAuditDestination, auditIssue } from './workspaceStatus'

describe('Audit recovery', () => {
  const failed = { id: '1', prospect_id: 'a', website_url: 'https://example.org', analysis_status: 'failed', created_at: '2026-01-01' }
  const fixed = { ...failed, id: '2', analysis_status: 'completed', created_at: '2026-01-02' }
  const visual = { ...fixed, prospect_id: 'b', id: '3', analysis_details: { visual_audit: { status: 'failed' } } }
  it('keeps only the latest report per prospect even if a previous failure appears last', () => {
    expect(latestReports([fixed, visual, failed]).map(retryKind)).toEqual([null, 'visual'])
  })
  it('does not flag an unrequested visual audit', () => {
    expect(retryKind(fixed)).toBeNull()
    expect(retryKind(failed)).toBe('technical')
    expect(retryKind(visual)).toBe('visual')
  })
  it.each(['https://example.org', 'https://www.example.org/contact', 'http://EXAMPLE.ORG:80/'])('accepts a same-site URL %s', url =>
    expect(changedAuditDestination(failed.website_url, url)).toBe(false))
  it('prevents third-party redirect scores from being attributed to the original business', () => {
    expect(changedAuditDestination(failed.website_url, 'https://example.org.other.net')).toBe(true)
    expect(changedAuditDestination(failed.website_url, 'https://other.net/?site=example.org')).toBe(true)
  })
  it('prioritizes specific failure messages', () => {
    expect(auditIssue('PageSpeed failed, hostname could not be resolved')).toContain('domain')
    expect(auditIssue('different domain')).toContain('redirect')
  })
})

it('separates unconfirmed emails from failed and delivered ones and excludes drafts and replies', () => {
  const row = { id: '1', direction: 'outbound', sent_at: '2026-01-02', status: 'sent', opened_at: '2026-01-03' }
  const result = deliverySummary([row,{ ...row, id:'2', status:'failed' }, { ...row, id:'3', status:'delivered' },
    { ...row, id:'4', status:'draft' }, { ...row, id:'5', direction:'inbound' }])
  expect(result.messages).toHaveLength(3)
  expect(result.counts).toMatchObject({sent:1,failed:1,delivered:1,bounced:0})
})
