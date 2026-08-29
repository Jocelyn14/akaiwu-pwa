import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { BaiduProvider } from '../baidu/provider.js'
import type { OAuthStateStore } from '../oauth/state-store.js'
import type {
  MutableConnectionRepository,
  MutableCredentialRepository,
} from '../repositories/connections.js'
import { sealCredential } from '../security/credentials.js'
import { sendBaiduProviderError } from './provider-errors.js'

export type Authenticate = (
  request: FastifyRequest,
  reply: FastifyReply,
) => Promise<string | null>

interface OAuthRouteDependencies {
  provider: BaiduProvider
  states: OAuthStateStore
  connections: MutableConnectionRepository
  credentials: MutableCredentialRepository
  clock: { now(): Date }
  publicUrl: string
  redirectUri: string
  credentialKeys: Map<number, Buffer>
  activeCredentialKeyVersion: number
  enableFakeConsent: boolean
  authenticate: Authenticate
}

interface CallbackQuery {
  code?: string
  state?: string
}

interface ConsentQuery {
  state?: string
}

interface ManualAuthorizationBody {
  code?: string
  state?: string
}

const callbackNonceCookie = 'baidu_oauth_nonce'
const manualAuthorizationNonce = 'manual-oob'

function nonceCookie(value: string, maxAge: number): string {
  return [
    `${callbackNonceCookie}=${value}`,
    'Path=/api/baidu/oauth/callback',
    `Max-Age=${maxAge}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
  ].join('; ')
}

function readCookie(request: FastifyRequest): string | null {
  const header = request.headers.cookie
  if (!header) return null
  for (const part of header.split(';')) {
    const separator = part.indexOf('=')
    if (separator < 0) continue
    if (part.slice(0, separator).trim() === callbackNonceCookie) {
      return part.slice(separator + 1).trim() || null
    }
  }
  return null
}

export function registerOAuthRoutes(app: FastifyInstance, deps: OAuthRouteDependencies): void {
  async function connectAccount(userId: string, code: string, reply: FastifyReply) {
    let tokens
    let account
    try {
      tokens = await deps.provider.exchangeCode(code, deps.redirectUri)
      account = await deps.provider.account(tokens.accessToken)
    } catch (error) {
      const providerError = sendBaiduProviderError(reply, error)
      if (providerError) return providerError
      throw error
    }
    const updatedAt = deps.clock.now().toISOString()
    const key = deps.credentialKeys.get(deps.activeCredentialKeyVersion)
    if (!key) throw new Error('Active credential key is unavailable')
    if (!tokens.refreshToken) throw new Error('OAuth exchange did not return a refresh token')
    await deps.credentials.saveConnectedWithCredential({
      userId,
      accountLabel: account.label,
      grantedScopes: tokens.scopes,
      updatedAt,
      credential: {
        encryptedAccessToken: sealCredential(
          tokens.accessToken,
          key,
          deps.activeCredentialKeyVersion,
        ),
        encryptedRefreshToken: sealCredential(
          tokens.refreshToken,
          key,
          deps.activeCredentialKeyVersion,
        ),
        tokenExpiresAt: tokens.expiresAt.toISOString(),
        keyVersion: deps.activeCredentialKeyVersion,
        updatedAt,
      },
    })
  }

  app.post('/api/baidu/oauth/start', async (request, reply) => {
    const userId = await deps.authenticate(request, reply)
    if (!userId) return
    if (deps.redirectUri === 'oob') {
      const state = deps.states.issue(userId, manualAuthorizationNonce, deps.clock.now())
      return {
        authorizeUrl: deps.provider.authorizationUrl({ state, redirectUri: deps.redirectUri }),
        flow: 'manual',
        state,
      }
    }
    const callbackNonce = randomBytes(32).toString('base64url')
    const state = deps.states.issue(userId, callbackNonce, deps.clock.now())
    reply.header('set-cookie', nonceCookie(callbackNonce, 600))
    return {
      authorizeUrl: deps.provider.authorizationUrl({ state, redirectUri: deps.redirectUri }),
      flow: 'redirect',
    }
  })

  app.post<{ Body: ManualAuthorizationBody }>(
    '/api/baidu/oauth/complete',
    async (request, reply) => {
      if (deps.redirectUri !== 'oob') return reply.code(404).send({ error: 'Request Error' })
      const userId = await deps.authenticate(request, reply)
      if (!userId) return
      const code = request.body?.code?.trim()
      const state = request.body?.state?.trim()
      if (!code || !state || code.length > 512 || state.length > 512) {
        return reply.code(400).send({ error: 'Request Error' })
      }
      const storedState = deps.states.consume(
        state,
        manualAuthorizationNonce,
        deps.clock.now(),
        userId,
      )
      if (!storedState) return reply.code(403).send({ error: 'Request Error' })
      const result = await connectAccount(storedState.userId, code, reply)
      if (result) return result
      return reply.code(204).send()
    },
  )

  if (deps.enableFakeConsent) {
    app.get<{ Querystring: ConsentQuery }>(
      '/api/baidu/oauth/fake-consent',
      async (request, reply) => {
        if (!request.query.state) return reply.code(400).send({ error: 'Request Error' })
        const callback = new URL(deps.redirectUri)
        callback.searchParams.set('code', 'fake-code')
        callback.searchParams.set('state', request.query.state)
        return reply.redirect(callback.toString())
      },
    )
  }

  app.get<{ Querystring: CallbackQuery }>(
    '/api/baidu/oauth/callback',
    async (request, reply) => {
      const callbackNonce = readCookie(request)
      reply.header('set-cookie', nonceCookie('', 0))
      const { code, state } = request.query
      if (!code || !state) return reply.code(400).send({ error: 'Request Error' })

      let expectedUserId: string | undefined
      if (request.headers.authorization !== undefined) {
        expectedUserId = (await deps.authenticate(request, reply)) ?? undefined
        if (!expectedUserId) return
      }
      const storedState = deps.states.consume(
        state,
        callbackNonce,
        deps.clock.now(),
        expectedUserId,
      )
      if (!storedState) {
        return reply
          .code(expectedUserId === undefined ? 400 : 403)
          .send({ error: 'Request Error' })
      }

      const result = await connectAccount(storedState.userId, code, reply)
      if (result) return result
      return reply.redirect(`${deps.publicUrl.replace(/\/$/, '')}/?baidu=connected`)
    },
  )
}
