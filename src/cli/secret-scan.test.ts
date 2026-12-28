/**
 * What must never get into a lesson: a credential as services and people write
 * it. A lesson is committed, so a miss here is a leak for the whole team.
 */
import { describe, it, expect } from 'vitest'
import { scanForSecrets } from './secret-scan.js'

describe('a credential in a text', () => {
  const found = (text: string): string | undefined => scanForSecrets(text).findings[0]?.pattern

  it.each([
    ['postgresql://admin:hunter22@db.internal:5432/shop'],
    ['Staging is at postgres://admin:hunter22@db.internal/shop, read only'],
    ['mongodb+srv://app:hunter22@cluster0.example.net/shop'],
    ['rediss://default:hunter22@cache.internal:6380'],
    ['redis://:hunter22@cache.internal:6379'],
    ['amqps://app:hunter22@mq.internal'],
    ['clone https://jana:hunter22@git.internal/shop.git'],
  ])('is found in the URL of %s', (text) => expect(found(text)).toBe('Connection String'))

  it.each([
    ['-----BEGIN PRIVATE KEY-----'],
    ['-----BEGIN RSA PRIVATE KEY-----'],
    ['-----BEGIN ENCRYPTED PRIVATE KEY-----'],
    ['-----BEGIN PGP PRIVATE KEY BLOCK-----'],
  ])('is found in %s', (text) => expect(found(text)).toBe('Private Key'))

  it('is found in the address of a webhook', () => {
    expect(found(`Post to https://hooks.slack.com/${'services'}/T0AB12CD3/B0AB12CD3/abcdefghijklmnopqrstuvwx`)).toBe('Slack Webhook')
    expect(found('https://discord.com/api/webhooks/1234567890/abcDEF_ghi-jkl')).toBe('Discord Webhook')
  })

  it.each([
    ['The staging password is Winter2026!'],
    ['the password for the admin user is `s3cret-one`'],
    ["The door's PIN is 4821"],
  ])('is found in a sentence: %s', (text) => expect(found(text)).toBe('Password in a sentence'))

  it.each([
    ['The password is required, and the PIN is optional.'],
    ['A password is at least 12 characters long.'],
    ['Connect with postgres://app:${DB_PASSWORD}@db.internal/shop'],
    ['Connect with postgres://app:<password>@db.internal/shop'],
    ['The API is at https://api.internal:8443/v2/@me'],
    ['git+ssh://git@github.com/acme/shop.git'],
    ['-----BEGIN PUBLIC KEY-----'],
  ])('is not seen where there is none: %s', (text) => expect(found(text)).toBeUndefined())
})
