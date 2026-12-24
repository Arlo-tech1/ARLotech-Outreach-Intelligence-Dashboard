import { describe, expect, it, vi } from 'vitest'
const { from, update } = vi.hoisted(() => ({
  from: vi.fn(),
  update: vi.fn(),
}))
vi.mock('@/lib/supabase', () => ({
  supabase: { from },
  getCurrentUserId: vi.fn(),
}))
import { refreshProspectContactsFromWebsite } from './websiteAnalysis'

describe('website contact research persistence', () => {
  it('writes published business evidence to notes, never to an outbound email field', async () => {
    const row = { website: 'https://acme.co.uk', notes: 'My prior note', phone: '+441603555555', city: 'Norwich', country: 'United Kingdom' }
    const read = { eq: vi.fn(), maybeSingle: vi.fn().mockResolvedValue({ data: row, error: null }) }
    read.eq.mockReturnValue(read)
    const write = { eq: vi.fn(), is: vi.fn(), select: vi.fn(), maybeSingle: vi.fn().mockResolvedValue({ data: { id: 'p1' }, error: null }) }
    write.eq.mockReturnValue(write); write.is.mockReturnValue(write); write.select.mockReturnValue(write)
    from.mockReturnValue({ select: vi.fn().mockReturnValue(read), update })
    update.mockReturnValue(write)
    await refreshProspectContactsFromWebsite('p1','u1', {
      emails: ['staff@acme.co.uk'],
      phones: ['01603 555000'],
      publicBusinessEmail: { address: 'info@acme.co.uk', sourceUrl: 'https://acme.co.uk/contact' },
    })
    expect(update).toHaveBeenCalledWith({ notes: expect.stringContaining('info@acme.co.uk') })
    expect(update.mock.calls[0][0].notes).toContain('My prior note')
    expect(update.mock.calls[0][0]).not.toHaveProperty('email')
    expect(update.mock.calls[0][0]).not.toHaveProperty('phone')
    expect(write.eq).toHaveBeenCalledWith('user_id','u1')
    expect(write.eq).toHaveBeenCalledWith('notes','My prior note')
  })
})
