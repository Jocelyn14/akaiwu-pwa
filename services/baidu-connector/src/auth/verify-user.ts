import type { SupabaseClient } from '@supabase/supabase-js'

export class InvalidAuthToken extends Error {
  constructor() {
    super('Unauthorized')
    this.name = 'InvalidAuthToken'
  }
}

export class AuthVerificationUnavailable extends Error {
  constructor() {
    super('Authentication service unavailable')
    this.name = 'AuthVerificationUnavailable'
  }
}

export function extractBearerToken(authorization: string | undefined): string | null {
  const match = authorization?.match(/^Bearer ([^\s]+)$/i)
  return match?.[1] ?? null
}

export function createVerifyUser(supabase: SupabaseClient) {
  return async (token: string): Promise<{ userId: string }> => {
    try {
      const { data, error } = await supabase.auth.getUser(token)
      if (error) {
        if (error.status === 401 || error.status === 403) throw new InvalidAuthToken()
        throw new AuthVerificationUnavailable()
      }
      if (!data.user) throw new InvalidAuthToken()
      return { userId: data.user.id }
    } catch (error) {
      if (error instanceof InvalidAuthToken || error instanceof AuthVerificationUnavailable) {
        throw error
      }
      throw new AuthVerificationUnavailable()
    }
  }
}
