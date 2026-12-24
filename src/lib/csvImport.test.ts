import { describe, expect, it, vi } from 'vitest'
import { importLeadsInternal } from './csvImport'

const from = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase', () => ({ supabase: { from } }))
const client = { invalidateQueries: vi.fn() } as unknown as Parameters<typeof importLeadsInternal>[1]
type Row = Record<string, unknown>

function capture(existing: Row[]) {
  const writes: Row[] = []
  from.mockImplementation((table: string) => {
    const query = {
      order: () => query,
      range: () => ({ data: table === 'prospects' ? existing : [] }),
      select: () => query,
      eq: () => query,
      then: (resolve: (r: { data: Row[] }) => void) => resolve({ data: writes }),
      update: (row: Row) => { writes.push(row); return query },
      insert: (rows: Row[]) => { writes.push(...rows); return query },
      single: () => ({ data: { ...existing[0], ...writes[0] } }),
    }
    return query
  })
  return writes
}

const record = { business_name: 'Example', email: 'owner@example.org' }
const contact = { id: 'one', ...record, website: null }
describe('CSV contact identity and preferences', () => {
  it('ignores the retired opt-out column while filling in a website', async () => {
    const writes = capture([contact])
    const result = await importLeadsInternal([{ ...record, website: 'example.org', do_not_contact: 'yes' }], client, 'test')
    expect(result.success).toBe(true)
    expect(writes).toEqual([{ website: 'https://example.org', normalized_domain: 'example.org' }])
  })
  it('does not update duplicate prospects from a legacy opt-out column', async () => {
    const writes = capture([contact])
    const result = await importLeadsInternal([{ ...record, do_not_contact: '1' }], client, 'test')
    expect(result.summary.skipped_duplicate).toBe(1)
    expect(writes).toEqual([])
  })
  it('normalizes hosts before matching prospects without email', async () => {
    const writes = capture([{ ...contact, website: 'https://www.example.org/', email: null }])
    const result = await importLeadsInternal([{ business_name: 'Example', website: 'example.org' }], client, 'test')
    expect(result.summary.skipped_duplicate).toBe(1)
    expect(writes).toHaveLength(0)
  })
  it('ignores legacy opt-out fields when inserting duplicate contacts', async () => {
    const writes = capture([])
    await importLeadsInternal([record, { ...record, do_not_contact: 'true' }], client, 'test')
    expect(writes).toHaveLength(1)
    expect(writes[0]).not.toHaveProperty('do_not_contact')
  })
  it('maps the retired pipeline status to New on import', async () => {
    const writes = capture([])
    await importLeadsInternal([{ ...record, status: 'Do Not Contact' }], client, 'test')
    expect(writes[0].status).toBe('New')
    expect(writes[0]).not.toHaveProperty('do_not_contact')
  })
})
