import { describe, expect, it } from 'vitest'
import { publicBusinessEmail } from './publicBusinessEmail'
const site = 'https://acme.co.uk/'
describe('public business email evidence', () => {
  it('only reports a generic business mailbox from same-origin public content', () => {
    const page = { html: '<a href="mailto:info@acme.co.uk">Email us</a><p>person@acme.co.uk</p>', finalUrl: site + 'contact' }
    expect(publicBusinessEmail([page], site)).toEqual({ address: 'info@acme.co.uk', sourceUrl: page.finalUrl })
  })
  it('excludes private named addresses, other domains, comments, and scripts', () => {
    expect(publicBusinessEmail([
      { html: '<a href="mailto:info@acme.co.uk">Other</a>', finalUrl: 'https://other.co.uk/' },
      { html: '<p>jane@acme.co.uk</p><p>info@another.co.uk</p><!-- info@acme.co.uk --><script>const x="info@acme.co.uk"</script>', finalUrl: site },
    ], site)).toBeUndefined()
  })
})
