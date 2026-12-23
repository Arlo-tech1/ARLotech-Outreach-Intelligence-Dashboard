import { contactMatch, mailbox, recipientIssue } from '../_shared/recipientQuality.ts'

const emailInText = /(?<![\w.!#$%&'*+/=?^_`{|}~@-])[a-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[a-z0-9.-]{1,253}\.[a-z]{2,63}(?![\w@-])/gi
const sampleHosts = new Set(['domain.com', 'email.com', 'example.co.uk', 'company.com', 'test.com', 'yourdomain.com', 'yourcompany.com'])

function decodeEntities(value: string) {
  return value.replace(/&#(?:x0*40|0*64);|&commat;/gi, '@')
    .replace(/&#(?:x0*2e|0*46);|&(?:period|dot);/gi, '.')
}

function mailtoValue(value: string) {
  const target = decodeEntities(value).split('?', 1)[0]
  try {
    return decodeURIComponent(target)
  } catch {
    return ''
  }
}

export function extractEmailAddresses(sources: string[], website?: string, bundle = false): string[] {
  const candidates = new Map<string, number>()
  const add = (raw: string, priority: number) => {
    const address = mailbox(raw)
    if (recipientIssue(address)) return
    const match = contactMatch(address, website)
    if (match !== 'same' && sampleHosts.has(address.split('@')[1])) return
    // Unrelated bundle strings often belong to dependencies or the site developer.
    if (bundle && match !== 'same' && match !== 'provider') return
    const rank = (match === 'same' ? 0 : match === 'provider' ? 4 : 8) + priority
    if (rank < (candidates.get(address) ?? Infinity)) candidates.set(address, rank)
  }

  for (const raw of sources) {
    if (bundle) {
      for (const m of raw.matchAll(/(?:mailto:|(?:contactEmail|email)\b["']?\s*[:=]\s*["'])([^"'<>\s]+)/gi)) add(mailtoValue(m[1]), 2)
      continue
    }
    const source = raw.replace(/<!--[\s\S]*?-->/g, ' ')
    const visible = source.replace(/<(script|style|noscript|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, ' ')
    // Only mailto links are contact addresses in attributes. Ignore placeholder
    // fields, filenames, tracking parameters and unrelated script variables.
    const text = decodeEntities(visible.replace(/<[^>]+>/g, ' '))
    for (const m of text.matchAll(emailInText)) add(m[0], 1)
    for (const m of visible.matchAll(/<a\b[^>]*?\shref\s*=\s*["']?mailto:([^"'<>\s]+)/gi)) add(mailtoValue(m[1]), website ? 0 : 1)
    for (const script of source.matchAll(/<script\b[^>]*\btype\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi)) {
      for (const m of script[1].matchAll(/"email"\s*:\s*"(?:mailto:)?([^"]+)"/gi)) add(mailtoValue(m[1]), 2)
    }
  }
  return [...candidates.keys()].sort((a,b) => candidates.get(a)! - candidates.get(b)!)
}
