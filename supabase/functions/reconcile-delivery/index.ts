import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { normalizedEmail, validatedDeliveryStatus } from '../resend-inbound/helpers.ts'

const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Cache-Control': 'no-store',
}
const json = (value: unknown, status = 200) => Response.json(value, { status, headers })
type ProviderRow = { id: string; to?: string[]; last_event?: string }
type Webhook = { endpoint: string; status: string; events?: string[] }
const expected = ['email.received', 'email.delivered', 'email.delivery_delayed', 'email.bounced',
  'email.failed', 'email.complained', 'email.suppressed']

// Only fetch provider metadata. The caller cannot choose recipient, account or message IDs.
Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers })
  if (request.method !== 'POST') return json({ error: 'POST required.' }, 405)
  const token = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '')
  if (!token) return json({ error: 'Sign in to check delivery.' }, 401)
  const url = Deno.env.get('SUPABASE_URL')
  const service = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  const key = Deno.env.get('RESEND_API_KEY')
  if (!url || !service || !key) return json({ error: 'Missing delivery service configuration.' }, 503)
  const db = createClient(url, service, { auth: { persistSession: false, autoRefreshToken: false } })
  const { data: auth, error: authError } = await db.auth.getUser(token)
  if (authError || !auth.user) return json({ error: 'Invalid session.' }, 401)
  const owner = auth.user.id
  const provider = (path: string) => fetch('https://api.resend.com/' + path, {
    headers: { Authorization: 'Bearer ' + key }, signal: AbortSignal.timeout(10000),
  })
  let checked = 0
  let updated = 0
  let incomplete = false
  let webhook = 'Could not verify the webhook subscriptions.'
  try {
    const result = await provider('webhooks')
    if (result.ok) {
      const hooks: Webhook[] = (await result.json()).data || []
      const target = hooks.find(h => h.endpoint?.replace(/\/$/, '') === url + '/functions/v1/resend-inbound')
      const missing = expected.filter(e => !target?.events?.includes(e))
      if (!target) webhook = 'No matching Resend webhook found. Review the receiving endpoint.'
      else if (target.status !== 'enabled') webhook = 'The matching webhook is not enabled.'
      else webhook = missing.length ? 'Missing event subscriptions: ' + missing.join(', ') : 'All expected events are subscribed.'
    }
  } catch { /* Restricted keys may still allow reading email metadata. */ }
  try {
    let cursor = ''
    for (let page = 0; page < 5; page++) {
      await new Promise(resolve => setTimeout(resolve, 600))
      const response = await provider('emails?limit=100' + (cursor ? '&after=' + encodeURIComponent(cursor) : ''))
      if (!response.ok) {
        return json({ checked, updated, webhook, warning: response.status === 429
          ? 'Resend rate limit reached. Retry later.'
          : 'Resend could not return delivery history (HTTP ' + response.status + '). Check API read access.' })
      }
      const payload = await response.json()
      const rows = (payload.data as ProviderRow[]).filter(r => /^[a-f0-9-]{36}$/i.test(r.id))
      if (!rows.length) break
      const byId = new Map(rows.map(r => [r.id, r]))
      const { data, error } = await db.from('email_messages')
        .select('id,provider_message_id,recipient_email,status')
        .eq('user_id', owner).eq('direction', 'outbound').eq('provider', 'resend')
        .in('provider_message_id', [...byId.keys()])
      if (error) throw error
      for (const saved of data || []) {
        const item = byId.get(saved.provider_message_id)
        if (!item) continue
        checked++
        const next = validatedDeliveryStatus(saved, item)
        if (!next) continue
        const address = normalizedEmail(saved.recipient_email)
        if (address && ['bounced', 'suppressed', 'complained'].includes(next)) {
          const { error: blocked } = await db.from('suppression_list').upsert({
            user_id: owner, email: address, normalized_email: address, source: 'resend_' + next,
            reason: 'Resend reported ' + next + ' during delivery reconciliation.',
          }, { onConflict: 'user_id,normalized_email', ignoreDuplicates: true })
          if (blocked) throw blocked
        }
        const { data: changed, error: writeError } = await db.from('email_messages')
          .update({ status: next }).eq('id', saved.id).eq('user_id', owner)
          .eq('status', saved.status).eq('provider_message_id', item.id).select('id').maybeSingle()
        if (writeError) throw writeError
        if (changed) updated++
      }
      if (!payload.has_more) break
      cursor = rows[rows.length - 1].id
      incomplete = page === 4
    }
    return json({ checked, updated, webhook, warning: incomplete ? 'Checked the latest 500 provider records.' : null })
  } catch {
    return json({ checked, updated, webhook, warning: 'Delivery check interrupted. Retry to finish remaining records.' })
  }
})
