import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient, type SupabaseClient } from 'https://esm.sh/@supabase/supabase-js@2'
import webPush from 'npm:web-push@3.6.7'
import {
  htmlToText,
  isTrustedPushEndpoint,
  normalizedEmail,
  notificationContent,
  bounceReason,
  providerEmailStatus,
  retryUnmatchedEvent,
  shouldApplyProviderEmailStatus,
  trackedEmailEventType,
  type ResendNotificationEvent,
} from './helpers.ts'

const MAX_WEBHOOK_BODY_LENGTH = 1_000_000
const MAX_STORED_BODY_LENGTH = 50_000
const SIGNATURE_TOLERANCE_SECONDS = 5 * 60

interface ReceivedEvent {
  type: string
  created_at?: string
  data?: {
    email_id?: string
    from?: string
    created_at?: string
    subject?: string
    to?: unknown
    bounce?: { message?: string; type?: string; subType?: string }
    suppressed?: { message?: string; type?: string }
  }
}

interface ReceivedEmail {
  id?: string
  from?: string
  subject?: string
  text?: string | null
  html?: string | null
  created_at?: string
}

interface PushSubscriptionRow {
  endpoint: string
  p256dh: string
  auth: string
}

type ServiceClient = SupabaseClient

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

async function notifyUser(
  supabase: ServiceClient,
  input: {
    userId: string
    emailMessageId: string
    eventType: ResendNotificationEvent
    emailId: string
    subject: string
    senderEmail?: string
  },
) {
  const content = notificationContent(
    input.eventType,
    input.emailId,
    input.subject,
    input.senderEmail,
  )
  const { error: saveError } = await supabase.from('notification_events').upsert({
    user_id: input.userId,
    email_message_id: input.emailMessageId,
    event_type: input.eventType,
    ...content,
    data: { path: '/replies', email_message_id: input.emailMessageId },
  }, { onConflict: 'source_key', ignoreDuplicates: true })
  if (saveError) {
    console.error('Could not save an email notification.', saveError.message)
    throw new Error('Could not save the email notification.')
  }

  const { data: notification, error: notificationError } = await supabase
    .from('notification_events')
    .select('id, push_sent_at')
    .eq('source_key', content.source_key)
    .maybeSingle()
  if (notificationError || !notification) {
    console.error('Could not load the saved email notification.', notificationError?.message)
    throw new Error('Could not load the email notification for delivery.')
  }
  if (notification.push_sent_at) return

  const { data: subscriptions, error: subscriptionError } = await supabase
    .from('push_subscriptions')
    .select('endpoint, p256dh, auth')
    .eq('user_id', input.userId)
  if (subscriptionError) {
    console.error('Could not load browser notification subscriptions.', subscriptionError.message)
    throw new Error('Could not load browser notification subscriptions.')
  }
  if (!subscriptions?.length) return

  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY')
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY')
  const subject = Deno.env.get('VAPID_SUBJECT') || 'mailto:info@arlotech.com.ng'
  if (!publicKey || !privateKey) {
    console.error('Browser push is subscribed but VAPID server keys are missing.')
    throw new Error('Browser push is not configured on the server.')
  }
  webPush.setVapidDetails(subject, publicKey, privateKey)

  const payload = JSON.stringify({
    title: content.title,
    body: content.body,
    url: '/replies',
    tag: content.source_key,
  })
  const deliveries = await Promise.all(subscriptions.map(async (subscription: PushSubscriptionRow) => {
    if (!isTrustedPushEndpoint(subscription.endpoint)) {
      console.error('Removing a browser subscription with an untrusted push service endpoint.')
      const { error: deleteError } = await supabase
        .from('push_subscriptions')
        .delete()
        .eq('user_id', input.userId)
        .eq('endpoint', subscription.endpoint)
      if (deleteError) {
        console.error('Could not remove an untrusted browser subscription.', deleteError.message)
        return false
      }
      return true
    }

    try {
      await webPush.sendNotification(subscription, payload, { TTL: 60 * 60 * 24 })
      return true
    } catch (error) {
      const statusCode = error && typeof error === 'object' && 'statusCode' in error
        ? error.statusCode
        : undefined
      if (statusCode === 404 || statusCode === 410) {
        const { error: deleteError } = await supabase
          .from('push_subscriptions')
          .delete()
          .eq('user_id', input.userId)
          .eq('endpoint', subscription.endpoint)
        if (deleteError) {
          console.error('Could not remove an expired browser subscription.', deleteError.message)
          return false
        }
        return true
      }
      console.error('Could not deliver a browser notification.', error instanceof Error ? error.message : 'Unknown error')
      return false
    }
  }))

  if (!deliveries.some(Boolean)) {
    throw new Error('Could not deliver the browser notification to any subscribed device.')
  }

  const { error: markError } = await supabase
    .from('notification_events')
    .update({ push_sent_at: new Date().toISOString() })
    .eq('id', notification.id)
    .is('push_sent_at', null)
  if (markError) {
    console.error('Could not record browser notification delivery.', markError.message)
    throw new Error('Could not record browser notification delivery.')
  }
}

function decodeBase64(value: string) {
  const binary = atob(value)
  return Uint8Array.from(binary, (character) => character.charCodeAt(0))
}

function equalBytes(left: Uint8Array, right: Uint8Array) {
  if (left.length !== right.length) return false
  let difference = 0
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index] ^ right[index]
  }
  return difference === 0
}

async function verifyWebhookSignature(request: Request, rawBody: string, secret: string) {
  const id = request.headers.get('svix-id')
  const timestamp = request.headers.get('svix-timestamp')
  const signatures = request.headers.get('svix-signature')
  if (!id || !timestamp || !signatures || !secret.startsWith('whsec_')) return false

  const timestampSeconds = Number(timestamp)
  if (
    !Number.isInteger(timestampSeconds) ||
    Math.abs(Date.now() / 1000 - timestampSeconds) > SIGNATURE_TOLERANCE_SECONDS
  ) {
    return false
  }

  try {
    const signingKey = await crypto.subtle.importKey(
      'raw',
      decodeBase64(secret.slice('whsec_'.length)),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    )
    const signedPayload = new TextEncoder().encode(`${id}.${timestamp}.${rawBody}`)
    const expectedSignature = new Uint8Array(await crypto.subtle.sign('HMAC', signingKey, signedPayload))

    return signatures.split(' ').some((signature) => {
      const [version, encodedSignature] = signature.split(',', 2)
      if (version !== 'v1' || !encodedSignature) return false
      try {
        return equalBytes(expectedSignature, decodeBase64(encodedSignature))
      } catch {
        return false
      }
    })
  } catch {
    return false
  }
}

serve(async (request) => {
  if (request.method !== 'POST') return jsonResponse({ error: 'Method not allowed.' }, 405)

  try {
    const webhookSecret = Deno.env.get('RESEND_WEBHOOK_SECRET')
    const resendApiKey = Deno.env.get('RESEND_API_KEY')
    const supabaseUrl = Deno.env.get('SUPABASE_URL')
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
    if (!webhookSecret || !resendApiKey || !supabaseUrl || !serviceRoleKey) {
      console.error('Resend inbound function is missing required server-side configuration.')
      return jsonResponse({ error: 'Webhook processing is not configured.' }, 500)
    }

    const rawBody = await request.text()
    if (rawBody.length > MAX_WEBHOOK_BODY_LENGTH) {
      return jsonResponse({ error: 'Webhook request is too large.' }, 413)
    }
    if (!await verifyWebhookSignature(request, rawBody, webhookSecret)) {
      return jsonResponse({ error: 'Invalid webhook signature.' }, 401)
    }

    let event: ReceivedEvent
    try {
      event = JSON.parse(rawBody) as ReceivedEvent
    } catch {
      return jsonResponse({ error: 'Invalid webhook payload.' }, 400)
    }
    const eventType = trackedEmailEventType(event.type)
    if (!eventType) return jsonResponse({ received: true, ignored: true })

    const emailId = event.data?.email_id
    if (typeof emailId !== 'string' || !/^[0-9a-f-]{36}$/i.test(emailId)) {
      return jsonResponse({ error: 'Received email identifier is invalid.' }, 400)
    }

    const supabase = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    })

    if (eventType === 'email.opened') {
      const { data: sentMessage, error: sentMessageError } = await supabase
        .from('email_messages')
        .select('id, user_id, subject, opened_at')
        .eq('provider', 'resend')
        .eq('provider_message_id', emailId)
        .eq('direction', 'outbound')
        .in('status', ['sent', 'delivery_delayed', 'delivered'])
        .maybeSingle()
      if (sentMessageError) {
        console.error('Could not find the sent email that was opened.', sentMessageError.message)
        return jsonResponse({ error: 'Could not match the email-open event.' }, 500)
      }
      if (!sentMessage) {
        console.info('Ignoring email-open event because no sent email matched its Resend ID.')
        if (retryUnmatchedEvent(event.created_at)) {
          return jsonResponse({ error: 'Message history not yet available. Retry this event.' }, 503)
        }
        return jsonResponse({ received: true, ignored: true, reason: 'no_matching_outreach' })
      }

      let firstOpen = false
      if (!sentMessage.opened_at) {
        const openedAt = event.data?.created_at ?? event.created_at ?? new Date().toISOString()
        const { data: updatedMessage, error: updateError } = await supabase
          .from('email_messages')
          .update({ opened_at: openedAt })
          .eq('id', sentMessage.id)
          .is('opened_at', null)
          .select('id')
          .maybeSingle()
        if (updateError) {
          console.error('Could not record the email-open event.', updateError.message)
          return jsonResponse({ error: 'Could not record the email-open event.' }, 500)
        }
        firstOpen = !!updatedMessage
      }

      await notifyUser(supabase, {
        userId: sentMessage.user_id,
        emailMessageId: sentMessage.id,
        eventType,
        emailId,
        subject: sentMessage.subject,
      })
      return jsonResponse({ received: true, duplicate: !firstOpen })
    }

    const providerStatus = providerEmailStatus(eventType)
    if (providerStatus) {
      const { data: sentMessage, error: sentMessageError } = await supabase
        .from('email_messages')
        .select('id, user_id, recipient_email, status')
        .eq('provider', 'resend')
        .eq('provider_message_id', emailId)
        .eq('direction', 'outbound')
        .maybeSingle()
      if (sentMessageError) {
        console.error('Could not find the sent email for its provider status event.', sentMessageError.message)
        return jsonResponse({ error: 'Could not match the provider status event.' }, 500)
      }
      if (!sentMessage) {
        console.info('Ignoring provider status event because no sent email matched its Resend ID.')
        if (retryUnmatchedEvent(event.created_at)) {
          return jsonResponse({ error: 'Message history not yet available. Retry this event.' }, 503)
        }
        return jsonResponse({ received: true, ignored: true, reason: 'no_matching_outreach' })
      }

      const eventRecipients = Array.isArray(event.data?.to) ? event.data.to : []
      const eventRecipient = normalizedEmail(eventRecipients[0])
      const messageRecipient = normalizedEmail(sentMessage.recipient_email)
      if (eventRecipient && messageRecipient && eventRecipient !== messageRecipient) {
        console.warn('Ignoring provider status event because its recipient does not match the recorded email.')
        return jsonResponse({ received: true, ignored: true, reason: 'recipient_mismatch' })
      }

      if (['bounced', 'complained', 'suppressed'].includes(providerStatus) && messageRecipient) {
        const eventDetail = providerStatus === 'bounced'
          ? bounceReason(event.data?.bounce)
          : providerStatus === 'suppressed'
            ? event.data?.suppressed?.message
            : null
        const reason = typeof eventDetail === 'string' && eventDetail.trim()
          ? eventDetail.trim().slice(0, 500)
          : providerStatus === 'complained'
            ? 'Recipient marked the email as spam.'
            : 'Resend suppressed this recipient.'
        const { error: suppressionError } = await supabase.from('suppression_list').upsert({
          user_id: sentMessage.user_id,
          email: messageRecipient,
          normalized_email: messageRecipient,
          reason,
          source: `resend_${providerStatus}`,
        }, { onConflict: 'user_id,normalized_email', ignoreDuplicates: true })
        if (suppressionError) {
          console.error('Could not add the provider-blocked recipient to the suppression list.', suppressionError.message)
          return jsonResponse({ error: 'Could not suppress the provider-blocked recipient.' }, 500)
        }
        // A reconciliation can arrive first. Enrich only its generic bounce reason.
        if (providerStatus === 'bounced' && event.data?.bounce) {
          const { error: detailError } = await supabase.from('suppression_list')
            .update({ reason })
            .eq('user_id', sentMessage.user_id).eq('normalized_email', messageRecipient)
            .eq('source', 'resend_bounced').eq('reason', 'Resend reported bounced during delivery reconciliation.')
          if (detailError) return jsonResponse({ error: 'Could not save bounce details.' }, 500)
        }
      }

      if (!shouldApplyProviderEmailStatus(sentMessage.status, providerStatus)) {
        return jsonResponse({ received: true, duplicate: true, status: sentMessage.status })
      }
      const { data: updatedMessage, error: updateError } = await supabase
        .from('email_messages')
        .update({ status: providerStatus })
        .eq('id', sentMessage.id)
        .eq('status', sentMessage.status)
        .select('id')
        .maybeSingle()
      if (updateError) {
        console.error('Could not store the provider email status.', updateError.message)
        return jsonResponse({ error: 'Could not update the email status.' }, 500)
      }
      if (!updatedMessage) return jsonResponse({ error: 'Delivery status changed concurrently. Retry this event.' }, 503)
      return jsonResponse({ received: true, status: providerStatus })
    }

    if (eventType !== 'email.received') {
      return jsonResponse({ received: true, ignored: true })
    }

    const receivedResponse = await fetch(
      `https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`,
      { headers: { Authorization: `Bearer ${resendApiKey}` } },
    )
    if (!receivedResponse.ok) {
      console.error('Resend could not return inbound email content.', receivedResponse.status)
      return jsonResponse({ error: 'Could not retrieve received email content from Resend.' }, 502)
    }
    const receivedEmail = await receivedResponse.json() as ReceivedEmail
    if (receivedEmail.id && receivedEmail.id !== emailId) {
      return jsonResponse({ error: 'Retrieved email does not match the webhook event.' }, 502)
    }

    const senderEmail = normalizedEmail(receivedEmail.from ?? event.data?.from)
    if (!senderEmail) return jsonResponse({ error: 'Received email sender is invalid.' }, 422)

    const { data: sentMessage, error: matchError } = await supabase
      .from('email_messages')
      .select('id, user_id, prospect_id, thread_id, campaign_id')
      .eq('direction', 'outbound')
      .in('status', ['sent', 'delivery_delayed', 'delivered', 'complained'])
      .eq('recipient_email', senderEmail)
      .order('sent_at', { ascending: false, nullsFirst: false })
      .limit(1)
      .maybeSingle()
    if (matchError) {
      console.error('Could not match inbound sender to sent outreach.', matchError.message)
      return jsonResponse({ error: 'Could not match the reply to its sent email.' }, 500)
    }
    // This is a single-account inbox today. Accept a new conversation only when
    // there is exactly one account, so future multi-account setups cannot misroute mail.
    let inboxUserId = sentMessage?.user_id
    if (!inboxUserId) {
      const { data: accounts, error: accountsError } = await supabase.auth.admin.listUsers({ page: 1, perPage: 2 })
      if (accountsError) {
        console.error('Could not find the account for a new inbound conversation.', accountsError.message)
        return jsonResponse({ error: 'Could not route the received email.' }, 503)
      }
      if (accounts.users.length !== 1) {
        console.error('New inbound email needs an unambiguous inbox owner.')
        return jsonResponse({ error: 'Could not determine the inbox owner.' }, 503)
      }
      inboxUserId = accounts.users[0].id
    }

    const messageBody = (receivedEmail.text?.trim() || (receivedEmail.html ? htmlToText(receivedEmail.html) : ''))
      .slice(0, MAX_STORED_BODY_LENGTH)
    const receivedAt = receivedEmail.created_at ?? event.data?.created_at ?? event.created_at ?? new Date().toISOString()
    const { data: inserted, error: insertError } = await supabase.from('email_messages').insert({
      user_id: inboxUserId,
      campaign_id: sentMessage?.campaign_id ?? null,
      thread_id: sentMessage?.thread_id ?? sentMessage?.id ?? null,
      prospect_id: sentMessage?.prospect_id ?? null,
      provider: 'resend',
      provider_message_id: emailId,
      sender_email: senderEmail,
      direction: 'inbound',
      subject: receivedEmail.subject ?? event.data?.subject ?? '',
      body: messageBody,
      status: 'received',
      received_at: receivedAt,
    }).select('id').single()
    if (insertError && insertError.code !== '23505') {
      console.error('Could not store received email.', insertError.message)
      return jsonResponse({ error: 'Could not save the received email.' }, 500)
    }

    if (sentMessage?.prospect_id) {
      const { error: prospectStatusError } = await supabase
        .from('prospects')
        .update({ status: 'Replied' })
        .eq('id', sentMessage.prospect_id)
        .eq('user_id', sentMessage.user_id)
        .in('status', ['New', 'Researching', 'Ready for Outreach', 'Drafted', 'Contacted', 'Follow-up Due'])
      if (prospectStatusError) {
        console.error('Could not advance the prospect pipeline after receiving a reply.', prospectStatusError.message)
      }
    }

    // Notifications must point at the received row, including on a webhook retry.
    let receivedId = inserted?.id
    if (!receivedId) {
      const { data: existing, error } = await supabase.from('email_messages').select('id')
        .eq('user_id', inboxUserId).eq('direction', 'inbound')
        .eq('provider', 'resend').eq('provider_message_id', emailId).maybeSingle()
      if (error || !existing) return jsonResponse({ error: 'Could not locate the saved reply.' }, 500)
      receivedId = existing.id
    }
    await notifyUser(supabase, {
      userId: inboxUserId,
      emailMessageId: receivedId,
      eventType,
      emailId,
      subject: receivedEmail.subject ?? event.data?.subject ?? '',
      senderEmail,
    })

    return jsonResponse({ received: true, duplicate: insertError?.code === '23505' })
  } catch (error) {
    console.error('Resend inbound webhook processing failed.', error instanceof Error ? error.message : 'Unknown error')
    return jsonResponse({ error: 'Webhook processing failed.' }, 500)
  }
})
