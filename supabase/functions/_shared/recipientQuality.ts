// Pure checks shared by the dashboard, contact extractor and sender. No address
// or domain is sent to a verification service. A pass does not prove delivery.
const fileSuffix = /\.(?:png|jpe?g|gif|svg|webp|avif|ico|woff2?|ttf|css|js|map|pdf)$/i
const reserved = /(?:^|\.)(?:example\.(?:net|org|com)|example|invalid|localhost|test|local)$/i
const providers = new Set(['gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.uk', 'outlook.com',
  'outlook.co.uk', 'hotmail.com', 'hotmail.co.uk', 'icloud.com', 'live.com', 'live.co.uk',
  'proton.me', 'protonmail.com', 'aol.com', 'btinternet.com'])
const templateHosts = new Set(['domain.com', 'example.co.uk', 'company.com', 'yourdomain.com',
  'yourcompany.com', 'email.com', 'test.com', 'website.com', 'domain.co.uk'])
const sampleUser = /^(?:jane|john|john[._-]?doe|jane[._-]?doe|your(?:name|email)?|name|email|you|user|sample|example|test|someone|username|firstname[._-]lastname)$/

export function mailbox(value?: string | null) {
  return value?.trim().toLowerCase() || ''
}

const publicResearchPrefix = 'Public general/business-branded enquiries mailbox (research reference only): '

export function researchedRecipient(notes?: string | null): string | null {
  const line = notes?.split(/\r?\n/).find(text => text.startsWith(publicResearchPrefix))
  const value = mailbox(line?.slice(publicResearchPrefix.length))
  return value && !recipientIssue(value) ? value : null
}

export function prospectRecipient(prospect?: { email?: string | null; notes?: string | null } | null): string {
  return mailbox(prospect?.email) || researchedRecipient(prospect?.notes) || ''
}

export function claimsWebsiteReport(body: string): boolean {
  return /your website review is attached|please see the attached|\b(?:attached|attaching|attach|enclosed|enclosing)\b.{0,80}\b(?:review|report|pdf)\b|\b(?:review|report|pdf)\b.{0,80}\b(?:attached|enclosed)\b/i.test(body)
}

export function recipientIssue(value?: string | null): string | null {
  const address = mailbox(value)
  if (!address) return 'No email address'
  if (address.length > 254 || /[\r\n]/.test(value || '') || address.split('@').length !== 2) return 'Invalid email address'
  const [local, domain] = address.split('@')
  if (!local || local.length > 64 || local.startsWith('.') || local.endsWith('.') || local.includes('..') ||
    !/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+$/.test(local) ||
    !/\.(?:[a-z]{2,63}|xn--[a-z0-9-]+)$/.test(domain) ||
    domain.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    return 'Invalid email address'
  }
  if (fileSuffix.test(domain) || /^\d+x\./.test(domain) && /(?:sprite|logo|icon|image)/.test(local)) {
    return 'Looks like an image or asset filename'
  }
  if (reserved.test(domain) || (templateHosts.has(domain) && sampleUser.test(local))) {
    return 'Looks like a sample or placeholder address'
  }
  if (/\.hx$/.test(domain)) return 'Looks like an encoded address. Check the original website'
  if (/^(?:no[._-]?reply|do[._-]?not[._-]?reply|mailer-daemon|postmaster|bounce|bounces)(?:[+._-]|$)/.test(local)) {
    return 'Automated mailbox unsuitable for outreach'
  }
  if (/^(?:dpo|data[._-]?protection|privacy|abuse|gdpr)(?:[+._-]|$)/.test(local)) {
    return 'Privacy or abuse contact unsuitable for outreach'
  }
  if ((domain === 'godaddy.com' && local === 'filler') ||
    /(?:^|\.)(?:sentry\.io|sentry\.wixpress\.com|example\.wixsite\.com)$/.test(domain)) {
    return 'Hosting or monitoring service address'
  }
  return null
}

export function contactMatch(email: string, website?: string | null) {
  const domain = mailbox(email).split('@')[1]
  if (!domain || !website?.trim()) return 'unknown'
  try {
    const url = website.trim()
    const host = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url).hostname.replace(/^www\./, '').replace(/\.$/, '')
    if (host === domain || host.endsWith('.' + domain) || domain.endsWith('.' + host)) return 'same'
    return providers.has(domain) ? 'provider' : 'different'
  } catch {
    return 'unknown'
  }
}

export function hasDuplicateMailboxes(addresses: Array<string | null | undefined>) {
  const keys = addresses.map(mailbox).filter(Boolean)
  return new Set(keys).size !== keys.length
}

