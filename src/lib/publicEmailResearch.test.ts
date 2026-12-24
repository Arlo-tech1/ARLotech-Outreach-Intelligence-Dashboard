import { describe, expect, it } from 'vitest'
import { researchedBusinessEmail, appendResearchedBusinessEmail, validPublicBusinessEmail, hasEmailOnFile } from './publicEmailResearch'
describe('published email research', () => {
  const value = { address: 'info@acme.co.uk', sourceUrl: 'https://acme.co.uk/contact' }
  it('reads existing notes and adds a source without changing prior text', () => {
    const notes = appendResearchedBusinessEmail('Existing evidence', value)
    expect(notes).toContain('Existing evidence')
    expect(notes).toContain(value.sourceUrl)
    expect(researchedBusinessEmail(notes)).toBe(value.address)
    expect(appendResearchedBusinessEmail(notes, value)).toBe(notes)
  })
  it('rejects private, unrelated and unverified origins', () => {
    expect(validPublicBusinessEmail(value,'https://acme.co.uk')).toBe(true)
    expect(validPublicBusinessEmail({...value,address:'jane@acme.co.uk'},'https://acme.co.uk')).toBe(false)
    expect(validPublicBusinessEmail({...value,sourceUrl:'https://other.co.uk/contact'},'https://acme.co.uk')).toBe(false)
    expect(researchedBusinessEmail('Private note jane@acme.co.uk')).toBeNull()
  })
})

describe('email contact availability', () => {
  it('separates email-on-file and phone-only records without treating availability as consent', () => {
    const notes = 'Public general/business-branded enquiries mailbox (research reference only): info@acme.co.uk'
    const rows = [
      { email: null, notes },
      { email: 'contact@other.co.uk', notes: null },
      { email: 'not-an-email', notes: null },
      { email: null, notes: 'No public email' },
      { email: 'noreply@acme.co.uk', notes: null },
    ]
    expect(rows.map(hasEmailOnFile)).toEqual([true, true, false, false, false])
  })
})
