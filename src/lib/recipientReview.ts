import { contactMatch, mailbox, recipientIssue } from '../../supabase/functions/_shared/recipientQuality'

export { mailbox, recipientIssue, hasDuplicateMailboxes } from '../../supabase/functions/_shared/recipientQuality'

type Contact = { email?: string | null; website?: string | null }
export function needsDomainReview(contact: Contact) {
  return !!contact.email && !recipientIssue(contact.email) && contactMatch(contact.email, contact.website) === 'different'
}

export function reviewAddressList<T extends Contact>(contacts: T[]) {
  const groups: Record<'blocked' | 'review' | 'clear', T[]> = { blocked: [], review: [], clear: [] }
  for (const contact of contacts) {
    if (!contact.email || recipientIssue(contact.email)) groups.blocked.push(contact)
    else if (contactMatch(contact.email, contact.website) === 'different') groups.review.push(contact)
    else groups.clear.push(contact)
  }
  return groups
}

export function domainReminder(contacts: Contact[]) {
  const addresses = contacts.filter(needsDomainReview).map(c => mailbox(c.email))
  return addresses.length
    ? '\n\nConfirm these addresses belong to the businesses. Their domains differ from the websites.\n' + addresses.join('\n')
    : ''
}

export function firstUsableEmail(emails?: string[]) {
  return emails?.find(email => !recipientIssue(email))?.trim().toLowerCase()
}
