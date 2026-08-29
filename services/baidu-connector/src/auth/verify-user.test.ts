import { describe, expect, it } from 'vitest'
import { AuthVerificationUnavailable, createVerifyUser } from './verify-user.js'

function supabaseAuth(result: unknown) {
  return {
    auth: {
      async getUser() {
        if (result instanceof Error) throw result
        return result
      },
    },
  } as never
}

describe('createVerifyUser', () => {
  it('returns the verified user identifier', async () => {
    const verify = createVerifyUser(supabaseAuth({ data: { user: { id: 'alice' } }, error: null }))

    await expect(verify('valid-token')).resolves.toEqual({ userId: 'alice' })
  })

  it.each([401, 403])('treats Supabase Auth status %s as an invalid bearer token', async (status) => {
    const verify = createVerifyUser(supabaseAuth({
      data: { user: null },
      error: { status, message: 'provider detail' },
    }))

    await expect(verify('invalid-token')).rejects.toMatchObject({ name: 'InvalidAuthToken' })
  })

  it('distinguishes Auth outages from invalid bearer tokens', async () => {
    const verify = createVerifyUser(supabaseAuth(new Error('network unavailable at auth.internal')))

    await expect(verify('unverified-token')).rejects.toBeInstanceOf(AuthVerificationUnavailable)
  })
})
