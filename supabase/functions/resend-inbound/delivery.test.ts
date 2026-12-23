import { expect, it } from 'vitest'
import { validatedDeliveryStatus, retryUnmatchedEvent } from './helpers'

const local = { provider_message_id: 'message', recipient_email: 'test@example.org', status: 'sent' }
const remote = { id: 'message', to: ['Test@example.org'], last_event: 'delivered' }
it('accepts positive evidence only for the same message and recipient', () => {
  expect(validatedDeliveryStatus(local, remote)).toBe('delivered')
  expect(validatedDeliveryStatus(local, { ...remote, id: 'other' })).toBeNull()
  expect(validatedDeliveryStatus(local, { ...remote, to: ['other@example.org'] })).toBeNull()
})
it.each(['clicked', 'opened', 'sent', 'unexpected'])('does not infer delivery from %s', last_event => {
  expect(validatedDeliveryStatus(local, { ...remote, last_event })).toBeNull()
})
it('reconciles explicit failures without regressing an existing outcome', () => {
  expect(validatedDeliveryStatus(local, { ...remote, last_event: 'failed' })).toBe('failed')
  expect(validatedDeliveryStatus({ ...local, status: 'complained' }, remote)).toBeNull()
  expect(validatedDeliveryStatus({ ...local, status: 'delivered' }, remote)).toBeNull()
})
it('allows a webhook arriving before the send record to retry for a bounded time', () => {
  expect(retryUnmatchedEvent('2026-12-01T01:00Z', Date.parse('2026-12-01T01:01Z'))).toBe(true)
  expect(retryUnmatchedEvent('2026-12-01T01:00Z', Date.parse('2026-12-01T01:20Z'))).toBe(false)
})
