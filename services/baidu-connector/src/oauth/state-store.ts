import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'

const stateLifetimeMilliseconds = 10 * 60 * 1000

interface StateRecord {
  userId: string
  callbackNonceHash: Buffer
  expiresAt: number
}

export interface OAuthStateStore {
  issue(userId: string, callbackNonce: string, now: Date): string
  consume(
    state: string,
    callbackNonce: string | null,
    now: Date,
    expectedUserId?: string,
  ): { userId: string } | null
}

function nonceHash(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest()
}

export class InMemoryOAuthStateStore implements OAuthStateStore {
  private readonly records = new Map<string, StateRecord>()

  constructor(private readonly createState: () => string = () => randomBytes(32).toString('base64url')) {}

  private purgeExpired(now: Date): void {
    const timestamp = now.getTime()
    for (const [state, record] of this.records) {
      if (timestamp >= record.expiresAt) this.records.delete(state)
    }
  }

  issue(userId: string, callbackNonce: string, now: Date): string {
    this.purgeExpired(now)
    let state = this.createState()
    while (this.records.has(state)) state = this.createState()
    this.records.set(state, {
      userId,
      callbackNonceHash: nonceHash(callbackNonce),
      expiresAt: now.getTime() + stateLifetimeMilliseconds,
    })
    return state
  }

  consume(
    state: string,
    callbackNonce: string | null,
    now: Date,
    expectedUserId?: string,
  ): { userId: string } | null {
    this.purgeExpired(now)
    const record = this.records.get(state)
    this.records.delete(state)
    if (
      !record ||
      callbackNonce === null ||
      !timingSafeEqual(record.callbackNonceHash, nonceHash(callbackNonce)) ||
      now.getTime() >= record.expiresAt ||
      (expectedUserId !== undefined && record.userId !== expectedUserId)
    ) {
      return null
    }
    return { userId: record.userId }
  }
}
