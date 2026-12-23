export type ProspectSignals = {
  business_name: string
  email?: string | null
  website?: string | null
  business_category?: string | null
  status: string
  do_not_contact?: boolean | null
  created_at?: string | null
}

export type AuditSignals = {
  overall_score?: number | null
  performance_score?: number | null
  seo_score?: number | null
  accessibility_score?: number | null
  best_practices_score?: number | null
}

const SUPPRESSED = new Set(['do not contact', 'not interested', 'won', 'lost', 'unsubscribed', 'opted out'])

/** Opportunity priority, not a prediction that a prospect will buy. */
export function scoreProspectOpportunity(prospect: ProspectSignals, audit?: AuditSignals) {
  if (prospect.do_not_contact || SUPPRESSED.has(prospect.status.trim().toLowerCase())) {
    return { score: 0, eligible: false, factors: ['Suppressed from outreach'], recommendation: 'Do not contact' }
  }
  let score = 25
  const factors: string[] = []
  if (!prospect.website?.trim()) { score += 30; factors.push('No website recorded: potential website project') }
  else if (audit?.overall_score != null) {
    const health = Math.max(0, Math.min(100, audit.overall_score))
    const points = Math.round(Math.max(0, 75 - health) * 0.45)
    score += points
    if (points) factors.push(`Website health ${health}/100: ${points} opportunity points`)
  } else { score += 7; factors.push('Website recorded; audit not available') }
  if (audit) {
    const categories = [audit.performance_score, audit.seo_score, audit.accessibility_score, audit.best_practices_score].filter((v): v is number => typeof v === 'number')
    const weak = categories.filter(v => v < 60).length
    score += Math.min(12, weak * 3)
    if (weak) factors.push(`${weak} measured audit categories below 60`)
  }
  if (prospect.email?.trim()) { score += 8; factors.push('Email address recorded') }
  if (prospect.business_category?.trim()) { score += 5; factors.push('Business category recorded') }
  const status = prospect.status.toLowerCase()
  if (['interested', 'meeting booked', 'replied'].includes(status)) { score += 20; factors.push('Existing engagement recorded') }
  else if (['new', 'ready for outreach'].includes(status)) { score += 5; factors.push('Available for initial outreach') }
  score = Math.max(0, Math.min(100, score))
  const recommendation = !prospect.email ? 'Find a verified contact address' : !prospect.website ? 'Offer a website discovery conversation' : !audit ? 'Run a website audit before pitching' : (audit.overall_score ?? 100) < 60 ? 'Prioritize a focused improvement proposal' : status === 'interested' || status === 'replied' ? 'Respond personally and advance the conversation' : 'Review evidence and send a relevant introduction'
  return { score, eligible: true, factors, recommendation }
}

export type ConversationSignals = { status: string; do_not_contact?: boolean; latestInbound?: string | null; latestOutboundAt?: string | null; bounced?: boolean; complained?: boolean }

export type ReplyIntent = 'opt_out' | 'negative' | 'pricing' | 'meeting' | 'positive' | 'unclear'

/** Conservative keyword triage. It highlights replies for a person to review; it is not a sentiment model. */
export function classifyReplyIntent(message: string | null | undefined): ReplyIntent {
  const text = message?.trim().toLowerCase() || ''
  if (!text) return 'unclear'
  if (/\b(stop|unsubscribe|remove me|take me off|do not contact|don't contact|no more emails|opt[ -]?out)\b/i.test(text)) return 'opt_out'
  if (/\b(not interested|no thanks|no thank you|not a fit|not looking|already have (a |an )?(provider|agency|website)|not right now)\b/i.test(text)) return 'negative'
  if (/\b(price|pricing|cost|quote|how much|budget)\b/i.test(text)) return 'pricing'
  if (/\b(call|meet|meeting|schedule|book a time|availability|calendar)\b/i.test(text)) return 'meeting'
  if (/\b(interested|sounds good|tell me more|more information|more details|send (me )?(the )?(details|information|proposal)|share (the )?(details|proposal))\b/i.test(text)) return 'positive'
  return 'unclear'
}

export function recommendNextOutreachAction(signals: ConversationSignals) {
  const status = signals.status.toLowerCase()
  if (signals.do_not_contact || ['do not contact', 'unsubscribed', 'opted out', 'not interested', 'won', 'lost'].includes(status)) return { action: 'Stop outreach', reason: 'Suppression or terminal CRM status', safeToDraft: false }
  if (signals.complained || signals.bounced) return { action: 'Pause and investigate', reason: signals.complained ? 'Complaint recorded' : 'Bounce recorded; verify address and provider event', safeToDraft: false }
  if (status === 'meeting booked') return { action: 'Prepare for the meeting', reason: 'Do not send another automated sales follow-up', safeToDraft: false }
  if (signals.latestInbound) {
    const intent = classifyReplyIntent(signals.latestInbound)
    if (intent === 'opt_out') return { action: 'Stop outreach', reason: 'The message appears to ask for no further email; review it and record suppression', safeToDraft: false }
    if (intent === 'negative') return { action: 'Stop follow-up', reason: 'The reply signals no current interest; review it and do not send another pitch', safeToDraft: false }
    if (intent === 'pricing') return { action: 'Prepare a pricing response', reason: 'The prospect asked about price, cost, a quote, or budget', safeToDraft: true }
    if (intent === 'meeting') return { action: 'Offer a conversation time', reason: 'The prospect mentioned a call, meeting, or scheduling', safeToDraft: true }
    if (intent === 'positive') return { action: 'Prepare a personal response', reason: 'The reply signals interest or asks for more information', safeToDraft: true }
    return { action: 'Review and reply personally', reason: 'A reply exists; read the message before choosing a next step', safeToDraft: true }
  }
  if (!signals.latestOutboundAt) return { action: 'Prepare first outreach', reason: 'No outbound message timestamp is recorded', safeToDraft: true }
  const ageDays = (Date.now() - new Date(signals.latestOutboundAt).getTime()) / 86400000
  if (ageDays < 3) return { action: 'Wait', reason: 'Recent outreach; avoid premature follow-up', safeToDraft: false }
  if (ageDays < 8) return { action: 'Consider a gentle follow-up', reason: 'No reply recorded after several days', safeToDraft: true }
  return { action: 'Review before another follow-up', reason: 'Older outreach; check prior attempts and relevance', safeToDraft: true }
}

export function assessEmailQuality(input: { subject: string; body: string; businessName?: string; recipient?: string; doNotContact?: boolean; duplicateRecently?: boolean }) {
  const subject = input.subject.trim(), body = input.body.trim(), lower = body.toLowerCase()
  const checks = [
    { label: 'Recipient available', pass: Boolean(input.recipient?.trim()), severity: 'error' as const },
    { label: 'Subject is concise', pass: subject.length > 0 && subject.length <= 80, severity: 'warning' as const },
    { label: 'Business-specific reference', pass: Boolean(input.businessName && lower.includes(input.businessName.toLowerCase())), severity: 'warning' as const },
    { label: 'Clear next-step question', pass: /\?/.test(body), severity: 'warning' as const },
    { label: 'Appropriate length', pass: body.split(/\s+/).filter(Boolean).length >= 55 && body.split(/\s+/).filter(Boolean).length <= 220, severity: 'warning' as const },
    { label: 'No unsupported guarantee', pass: !/guarantee|will (double|triple)|guaranteed results/i.test(body), severity: 'error' as const },
    { label: 'No false attachment claim', pass: !/attached (is|are)|please see attached/i.test(body), severity: 'error' as const },
    { label: 'No recent duplicate', pass: !input.duplicateRecently, severity: 'error' as const },
    { label: 'Recipient not suppressed', pass: !input.doNotContact, severity: 'error' as const },
  ]
  const errors = checks.filter(c => !c.pass && c.severity === 'error').map(c => c.label)
  const warnings = checks.filter(c => !c.pass && c.severity === 'warning').map(c => c.label)
  const score = Math.round(checks.filter(c => c.pass).length / checks.length * 100)
  return { score, checks, errors, warnings, readyForReview: errors.length === 0 }
}

type HistoryItem = {
  id: string
  thread_id?: string | null
  prospect_id?: string | null
  direction: string
  status?: string | null
  received_at?: string | null
  sent_at?: string | null
}

/** A response closes only the question in its own conversation. */
export function pendingReplies<T extends HistoryItem>(messages: T[]) {
  const key = (row: T) => row.thread_id || row.prospect_id || row.id
  const answers = new Map<string, number>()
  for (const row of messages) {
    if (row.direction !== 'outbound' || !['sent', 'delivered', 'delivery_delayed'].includes(row.status || '')) continue
    const time = Date.parse(row.sent_at || '')
    if (Number.isFinite(time)) answers.set(key(row), Math.max(answers.get(key(row)) || 0, time))
  }
  const pending = new Map<string, T>()
  for (const row of messages) {
    if (!row.prospect_id || row.direction !== 'inbound') continue
    const time = Date.parse(row.received_at || '') || 0
    if (time && (answers.get(key(row)) || 0) > time) continue
    const current = pending.get(row.prospect_id)
    if (!current || time >= (Date.parse(current.received_at || '') || 0)) pending.set(row.prospect_id, row)
  }
  return pending
}
