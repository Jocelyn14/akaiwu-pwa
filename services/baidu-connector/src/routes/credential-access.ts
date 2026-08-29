import { BaiduProviderError, type BaiduProvider } from '../baidu/provider.js'
import type {
  MutableConnectionRepository,
  MutableCredentialRepository,
  StoredCredentialInput,
} from '../repositories/connections.js'
import { openCredential, sealCredential } from '../security/credentials.js'

interface CredentialAccessDependencies {
  provider: BaiduProvider
  connections: MutableConnectionRepository
  credentials: MutableCredentialRepository
  clock: { now(): Date }
  credentialKeys: Map<number, Buffer>
  activeCredentialKeyVersion: number
}

class KeyedLock {
  private readonly tails = new Map<string, Promise<void>>()

  async run<Result>(key: string, work: () => Promise<Result>): Promise<Result> {
    const previous = this.tails.get(key) ?? Promise.resolve()
    let release = () => {}
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    this.tails.set(key, current)
    await previous
    try {
      return await work()
    } finally {
      release()
      if (this.tails.get(key) === current) this.tails.delete(key)
    }
  }
}

export type RemoteAccess = { connectionId: string; accessToken: string }
type CredentialBoundAccess = RemoteAccess & { encryptedRefreshToken: string }

export class BaiduReauthRequiredError extends Error {
  readonly code = 'BAIDU_REAUTH_REQUIRED'

  constructor() {
    super('Baidu authorization is required')
    this.name = 'BaiduReauthRequiredError'
  }
}

export interface CredentialAccess {
  get(userId: string, signal?: AbortSignal): Promise<RemoteAccess | null>
  runProviderCall<Result>(
    userId: string,
    operation: (access: RemoteAccess) => Promise<Result>,
    signal?: AbortSignal,
  ): Promise<Result | null>
}

export class BaiduCredentialAccess implements CredentialAccess {
  private readonly refreshLocks = new KeyedLock()

  constructor(private readonly dependencies: CredentialAccessDependencies) {}

  async get(userId: string, signal?: AbortSignal): Promise<RemoteAccess | null> {
    const access = await this.resolveAccess(userId, signal)
    return access && { connectionId: access.connectionId, accessToken: access.accessToken }
  }

  async runProviderCall<Result>(
    userId: string,
    operation: (access: RemoteAccess) => Promise<Result>,
    signal?: AbortSignal,
  ): Promise<Result | null> {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const access = await this.resolveAccess(userId, signal)
      if (!access) return null
      try {
        return await operation(access)
      } catch (error) {
        if (!(error instanceof BaiduProviderError) || error.code !== 'BAIDU_AUTH_INVALID') {
          throw error
        }
        const changed = await this.markNeedsReauth(userId, access)
        if (changed) throw new BaiduReauthRequiredError()
      }
    }
    throw new BaiduProviderError(
      'BAIDU_PROVIDER_UNAVAILABLE',
      'Baidu credentials changed repeatedly during provider authorization',
    )
  }

  private async resolveAccess(
    userId: string,
    signal?: AbortSignal,
  ): Promise<CredentialBoundAccess | null> {
    signal?.throwIfAborted()
    const connection = await this.dependencies.connections.findForUser(userId)
    if (!connection || connection.status !== 'connected') return null

    return this.refreshLocks.run(connection.id, async () => {
      signal?.throwIfAborted()
      const currentConnection = await this.dependencies.connections.findForUser(userId)
      const credential = await this.dependencies.credentials.findForUser(userId)
      if (
        !currentConnection ||
        currentConnection.id !== connection.id ||
        currentConnection.status !== 'connected' ||
        !credential ||
        credential.connectionId !== connection.id
      ) return null

      const currentAccessToken = openCredential(
        credential.encryptedAccessToken,
        this.dependencies.credentialKeys,
      )
      if (
        new Date(credential.tokenExpiresAt).getTime() >
        this.dependencies.clock.now().getTime() + 60_000
      ) return {
        connectionId: connection.id,
        accessToken: currentAccessToken,
        encryptedRefreshToken: credential.encryptedRefreshToken,
      }

      const refreshToken = openCredential(
        credential.encryptedRefreshToken,
        this.dependencies.credentialKeys,
      )
      let refreshed
      try {
        refreshed = await this.dependencies.provider.refreshToken(refreshToken, signal)
      } catch (error) {
        if (signal?.aborted) throw error
        if (!(error instanceof BaiduProviderError) || error.code !== 'BAIDU_AUTH_INVALID') {
          throw error
        }
        const changed = await this.markNeedsReauth(userId, {
          connectionId: connection.id,
          accessToken: currentAccessToken,
          encryptedRefreshToken: credential.encryptedRefreshToken,
        })
        if (changed) return null
        return this.winnerAccess(userId)
      }

      const updatedAt = this.dependencies.clock.now().toISOString()
      const key = this.dependencies.credentialKeys.get(
        this.dependencies.activeCredentialKeyVersion,
      )
      if (!key) throw new Error('Active credential key is unavailable')
      const stored: StoredCredentialInput = {
        encryptedAccessToken: sealCredential(
          refreshed.accessToken,
          key,
          this.dependencies.activeCredentialKeyVersion,
        ),
        encryptedRefreshToken: sealCredential(
          refreshed.refreshToken ?? refreshToken,
          key,
          this.dependencies.activeCredentialKeyVersion,
        ),
        tokenExpiresAt: refreshed.expiresAt.toISOString(),
        keyVersion: this.dependencies.activeCredentialKeyVersion,
        updatedAt,
      }
      const replaced = await this.dependencies.credentials.replaceCredentialIfCurrent(
        userId,
        connection.id,
        credential.encryptedRefreshToken,
        stored,
      )
      return replaced
        ? {
            connectionId: connection.id,
            accessToken: refreshed.accessToken,
            encryptedRefreshToken: stored.encryptedRefreshToken,
          }
        : this.winnerAccess(userId)
    })
  }

  private async markNeedsReauth(
    userId: string,
    access: CredentialBoundAccess,
  ): Promise<boolean> {
    return this.dependencies.credentials.markNeedsReauthIfCurrent(
      userId,
      access.connectionId,
      access.encryptedRefreshToken,
      this.dependencies.clock.now().toISOString(),
    )
  }

  private async winnerAccess(userId: string): Promise<CredentialBoundAccess | null> {
    const winner = await this.dependencies.credentials.findForUser(userId)
    const winnerConnection = await this.dependencies.connections.findForUser(userId)
    if (
      !winner ||
      !winnerConnection ||
      winnerConnection.id !== winner.connectionId ||
      winnerConnection.status !== 'connected'
    ) return null
    return {
      connectionId: winner.connectionId,
      accessToken: openCredential(winner.encryptedAccessToken, this.dependencies.credentialKeys),
      encryptedRefreshToken: winner.encryptedRefreshToken,
    }
  }
}
