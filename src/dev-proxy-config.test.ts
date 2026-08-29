import { describe, expect, it } from 'vitest'
import { assertLoopbackProxyTarget } from './config/dev-proxy'

describe('development connector proxy', () => {
  it.each([
    ['http://127.0.0.1:8787', 'http://127.0.0.1:8787'],
    ['http://localhost:8787', 'http://localhost:8787'],
    ['https://[::1]:8787', 'https://[::1]:8787'],
  ])('accepts loopback origin %s', (value, expected) => {
    expect(assertLoopbackProxyTarget(value)).toBe(expected)
  })

  it.each([
    'https://connector.example.com',
    'http://127.0.0.1:8787/api',
    'http://user:secret@127.0.0.1:8787',
    'http://127.0.0.1:8787?token=secret',
    'not-a-url',
  ])('rejects unsafe target %s', (value) => {
    expect(() => assertLoopbackProxyTarget(value)).toThrow('BAIDU_CONNECTOR_DEV_TARGET')
  })
})
