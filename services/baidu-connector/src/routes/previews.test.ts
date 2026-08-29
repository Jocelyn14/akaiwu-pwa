import { afterEach, describe, expect, it } from 'vitest'
import { createConnectorApp } from '../app.js'
import type { PreviewRetryRepository } from './previews.js'

const photoId = '11111111-1111-4111-8111-111111111111'
const apps: ReturnType<typeof createConnectorApp>[] = []

afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()))
})

function buildApp(retries: PreviewRetryRepository) {
  const app = createConnectorApp({
    async verifyUser(token) {
      if (token === 'alice-token') return { userId: 'alice' }
      if (token === 'bob-token') return { userId: 'bob' }
      throw new Error('invalid token')
    },
    connections: { async findForUser() { return null } },
    credentials: { async findForUser() { return null } },
    clock: { now: () => new Date('2026-08-26T00:00:00.000Z') },
    previewRetries: retries,
  })
  apps.push(app)
  return app
}

describe('preview retry route', () => {
  it('moves an owned failed preview back to pending', async () => {
    const calls: Array<{ userId: string; photoId: string }> = []
    const app = buildApp({
      async retryFailed(userId, requestedPhotoId) {
        calls.push({ userId, photoId: requestedPhotoId })
        return 2
      },
    })

    const response = await app.inject({
      method: 'POST',
      url: `/api/photos/${photoId}/preview/retry`,
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(202)
    expect(response.json()).toEqual({ status: 'pending' })
    expect(calls).toEqual([{ userId: 'alice', photoId }])
  })

  it("does not reveal whether another user's photo exists", async () => {
    const app = buildApp({ async retryFailed() { return 0 } })

    const response = await app.inject({
      method: 'POST',
      url: `/api/photos/${photoId}/preview/retry`,
      headers: { authorization: 'Bearer bob-token' },
    })

    expect(response.statusCode).toBe(404)
    expect(response.json()).toEqual({ error: 'PREVIEW_NOT_FOUND' })
  })

  it('rejects malformed photo identifiers before querying the repository', async () => {
    let called = false
    const app = buildApp({
      async retryFailed() {
        called = true
        return 1
      },
    })

    const response = await app.inject({
      method: 'POST',
      url: '/api/photos/not-a-uuid/preview/retry',
      headers: { authorization: 'Bearer alice-token' },
    })

    expect(response.statusCode).toBe(400)
    expect(response.json()).toEqual({ error: 'Request Error' })
    expect(called).toBe(false)
  })
})
