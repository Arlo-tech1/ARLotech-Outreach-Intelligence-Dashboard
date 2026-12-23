const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export type ResendTrackedEmailEvent =
  | 'email.opened'
  | 'email.received'
  | 'email.delivered'
  | 'email.delivery_delayed'
  | 'email.failed'
  | 'email.bounced'
  | 'email.complained'
  | 'email.suppressed'

export type ResendNotificationEvent = 'email.opened' | 'email.received'

export function trackedEmailEventType(value: unknown): ResendTrackedEmailEvent | null {
  return value === 'email.opened' ||
    value === 'email.received' ||
    value === 'email.delivered' ||
    value === 'email.delivery_delayed' ||
    value === 'email.failed' ||
    value === 'email.bounced' ||
    value === 'email.complained' ||
    value === 'email.suppressed'
    ? value
    : null
}

export function providerEmailStatus(eventType: ResendTrackedEmailEvent) {
  switch (eventType) {
    case 'email.delivered':
      return 'delivered'
    case 'email.delivery_delayed':
      return 'delivery_delayed'
    case 'email.failed':
      return 'failed'
    case 'email.bounced':
      return 'bounced'
    case 'email.complained':
      return 'complained'
    case 'email.suppressed':
      return 'suppressed'
    default:
      return null
  }
}

const EMAIL_STATUS_RANK: Record<string, number> = {
  sent: 1,
  delivery_delayed: 2,
  delivered: 3,
  bounced: 4,
  suppressed: 4,
  complained: 5,
  failed: 5,
}

export function shouldApplyProviderEmailStatus(currentStatus: string, nextStatus: string) {
  return (EMAIL_STATUS_RANK[nextStatus] ?? 0) > (EMAIL_STATUS_RANK[currentStatus] ?? 0)
}

export function isTrustedPushEndpoint(value: string) {
  let endpoint: URL
  try {
    endpoint = new URL(value)
  } catch {
    return false
  }

  const hostname = endpoint.hostname.toLowerCase()
  const trustedHost =
    hostname === 'fcm.googleapis.com' ||
    hostname === 'updates.push.services.mozilla.com' ||
    hostname === 'push.services.mozilla.com' ||
    hostname === 'web.push.apple.com' ||
    hostname.endsWith('.notify.windows.com')
  return endpoint.protocol === 'https:' &&
    (!endpoint.port || endpoint.port === '443') &&
    !endpoint.username &&
    !endpoint.password &&
    trustedHost
}

export function notificationContent(
  eventType: ResendNotificationEvent,
  emailId: string,
  subject: string,
  senderEmail = '',
) {
  return eventType === 'email.opened'
    ? {
        source_key: `resend:${eventType}:${emailId}`,
        title: 'Possible email open',
        body: `Resend recorded a possible open for "${subject || 'your email'}". Email privacy tools can trigger opens automatically.`,
      }
    : {
        source_key: `resend:${eventType}:${emailId}`,
        title: 'New reply received',
        body: `${senderEmail || 'A prospect'} replied${subject ? `: ${subject}` : '.'}`,
      }
}

function decodeHtmlCodePoint(value: string, radix: number) {
  const codePoint = Number.parseInt(value, radix)
  return Number.isInteger(codePoint) && codePoint >= 0 && codePoint <= 0x10ffff
    ? String.fromCodePoint(codePoint)
    : ''
}

export function htmlToText(html: string) {
  return html
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>|<\/(div|p|li|tr|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#(\d+);/g, (_, code: string) => decodeHtmlCodePoint(code, 10))
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => decodeHtmlCodePoint(code, 16))
    .replace(/[ \t]*\n[ \t]*/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

export function normalizedEmail(value: unknown) {
  if (typeof value !== 'string') return null
  const trimmedValue = value.trim()
  const mailbox = trimmedValue.match(/<\s*([^<>]+?)\s*>/)
  const email = (mailbox?.[1] ?? trimmedValue).trim().toLowerCase()
  return email.length <= 254 && EMAIL_PATTERN.test(email) ? email : null
}

// A fast webhook can arrive before the sender has committed the outbound row.
// Only ask for retries during a short window so unrelated mail is acknowledged.
export function retryUnmatchedEvent(createdAt: string | undefined, now = Date.now()) {
  const age = now - Date.parse(createdAt || '')
  return Number.isFinite(age) && age >= -60_000 && age < 10 * 60_000
}

export function validatedDeliveryStatus(
  saved: { provider_message_id: string; recipient_email: string; status: string },
  provider: { id: string; to?: string[]; last_event?: string },
) {
  const recipient = normalizedEmail(saved.recipient_email)
  if (provider.id !== saved.provider_message_id || !recipient ||
    !Array.isArray(provider.to) || !provider.to.some(to => normalizedEmail(to) === recipient)) return null
  const type = trackedEmailEventType('email.' + provider.last_event)
  const next = type && providerEmailStatus(type)
  return next && shouldApplyProviderEmailStatus(saved.status, next) ? next : null
}

// Preserve the provider classification even when the webhook omits the SMTP text.
export function bounceReason(detail?: { type?: string; subType?: string; message?: string }) {
  const clean = (value: unknown) => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
  const kind = [clean(detail?.type), clean(detail?.subType)].filter(Boolean).join(' / ')
  const text = clean(detail?.message)
  return [kind && 'Bounce (' + kind + ')', text].filter(Boolean).join(' · ').slice(0, 500)
    || 'Resend reported a bounce without a reason.'
}
