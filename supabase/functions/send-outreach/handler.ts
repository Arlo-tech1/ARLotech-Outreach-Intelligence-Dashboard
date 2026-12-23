import { hasDuplicateMailboxes, mailbox, recipientIssue } from '../_shared/recipientQuality.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { outreachEmailHtml, sentEmailBody } from '../_shared/outreachEmailTemplate.ts'
import { createUnsubscribeToken, UNSUBSCRIBE_CONFIRMATION_URL } from '../_shared/unsubscribe.ts'
import { formatSenderAddress, hasActionableWebsiteFinding, resolveReplyToAddress } from './eligibility.ts'
import { getOutreachErrorMessage } from './errorMessage.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const MAX_BATCH_SIZE = 10
const MAX_DAILY_SENDS = 50
const MAX_ATTACHMENT_BASE64_LENGTH = 700_000
const MAX_BATCH_ATTACHMENT_LENGTH = 4_500_000
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const REPORT_ATTACHMENT_CLAIM = /your website review is attached|please see the attached|attached\s+pdf|(?:attached|attaching)\b.{0,50}\b(?:pdf|website review|website report)\b|\b(?:pdf|website review|website report)\b.{0,50}\b(?:attached|attaching)\b/i

interface OutreachAttachment {
  filename: string
  content: string
}

interface InlineLogo {
  filename: 'arlotech-logo.png'
  content: string
}

interface OutreachEmail {
  campaign_id?: string | null
  prospect_id?: string
  recipient_email?: string
  expected_recipient?: string
  manual?: boolean
  subject: string
  body: string
  attachment?: OutreachAttachment
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

function websiteHost(website: string) {
  const normalized = /^https?:\/\//i.test(website) ? website : `https://${website}`
  return new URL(normalized).hostname.replace(/^www\./i, '').toLowerCase()
}

function escapeIlikePattern(value: string) {
  return value.replace(/[\\%_]/g, (character) => `\\${character}`)
}

async function createIdempotencyKey(userId: string, batchId: string, identifier: string) {
  const value = new TextEncoder().encode(`${userId}:${batchId}:${identifier}`)
  const digest = await crypto.subtle.digest('SHA-256', value)
  const hexDigest = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${userId}-${batchId}-${hexDigest}`
}

export async function handleOutreach(req: Request, worker?: { userId: string; client: ReturnType<typeof createClient>; authorizeSend: () => Promise<boolean> }) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405)

  try {
    const authorization = req.headers.get('Authorization')
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
    if (!token && !worker) return jsonResponse({ error: 'Sign in before sending outreach.' }, 401)

    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const supabaseKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')
    const resendApiKey = Deno.env.get('RESEND_API_KEY')
    const fromEmail = Deno.env.get('RESEND_FROM_EMAIL')
    const configuredReplyTo = Deno.env.get('OUTREACH_REPLY_TO_EMAIL')?.trim()
    const postalAddress = Deno.env.get('OUTREACH_POSTAL_ADDRESS')
    const unsubscribeSecret = Deno.env.get('OUTREACH_UNSUBSCRIBE_SECRET')
    if (!supabaseUrl || !supabaseKey) throw new Error('Supabase function authentication is not configured.')
    if (!resendApiKey || !fromEmail) {
      throw new Error('Set RESEND_API_KEY and RESEND_FROM_EMAIL as Supabase function secrets before sending.')
    }
    if (!postalAddress?.trim()) {
      throw new Error('Set OUTREACH_POSTAL_ADDRESS as a Supabase function secret before sending commercial outreach.')
    }
    if (!unsubscribeSecret || unsubscribeSecret.length < 32) {
      throw new Error('Set OUTREACH_UNSUBSCRIBE_SECRET to a random value of at least 32 characters before sending outreach.')
    }
    const replyTo = resolveReplyToAddress(configuredReplyTo ?? null, fromEmail)
    if (!replyTo) {
      throw new Error('Set OUTREACH_REPLY_TO_EMAIL to a valid reply address before sending outreach.')
    }

    // worker is only provided by the private one-use job runner, never from HTTP input.
    const supabase = worker?.client ?? createClient(supabaseUrl, supabaseKey, {
      global: { headers: { Authorization: authorization! } },
    })
    let userId: string
    if (worker) {
      userId = worker.userId
    } else {
      const { data: userData, error: authError } = await supabase.auth.getUser(token)
      if (authError || !userData.user) return jsonResponse({ error: 'Your session is invalid or expired.' }, 401)
      userId = userData.user.id
    }

    const body = await req.json()
    if (body?.minimalFormat !== undefined && typeof body.minimalFormat !== 'boolean') {
      return jsonResponse({ error: 'The email format setting is invalid.' }, 400)
    }
    const minimalFormat = body?.minimalFormat === true
    const senderName = typeof body?.senderName === 'string' ? body.senderName.trim() : ''
    if (
      body?.senderName != null &&
      (typeof body.senderName !== 'string' ||
        body.senderName.length > 100 ||
        /[\r\n]/.test(body.senderName))
    ) {
      return jsonResponse({ error: 'The sender name is invalid.' }, 400)
    }
    const inlineLogo: InlineLogo | null = body?.inlineLogo == null
      ? null
      : body.inlineLogo &&
          typeof body.inlineLogo === 'object' &&
          body.inlineLogo.filename === 'arlotech-logo.png' &&
          typeof body.inlineLogo.content === 'string' &&
          body.inlineLogo.content.length <= 100_000 &&
          /^[A-Za-z0-9+/]+={0,2}$/.test(body.inlineLogo.content)
        ? body.inlineLogo as InlineLogo
        : null
    if (body?.inlineLogo != null && !inlineLogo) {
      return jsonResponse({ error: 'The Arlotech logo attachment is invalid.' }, 400)
    }
    if (minimalFormat && inlineLogo) {
      return jsonResponse({ error: 'Plain-text emails cannot include the Arlotech logo.' }, 400)
    }
    const manualMode = body?.manualEmail !== undefined
    if (worker && manualMode) return jsonResponse({ error: 'Worker cannot use manual recipients.' }, 403)
    const batchId = body?.batchId
    if (body?.complianceConfirmed !== true) {
      return jsonResponse({ error: 'Confirm that you reviewed the recipients and have a lawful basis to contact them.' }, 400)
    }
    if (typeof batchId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(batchId)) {
      return jsonResponse({ error: 'The send batch identifier is invalid. Prepare the preview again.' }, 400)
    }
    let emails: OutreachEmail[]
    if (manualMode) {
      const manualEmail = body.manualEmail
      if (
        !manualEmail ||
        typeof manualEmail !== 'object' ||
        typeof manualEmail.recipient_email !== 'string' ||
        manualEmail.recipient_email.length > 254 ||
        typeof manualEmail.subject !== 'string' ||
        typeof manualEmail.body !== 'string'
      ) {
        return jsonResponse({ error: 'Enter a recipient email, subject, and message.' }, 400)
      }
      emails = [{
        manual: true,
        recipient_email: manualEmail.recipient_email.trim().toLowerCase(),
        subject: manualEmail.subject,
        body: manualEmail.body,
      }]
      if (body.emails !== undefined) {
        return jsonResponse({ error: 'Send either a manual email or a prospect batch, not both.' }, 400)
      }
    } else {
      emails = body?.emails as OutreachEmail[]
      if (!Array.isArray(emails) || emails.length === 0 || emails.length > MAX_BATCH_SIZE) {
        return jsonResponse({ error: `Choose between 1 and ${MAX_BATCH_SIZE} prospects per batch.` }, 400)
      }
    }
    if (!manualMode && emails.some(email => email?.manual)) {
      return jsonResponse({ error: 'Send a manual email separately.' }, 400)
    }
    const prospectEmails = emails.filter((email) => !email?.manual)
    if (new Set(prospectEmails.map((email) => email?.prospect_id)).size !== prospectEmails.length) {
      return jsonResponse({ error: 'A prospect can only appear once in a batch.' }, 400)
    }
    let attachmentPayloadSize = 0
    for (const email of emails) {
      if (
        !email ||
        (email.manual
          ? typeof email.recipient_email !== 'string' ||
            email.recipient_email.length > 254 ||
            !EMAIL_PATTERN.test(email.recipient_email)
          : typeof email.prospect_id !== 'string' || !email.prospect_id) ||
        typeof email.subject !== 'string' ||
        !email.subject.trim() ||
        email.subject.length > 200 ||
        typeof email.body !== 'string' ||
        !email.body.trim() ||
        email.body.length > 12_000
      ) {
        return jsonResponse({ error: 'Every email must include a valid recipient, subject, and message.' }, 400)
      }
      if (email.manual && email.attachment !== undefined) {
        return jsonResponse({ error: 'Manual emails cannot include website report attachments.' }, 400)
      }
      if (minimalFormat && email.attachment !== undefined) {
        return jsonResponse({ error: 'Plain-text first-contact emails cannot include a website report PDF.' }, 400)
      }
      if (!email.attachment && REPORT_ATTACHMENT_CLAIM.test(email.body)) {
        return jsonResponse({ error: 'Remove the website report attachment claim or include the matching PDF.' }, 400)
      }
      if (email.attachment !== undefined) {
        if (
          typeof email.attachment.filename !== 'string' ||
          !/^[a-z0-9][a-z0-9._-]{0,100}\.pdf$/i.test(email.attachment.filename) ||
          typeof email.attachment.content !== 'string' ||
          !/^[A-Za-z0-9+/]+={0,2}$/.test(email.attachment.content) ||
          email.attachment.content.length > MAX_ATTACHMENT_BASE64_LENGTH
        ) {
          return jsonResponse({ error: 'A website report attachment is invalid or too large.' }, 400)
        }
        attachmentPayloadSize += email.attachment.content.length
      }
    }
    if (attachmentPayloadSize > MAX_BATCH_ATTACHMENT_LENGTH) {
      return jsonResponse({ error: 'The combined report attachments are too large. Send a smaller batch.' }, 413)
    }

    const campaigns = new Set<string>()
    for (const email of prospectEmails) {
      if (email.campaign_id == null) continue
      if (typeof email.campaign_id !== 'string' || !/^[a-f0-9-]{36}$/i.test(email.campaign_id)) {
        return jsonResponse({ error: 'Select a valid campaign.' }, 400)
      }
      campaigns.add(email.campaign_id)
    }
    if (campaigns.size) {
      const { data, error } = await supabase.from('campaigns').select('id')
        .eq('user_id', userId).in('id', [...campaigns])
      if (error || data?.length !== campaigns.size) {
        return jsonResponse({ error: 'A selected campaign is unavailable. Refresh and review the drafts.' }, 422)
      }
    }

    const prospectIds = emails.flatMap((email) => email.prospect_id ? [email.prospect_id] : [])
    const { data: prospects, error: prospectError } = prospectIds.length
      ? await supabase
          .from('prospects')
          .select('id, user_id, business_name, email, website, do_not_contact, status')
          .eq('user_id', userId)
          .in('id', prospectIds)
      : { data: [], error: null }
    if (prospectError) throw prospectError

    const prospectById = new Map((prospects ?? []).map((prospect) => [prospect.id, prospect]))
    // Resolve destinations from owned rows. A preview is a comparison value only.
    const reviewedAddresses = emails.map(email => email.manual
      ? email.recipient_email
      : prospectById.get(email.prospect_id!)?.email)
    if (hasDuplicateMailboxes(reviewedAddresses)) {
      return jsonResponse({ error: 'Two selected prospects share an email address. Choose one per mailbox.' }, 422)
    }
    if (emails.some((email, index) => !email.manual && email.expected_recipient !== undefined &&
      (typeof email.expected_recipient !== 'string' || mailbox(email.expected_recipient) !== mailbox(reviewedAddresses[index])))) {
      return jsonResponse({ error: 'A recipient changed after review. Refresh and check the addresses again.' }, 409)
    }
    const normalizedEmails = reviewedAddresses.map(mailbox).filter(Boolean)
    const { data: suppressedRows, error: suppressionError } = normalizedEmails.length
      ? await supabase
          .from('suppression_list')
          .select('normalized_email')
          .eq('user_id', userId)
          .in('normalized_email', normalizedEmails)
      : { data: [], error: null }
    if (suppressionError) throw suppressionError
    const suppressedEmails = new Set((suppressedRows ?? []).map((row) => row.normalized_email.toLowerCase()))

    // A duplicate prospect must not override a restriction on the same mailbox.
    const doNotContactEmails = new Set<string>()
    await Promise.all(normalizedEmails.map(async recipient => {
      const { data, error } = await supabase.from('prospects').select('id')
        .eq('user_id', userId).or('do_not_contact.eq.true,status.eq."Do Not Contact"')
        .ilike('email', escapeIlikePattern(recipient)).limit(1)
      if (error) throw error
      if (data?.length) doNotContactEmails.add(recipient)
    }))

    const websiteProspectIds = (prospects ?? []).filter((prospect) => !!prospect.website).map((prospect) => prospect.id)
    const { data: analyses, error: analysisError } = websiteProspectIds.length
      ? await supabase
          .from('website_analyses')
          .select('prospect_id, website_url, findings, analysis_details')
          .eq('user_id', userId)
          .eq('analysis_status', 'completed')
          .in('prospect_id', websiteProspectIds)
          .order('analyzed_at', { ascending: false, nullsFirst: false })
      : { data: [], error: null }
    if (analysisError) throw analysisError
    const analysesByProspect = new Map<string, Array<{
      website_url: string
      findings: unknown
      analysis_details: { optimization_opportunities?: unknown } | null
    }>>()
    for (const analysis of analyses ?? []) {
      if (analysis.prospect_id && analysis.website_url) {
        const websites = analysesByProspect.get(analysis.prospect_id) ?? []
        websites.push(analysis)
        analysesByProspect.set(analysis.prospect_id, websites)
      }
    }

    const { count: dailySendCount, error: dailyCountError } = await supabase
      .from('email_messages')
      .select('id', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('direction', 'outbound')
      .in('status', ['sent', 'delivery_delayed', 'delivered', 'bounced', 'complained', 'suppressed', 'failed'])
      .gte('sent_at', new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString())
    if (dailyCountError) throw dailyCountError
    if ((dailySendCount ?? 0) + emails.length > MAX_DAILY_SENDS) {
      return jsonResponse(
        { error: `This account is limited to ${MAX_DAILY_SENDS} outreach emails per rolling 24 hours.` },
        429,
      )
    }

    const results: Array<{
      prospect_id: string | null
      recipient_email: string
      business_name: string
      status: 'sent' | 'skipped' | 'failed'
      error?: string
      tracking_error?: string
    }> = []

    for (const [index, email] of emails.entries()) {
      const prospect = email.prospect_id ? prospectById.get(email.prospect_id) : null
      const recipient = email.manual
        ? email.recipient_email
        : prospect?.email?.trim().toLowerCase()
      const result = {
        prospect_id: email.prospect_id ?? null,
        recipient_email: recipient ?? '',
        business_name: prospect?.business_name ?? recipient ?? 'Unknown prospect',
        status: 'skipped' as 'sent' | 'skipped' | 'failed',
      }
      if (!email.manual && !prospect) {
        results.push({ ...result, error: 'Prospect not found or not owned by this account.' })
        continue
      }
      if (prospect?.do_not_contact || prospect?.status === 'Do Not Contact') {
        results.push({ ...result, error: 'This prospect is marked Do Not Contact.' })
        continue
      }
      if (!recipient || !EMAIL_PATTERN.test(recipient)) {
        results.push({ ...result, error: 'Prospect has no valid email address.' })
        continue
      }
      if (suppressedEmails.has(recipient)) {
        results.push({ ...result, error: 'This email is on the suppression list.' })
        continue
      }
      if (doNotContactEmails.has(recipient)) {
        results.push({ ...result, error: 'This address belongs to a prospect marked Do Not Contact.' })
        continue
      }

      const issue = recipientIssue(recipient)
      if (issue) {
        results.push({ ...result, error: issue })
        continue
      }

      const latestInboundQuery = supabase
        .from('email_messages')
        .select('received_at, created_at')
        .eq('user_id', userId)
        .eq('direction', 'inbound')
      const latestOutboundQuery = supabase
        .from('email_messages')
        .select('id, thread_id, sent_at, created_at')
        .eq('user_id', userId)
        .eq('direction', 'outbound')
        .in('status', ['sent', 'delivery_delayed', 'delivered'])
      const [latestInboundResult, latestOutboundResult, addressReply] = await Promise.all([
        (prospect
          ? latestInboundQuery.eq('prospect_id', prospect.id)
          : latestInboundQuery.eq('sender_email', recipient))
          .order('received_at', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false, nullsFirst: false })
          .limit(1)
          .maybeSingle(),
        (prospect
          ? latestOutboundQuery.eq('prospect_id', prospect.id)
          : latestOutboundQuery.eq('recipient_email', recipient))
          .order('sent_at', { ascending: false, nullsFirst: false })
          .order('created_at', { ascending: false, nullsFirst: false })
          .limit(1)
          .maybeSingle(),
        prospect ? supabase.from('email_messages').select('id').eq('user_id', userId)
          .eq('direction', 'inbound').eq('sender_email', recipient).limit(1).maybeSingle()
          : Promise.resolve({ data: null, error: null }),
      ])
      if (latestInboundResult.error || latestOutboundResult.error || addressReply.error) {
        console.error('Could not verify the latest email conversation.', latestInboundResult.error?.message, latestOutboundResult.error?.message)
        results.push({ ...result, error: 'Could not verify recent reply status. Try again before sending.' })
        continue
      }
      const latestInbound = latestInboundResult.data
      const latestOutbound = latestOutboundResult.data
      if (latestInbound || addressReply.data) {
        results.push({ ...result, error: 'This prospect has replied. Continue the conversation from Replies; new outreach emails are blocked after an inbound response.' })
        continue
      }
      if (prospect) {
        const websiteAudits = analysesByProspect.get(prospect.id) ?? []
        const currentWebsiteAudit = prospect.website
          ? websiteAudits.find((audit) => {
              try {
                return websiteHost(prospect.website) === websiteHost(audit.website_url)
              } catch {
                return false
              }
            })
          : undefined
        if (prospect.website && !currentWebsiteAudit) {
          results.push({ ...result, error: 'Complete a website audit before sending this website-specific email.' })
          continue
        }
        if (prospect.website && !hasActionableWebsiteFinding(currentWebsiteAudit)) {
          results.push({
            ...result,
            error: 'The website review found no confirmed customer issue worth discussing, so this email was not sent.',
          })
          continue
        }
        if (email.attachment && !prospect.website) {
          results.push({ ...result, error: 'A website report cannot be attached to a no-website introduction.' })
          continue
        }
      }

      let threadId: string | null = null
      if (prospect) {
        threadId = latestOutbound?.thread_id ?? latestOutbound?.id ?? null
      }

      const unsubscribeToken = await createUnsubscribeToken(userId, recipient, unsubscribeSecret)
      const unsubscribePageUrl = new URL(UNSUBSCRIBE_CONFIRMATION_URL)
      unsubscribePageUrl.searchParams.set('token', unsubscribeToken)
      const unsubscribeLink = unsubscribePageUrl.toString()
      const oneClickUnsubscribeUrl = new URL('/functions/v1/unsubscribe', supabaseUrl)
      oneClickUnsubscribeUrl.searchParams.set('token', unsubscribeToken)
      const sentBody = sentEmailBody(email.body, postalAddress, unsubscribeLink)
      if (worker && !(await worker.authorizeSend())) {
        results.push({ ...result, error: 'Worker consent or reviewed draft changed; message withheld.' })
        continue
      }
      const resendResponse = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': await createIdempotencyKey(userId, batchId, prospect?.id ?? recipient),
        },
        body: JSON.stringify({
          from: formatSenderAddress(senderName, fromEmail),
          reply_to: replyTo,
          to: [recipient],
          subject: email.subject.trim(),
          headers: {
            'List-Unsubscribe': `<${oneClickUnsubscribeUrl.toString()}>`,
            'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
          },
          text: sentBody,
          ...(!minimalFormat
            ? { html: outreachEmailHtml(email.body, postalAddress, unsubscribeLink, !!inlineLogo, senderName) }
            : {}),
          ...((inlineLogo || email.attachment)
            ? {
                attachments: [
                  ...(inlineLogo
                    ? [{
                        filename: inlineLogo.filename,
                        content: inlineLogo.content,
                        content_type: 'image/png',
                        content_id: 'arlotech-logo',
                      }]
                    : []),
                  ...(email.attachment
                    ? [{
                        filename: email.attachment.filename,
                        content: email.attachment.content,
                      }]
                    : []),
                ],
              }
            : {}),
        }),
      })
      const resendBody = await resendResponse.json().catch(() => ({}))
      if (!resendResponse.ok || typeof resendBody?.id !== 'string') {
        const detail =
          typeof resendBody?.message === 'string'
            ? resendBody.message
            : `Resend rejected the message (${resendResponse.status}).`
        results.push({ ...result, status: 'failed', error: detail })
        continue
      }
      const sentAt = new Date().toISOString()
      const messageId = crypto.randomUUID()
      const { error: messageError } = await supabase.from('email_messages').insert({
        id: messageId,
        thread_id: threadId ?? messageId,
        campaign_id: email.campaign_id ?? null,
        user_id: userId,
        prospect_id: prospect?.id ?? null,
        recipient_email: recipient,
        sender_email: formatSenderAddress(senderName, fromEmail),
        provider: 'resend',
        provider_message_id: resendBody.id,
        direction: 'outbound',
        subject: email.subject.trim(),
        body: sentBody,
        status: 'sent',
        sent_at: sentAt,
      })
      const trackingErrors: string[] = []
      if (messageError) trackingErrors.push(`message history: ${messageError.message}`)

      if (prospect) {
        const { error: contactTimestampError } = await supabase
          .from('prospects')
          .update({ last_contacted_at: sentAt })
          .eq('id', prospect.id)
          .eq('user_id', userId)
        if (contactTimestampError) trackingErrors.push(`last contacted timestamp: ${contactTimestampError.message}`)
        if (prospect.status === 'New') {
          const { error: prospectStatusError } = await supabase
            .from('prospects')
            .update({ status: 'Contacted' })
            .eq('id', prospect.id)
            .eq('user_id', userId)
            .eq('status', 'New')
          if (prospectStatusError) trackingErrors.push(`prospect status: ${prospectStatusError.message}`)
        }
      }

      const { error: activityError } = await supabase.from('activity_logs').insert({
        user_id: userId,
        prospect_id: prospect?.id ?? null,
        event_type: 'email_sent',
        description: `${email.manual ? 'Manual email' : 'Outreach email'} sent to ${recipient} via Resend.`,
        campaign_id: email.campaign_id ?? null,
        metadata: { provider_message_id: resendBody.id, recipient_email: recipient },
      })
      if (activityError) trackingErrors.push(`activity log: ${activityError.message}`)

      results.push({
        ...result,
        status: 'sent',
        ...(trackingErrors.length ? { tracking_error: trackingErrors.join('; ') } : {}),
      })
      if (index < emails.length - 1) await new Promise((resolve) => setTimeout(resolve, 600))
    }

    return manualMode ? jsonResponse({ result: results[0] }) : jsonResponse({ results })
  } catch (error) {
    console.error('send-outreach failed:', error)
    return jsonResponse({ error: getOutreachErrorMessage(error) }, 500)
  }
}
