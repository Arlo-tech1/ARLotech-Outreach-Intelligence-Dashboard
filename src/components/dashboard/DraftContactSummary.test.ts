import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { DraftContactSummary } from './DraftContactSummary'

const notes = 'Verified public contact source: https://sample.org/contact\nPublic general/business-branded enquiries mailbox (research reference only): info@sample.org'

const render = (email: string | null, contactNotes: string | null) =>
  renderToStaticMarkup(createElement(DraftContactSummary, { prospect: { email, notes: contactNotes } }))

describe('read-only draft contact labels', () => {
  it('shows a researched business mailbox first, without assigning a sending recipient', () => {
    const html = render(null, notes)
    expect(html).toContain('Public business email (research)')
    expect(html).toContain('info@sample.org')
    expect(html.indexOf('info@sample.org')).toBeLessThan(html.indexOf('Assigned sending address'))
    expect(html).toContain('Not assigned')
    expect(html).toContain('does not establish consent')
    expect(html).not.toContain('mailto:')
    expect(html).not.toContain('<button')
  })
  it('shows an absent public mailbox separately from an owner-entered sending address', () => {
    const html = render('contact@sample.org', 'No generic business mailbox recorded.')
    expect(html).toContain('None verified')
    expect(html).toContain('contact@sample.org')
    expect(html).not.toContain('Not assigned')
  })
  it('does not promote unrelated free-text notes or display an unverified mailbox', () => {
    const html = render(null, 'Private note: name@sample.org')
    expect(html).toContain('None verified')
    expect(html).toContain('Not assigned')
    expect(html).not.toContain('name@sample.org')
  })
  it('keeps public and assigned addresses distinct if both exist', () => {
    const html = render('orders@sample.org', notes)
    expect(html).toContain('info@sample.org')
    expect(html).toContain('orders@sample.org')
    expect(html.indexOf('info@sample.org')).toBeLessThan(html.indexOf('orders@sample.org'))
  })
})
