import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { replyEmailHtml } from '../_shared/outreachEmailTemplate.ts'
import { resolveReplyToAddress } from '../send-outreach/eligibility.ts'
import { createReplyIdempotencyKey } from './helpers.ts'

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

type InlineLogoPayload = {
  filename: 'arlotech-logo.png'
  content: string
}

function isInlineLogoPayload(value: unknown): value is InlineLogoPayload {
  return !!value &&
    typeof value === 'object' &&
    'filename' in value &&
    value.filename === 'arlotech-logo.png' &&
    'content' in value &&
    typeof value.content === 'string' &&
    value.content.length <= 100_000 &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(value.content)
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  })
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (req.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405)

  try {
    const authorization = req.headers.get('Authorization')
    const token = authorization?.match(/^Bearer\s+(.+)$/i)?.[1]
    if (!token) return jsonResponse({ error: 'Sign in before sending a reply.' }, 401)

    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const supabaseKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY')
    const resendApiKey = Deno.env.get('RESEND_API_KEY')
    const fromEmail = Deno.env.get('RESEND_FROM_EMAIL')
    if (!supabaseUrl || !supabaseKey) throw new Error('Supabase function authentication is not configured.')
    if (!resendApiKey || !fromEmail) {
      throw new Error('Set RESEND_API_KEY and RESEND_FROM_EMAIL as Supabase function secrets before sending.')
    }

    const supabase = createClient(supabaseUrl, supabaseKey, {
      global: { headers: { Authorization: authorization } },
    })
    const { data: userData, error: authError } = await supabase.auth.getUser(token)
    if (authError || !userData.user) return jsonResponse({ error: 'Your session is invalid or expired.' }, 401)
    const userId = userData.user.id

    let body: unknown
    try {
      body = await req.json()
    } catch {
      return jsonResponse({ error: 'The reply request is not valid JSON.' }, 400)
    }
    if (
      !body ||
      typeof body !== 'object' ||
      !('messageId' in body) ||
      typeof body.messageId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.messageId) ||
      !('body' in body) ||
      typeof body.body !== 'string' ||
      !body.body.trim() ||
      body.body.length > 12_000
    ) {
      return jsonResponse({ error: 'Choose a received message and enter a reply of no more than 12,000 characters.' }, 400)
    }
    const inlineLogo = 'inlineLogo' in body
      ? isInlineLogoPayload(body.inlineLogo)
        ? body.inlineLogo
        : null
      : null
    if ('inlineLogo' in body && !inlineLogo) {
      return jsonResponse({ error: 'The Arlotech logo attachment is invalid.' }, 400)
    }

    const { data: inboundMessage, error: messageLookupError } = await supabase
      .from('email_messages')
      .select('id, prospect_id, sender_email, subject, thread_id, campaign_id')
      .eq('id', body.messageId)
      .eq('user_id', userId)
      .eq('direction', 'inbound')
      .maybeSingle()
    if (messageLookupError) throw messageLookupError
    if (!inboundMessage) return jsonResponse({ error: 'The received message was not found in your account.' }, 404)

    const recipient: string | undefined = inboundMessage.sender_email?.trim().toLowerCase()
    if (!recipient || !EMAIL_PATTERN.test(recipient)) {
      return jsonResponse({ error: 'This received message does not have a valid sender address.' }, 422)
    }

    const [suppression, excluded] = await Promise.all([
      supabase.from('suppression_list').select('id').eq('user_id', userId).eq('normalized_email', recipient).limit(1),
      supabase.from('prospects').select('id').eq('user_id', userId).or('do_not_contact.eq.true,status.eq."Do Not Contact"')
        .ilike('email', recipient.replace(/[\\%_]/g, c => '\\' + c)).limit(1),
    ])
    if (suppression.error || excluded.error) return jsonResponse({ error: 'Unable to check contact preferences.' }, 503)
    if (suppression.data?.length || excluded.data?.length) {
      return jsonResponse({ error: 'Replies are blocked by this recipient’s contact preferences.' }, 422)
    }

    const replyTo = resolveReplyToAddress(Deno.env.get('OUTREACH_REPLY_TO_EMAIL') ?? null, fromEmail)
    if (!replyTo) return jsonResponse({ error: 'The configured reply address is invalid.' }, 500)

    const subject = inboundMessage.subject?.trim() || 'your message'
    const replySubject = (/^re:/i.test(subject) ? subject : `Re: ${subject}`)
      .replace(/[\r\n]+/g, ' ')
      .slice(0, 200)
    const replyBody = body.body.trim()
    const resendResponse = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': await createReplyIdempotencyKey(userId, inboundMessage.id, replyBody),
      },
      body: JSON.stringify({
        from: fromEmail,
        reply_to: replyTo,
        to: [recipient],
        subject: replySubject,
        text: replyBody,
        html: replyEmailHtml(replyBody, !!inlineLogo),
        ...(inlineLogo
          ? {
              attachments: [{
                filename: inlineLogo.filename,
                content: inlineLogo.content,
                content_type: 'image/png',
                content_id: 'arlotech-logo',
              }],
            }
          : {}),
      }),
    })
    const resendBody = await resendResponse.json().catch(() => ({}))
    if (!resendResponse.ok || typeof resendBody?.id !== 'string') {
      const detail = typeof resendBody?.message === 'string'
        ? resendBody.message
        : `Resend rejected the reply (${resendResponse.status}).`
      return jsonResponse({ error: detail }, 502)
    }

    const { data: existingMessage, error: existingMessageError } = await supabase
      .from('email_messages')
      .select('id')
      .eq('user_id', userId)
      .eq('provider', 'resend')
      .eq('provider_message_id', resendBody.id)
      .maybeSingle()
    if (existingMessageError) console.error('Could not check existing reply history:', existingMessageError)
    if (existingMessage) {
      return jsonResponse({ sent: true, already_recorded: true })
    }

    const sentAt = new Date().toISOString()
    const { error: saveError } = await supabase.from('email_messages').insert({
      user_id: userId,
      campaign_id: inboundMessage.campaign_id ?? null,
      thread_id: inboundMessage.thread_id || inboundMessage.id,
      prospect_id: inboundMessage.prospect_id,
      recipient_email: recipient,
      sender_email: fromEmail,
      provider: 'resend',
      provider_message_id: resendBody.id,
      direction: 'outbound',
      subject: replySubject,
      body: replyBody,
      status: 'sent',
      sent_at: sentAt,
    })
    const trackingErrors: string[] = []
    if (saveError) trackingErrors.push(`message history: ${saveError.message}`)

    const { error: activityError } = await supabase.from('activity_logs').insert({
      user_id: userId,
      prospect_id: inboundMessage.prospect_id,
      event_type: 'email_replied',
      description: `Email reply sent to ${recipient} via Resend.`,
      campaign_id: inboundMessage.campaign_id ?? null,
      metadata: { provider_message_id: resendBody.id, recipient_email: recipient },
    })
    if (activityError) trackingErrors.push(`activity log: ${activityError.message}`)

    return jsonResponse({
      sent: true,
      ...(trackingErrors.length ? { tracking_error: trackingErrors.join('; ') } : {}),
    })
  } catch (error) {
    return jsonResponse(
      { error: error instanceof Error ? error.message : 'The reply could not be sent.' },
      500,
    )
  }
})
