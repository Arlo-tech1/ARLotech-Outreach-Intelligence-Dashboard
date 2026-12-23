import { describe, expect, it } from 'vitest'
import { domainReminder, firstUsableEmail, hasDuplicateMailboxes, mailbox, needsDomainReview, recipientIssue, reviewAddressList } from './recipientReview'

describe('recipient checks', () => {
  it.each([
    'mail@sample.example', 'owner@example.net', 'team@office.example.org',
    'name@company.com', 'name@example.co.uk', 'sample@domain.com', 'errors@sentry.io',
    'noreply@localshop.co.uk', 'do-not-reply+123@service.co.uk', 'privacy@office.co.uk',
    'DPO-Service@provider.com', 'abuse@provider.com', 'errors@ingest.sentry.io',
    'logo@2x.329847ab.png', 'vasyb@fubc.pb.hx', 'info..sales@shop.uk',
    'a@b-.com', 'hello@-domain.net', 'info@shop..uk', 'one@shop.uk,two@shop.uk',
    'one@shop.uk\nBcc: two@shop.uk', 'user@missing', 'test@local.test',
    'a'.repeat(65) + '@shop.co.uk',
  ])('blocks an unsuitable destination %s', value => expect(recipientIssue(value)).toBeTruthy())

  it.each(['Sales+web@localshop.co.uk', "a.o'keefe@craft.ng", 'office@sub.store.net',
    'contact@company.com', 'team@xn--bcher-kva.de', 'person@gmail.com'])('accepts %s', value => {
    expect(recipientIssue(value)).toBeNull()
  })

  it('compares whole domain labels and permits shared email providers', () => {
    const website = 'https://www.shop.co.uk/about'
    expect(needsDomainReview({ website, email: 'hi@sub.shop.co.uk' })).toBe(false)
    expect(needsDomainReview({ website, email: 'hi@gmail.com' })).toBe(false)
    expect(needsDomainReview({ website, email: 'hi@othershop.co.uk' })).toBe(true)
    expect(needsDomainReview({ website, email: 'hi@shop.co.uk.other.com' })).toBe(true)
    expect(needsDomainReview({ website: 'https://portal.shop.co.uk', email: 'a@shop.co.uk' })).toBe(false)
  })

  it('separates blocked contacts from warnings and limits reminders to mismatches', () => {
    const contacts = ['me@example.com','sales@shop.uk','sales@different.uk'].map(email => ({ email, website: 'shop.uk' }))
    expect(reviewAddressList(contacts)).toEqual({ blocked: [contacts[0]], clear: [contacts[1]], review: [contacts[2]] })
    expect(domainReminder(contacts)).toContain('sales@different.uk')
    expect(domainReminder(contacts)).not.toContain('me@example.com')
    expect(domainReminder(contacts.slice(0,2))).toBe('')
  })
  it('deduplicates a mailbox across records without collapsing different local parts', () => {
    expect(mailbox(' Team@Shop.uk  ')).toBe('team@shop.uk')
    expect(hasDuplicateMailboxes([' TEAM@shop.uk ', 'team@SHOP.uk'])).toBe(true)
    expect(hasDuplicateMailboxes(['one@shop.uk','two@shop.uk'])).toBe(false)
  })
  it('filters previous extraction results before filling a blank email', () => {
    expect(firstUsableEmail(['no-reply@shop.uk', 'asset@2x.png', ' OFFICE@Shop.uk '])).toBe('office@shop.uk')
    expect(firstUsableEmail(['sample@domain.com'])).toBeUndefined()
  })
})
