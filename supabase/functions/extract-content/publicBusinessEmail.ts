import { contactMatch, recipientIssue } from '../_shared/recipientQuality.ts'
import { extractEmailAddresses } from './emailAddresses.ts'

export type PublishedBusinessEmail = { address: string; sourceUrl: string }

// Restrict automated research to explicit generic, same-business-domain
// mailboxes on ordinary public HTML. Named staff and unrelated providers
// require separate human review; a published address is never opt-in.
export function publicBusinessEmail(pages: { html: string; finalUrl: string }[], website: string): PublishedBusinessEmail | undefined {
  for (const page of pages) {
    if (new URL(page.finalUrl).origin !== new URL(website).origin) continue
    const html = page.html.replace(/<!--[^]*?-->/g, ' ')
      .replace(/<(script|style|noscript|template)\b[^>]*>[^]*?<\/\1\s*>/gi, ' ')
    const address = extractEmailAddresses([html], website).find(email =>
      !recipientIssue(email) && contactMatch(email, website) === 'same' &&
      /^(info|hello|contact|enquiries|inquiries|office|reception|sales|quotes|admin|support|team)$/i.test(email.split('@')[0]),
    )
    if (address) return { address, sourceUrl: page.finalUrl }
  }
}
