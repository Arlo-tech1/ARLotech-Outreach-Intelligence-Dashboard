import { describe, expect, it } from 'vitest'
import { extractEmailAddresses } from './emailAddresses'

describe('extractEmailAddresses', () => {
  it('extracts visible and mailto email addresses, including encoded attributes', () => {
    expect(extractEmailAddresses([
      'Contact info@acme.co.uk or <a href="mailto:sales%40acme.co.uk?subject=Hello">Email us</a>',
    ])).toEqual(['info@acme.co.uk', 'sales@acme.co.uk'])
  })

  it('decodes HTML entities in visible addresses', () => {
    expect(extractEmailAddresses(['Write to hello&commat;acme&period;co&period;uk'])).toEqual([
      'hello@acme.co.uk',
    ])
  })

  it('ignores malformed mailto links', () => {
    expect(extractEmailAddresses(['<a href="mailto:not-an-address">Contact</a>'])).toEqual([])
  })

  it('ignores form and template placeholder addresses', () => {
    expect(extractEmailAddresses([
      '<input placeholder="your@email.com"><p>hello@real-business.co.uk</p>',
      'Template values: name@example.com and user@domain.com',
    ])).toEqual(['hello@real-business.co.uk'])
  })

  it('ignores arbitrary inline-script addresses while keeping structured email fields', () => {
    expect(extractEmailAddresses([
      '<script>const stale = "wrong@old-domain.co.uk"</script>' +
        '<script type="application/ld+json">{"@type":"Organization","email":"info@acme.co.uk"}</script>',
    ])).toEqual(['info@acme.co.uk'])
  })
})

describe('contact extraction quality', () => {
  it('ignores developer text, tracking parameters, form hints, images and non-contact scripts', () => {
    expect(extractEmailAddresses([
      '<!-- developer@studio.com --><input placeholder="person@work.co.uk">' +
      '<img src="/icon@2x.321abc.png"><a href="mailto:office@shop.uk?cc=copy@shop.uk">Write</a>' +
      '<script>window.config = {"email":"admin@studio.com"}</script>' +
      '<a href="https://platform.com/?address=sales@advertiser.com">Ad</a>',
    ], 'https://shop.uk')).toEqual(['office@shop.uk'])
  })

  it('prioritizes the business domain ahead of unrelated addresses', () => {
    expect(extractEmailAddresses([
      '<a href="mailto:help@another.co.uk">Platform</a><p>hello@shop.uk</p>',
      '<a href="mailto:office%40shop.uk">Office</a>',
    ], 'https://www.shop.uk')).toEqual(['office@shop.uk', 'hello@shop.uk', 'help@another.co.uk'])
  })

  it('retains the explicit business contact from scripts, dropping unrelated or embedded addresses', () => {
    expect(extractEmailAddresses([
      'window.contactEmail="hello@shop.co.uk"; window.email="agent@platform.co.uk"; const test="hello@other.uk"',
    ], 'https://shop.co.uk', true)).toEqual(['hello@shop.co.uk'])
  })

  it('removes placeholders, vendor contacts and no-reply addresses even from mailto links', () => {
    expect(extractEmailAddresses([
      '<a href="mailto:errors@sentry.io">Placeholder</a> no-reply@shop.co.uk ' +
      'sample@company.com example@domain.com privacy@provider.com test@example.co.uk',
    ], 'https://shop.co.uk')).toEqual([])
  })
})
