import { extractEmailAddresses } from './emailAddresses.ts'
import { extractPhoneNumbers } from './phoneNumbers.ts'

export function extractContactDetails(
  htmlSources: string[],
  scriptSources: string[],
  pageUrl: string,
  language: string | null,
) {
  const htmlEmails = extractEmailAddresses(htmlSources, pageUrl)
  return {
    emails: htmlEmails.length > 0 ? htmlEmails : extractEmailAddresses(scriptSources, pageUrl, true),
    phones: extractPhoneNumbers(htmlSources, pageUrl, language),
  }
}
