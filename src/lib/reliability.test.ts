import { expect, it, describe } from 'vitest'
import { getOutreachSuitability } from './outreachEmail'
import { pendingReplies } from './growthIntelligence'
import { loadPages } from './pages'
import { hasActionableWebsiteFinding } from '../../supabase/functions/send-outreach/eligibility'

describe('contact queue', () => {
  const reply = { id: 'r1', thread_id: 't1', prospect_id: 'p', direction: 'inbound', received_at: '2026-12-20T12:30Z' }
  const answer = { id: 'a1', thread_id: 't1', prospect_id: 'p', direction: 'outbound', status: 'sent', sent_at: '2026-12-21T12:30Z' }
  it('removes an answered reply regardless of query order', () => {
    expect(pendingReplies([answer, reply]).size).toBe(0)
  })
  it('keeps a question from another thread and failed responses pending', () => {
    expect(pendingReplies([{ ...answer, thread_id: 't2' }, reply]).get('p')).toBe(reply)
    expect(pendingReplies([{ ...answer, status: 'failed' }, reply]).get('p')).toBe(reply)
  })
  it('reopens on a new inbound message', () => {
    const newest = { ...reply, id: 'r2', received_at: '2026-12-22T12:30Z' }
    expect(pendingReplies([newest, answer, reply]).get('p')).toBe(newest)
  })
  it('covers the last record of a 501-row list', async () => {
    const rows = Array.from({ length: 501 }, (_, i) => i)
    expect(await loadPages(async (a, b) => ({ data: rows.slice(a, b + 1), error: null }))).toEqual(rows)
  })
  it('does not silently return partial history after a failed request', async () => {
    await expect(loadPages(async a => a === 0 ? { data: [1], error: null } :
      { data: null, error: new Error('offline') }, 1)).rejects.toThrow('offline')
  })
})

it.each(['4,100 ms', '4100 ms', '4.1 seconds'])('uses consistent audit evidence for %s', evidence => {
  const analysis = { id: 'a', website_url: 'https://example.org', overall_score: 50,
    findings: [{ id: 'lcp', source: 'lighthouse', classification: 'verified_issue', verified: true,
      title: 'Largest Contentful Paint', evidence, assessment_rating: 'Poor', severity: 'high' }] }
  expect(getOutreachSuitability(analysis as unknown as Parameters<typeof getOutreachSuitability>[0])).toBe('Excellent Opportunity')
  expect(hasActionableWebsiteFinding(analysis)).toBe(true)
})
