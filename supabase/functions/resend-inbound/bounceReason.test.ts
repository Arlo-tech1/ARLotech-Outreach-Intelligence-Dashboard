import { expect, it } from 'vitest'
import { bounceReason } from './helpers'

it('retains provider bounce details without inferring a cause', () => {
  expect(bounceReason({type:'Permanent', subType:'General', message:'550\r\n  Mailbox unavailable'}))
    .toBe('Bounce (Permanent / General) · 550 Mailbox unavailable')
  expect(bounceReason({ type: 'Transient' })).toBe('Bounce (Transient)')
  expect(bounceReason()).toBe('Resend reported a bounce without a reason.')
  expect(bounceReason({ message: 'X'.repeat(700) })).toHaveLength(500)
})
