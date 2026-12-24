import { mailbox, recipientIssue } from '@/lib/recipientReview'
import { contactMatch } from '../../supabase/functions/_shared/recipientQuality'

const prefix = 'Public general/business-branded enquiries mailbox (research reference only): '
export type PublicBusinessEmail = { address: string; sourceUrl: string }

export function researchedBusinessEmail(notes?: string | null) {
  const line = notes?.split(/\r?\n/).find(text => text.startsWith(prefix))
  const address = mailbox(line?.slice(prefix.length))
  return address && !recipientIssue(address) ? address : null
}

export function validPublicBusinessEmail(value: PublicBusinessEmail | undefined, website?: string | null): value is PublicBusinessEmail {
  if (!value || !website || recipientIssue(value.address) ||
      contactMatch(value.address, website) !== 'same' || !/^(info|hello|contact|enquiries|inquiries|office|reception|sales|quotes|admin|support|team)$/i.test(value.address.split('@')[0])) return false
  try {
    const a = new URL(website), b = new URL(value.sourceUrl)
    return ['https:', 'http:'].includes(b.protocol) && !b.username && !b.password && a.hostname.replace(/^www\./, '') === b.hostname.replace(/^www\./, '')
  } catch { return false }
}

export function appendResearchedBusinessEmail(notes: string | null, value: PublicBusinessEmail) {
  if (researchedBusinessEmail(notes)) return notes
  return [notes, 'Public email research (not marketing permission):', 'Verified public contact source: ' + value.sourceUrl, prefix + mailbox(value.address)].filter(Boolean).join('\n\n')
}

// Contact availability is a research filter, not an opt-in or delivery check.
export function hasEmailOnFile(prospect: { email?: string | null; notes?: string | null }) {
  return Boolean(researchedBusinessEmail(prospect.notes) || (prospect.email && !recipientIssue(prospect.email)))
}
