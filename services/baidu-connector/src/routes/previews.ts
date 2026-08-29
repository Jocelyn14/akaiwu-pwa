import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { PreviewRetryQueue } from '../preview/preview-worker.js'

export type PreviewRetryRepository = PreviewRetryQueue

interface PreviewRouteDependencies {
  previews: PreviewRetryRepository
  authenticate(request: FastifyRequest, reply: FastifyReply): Promise<string | null>
}

interface PhotoParams {
  photoId: string
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export function registerPreviewRoutes(
  app: FastifyInstance,
  deps: PreviewRouteDependencies,
): void {
  app.post<{ Params: PhotoParams }>(
    '/api/photos/:photoId/preview/retry',
    async (request, reply) => {
      const userId = await deps.authenticate(request, reply)
      if (!userId) return
      if (!uuidPattern.test(request.params.photoId)) {
        return reply.code(400).send({ error: 'Request Error' })
      }

      const retried = await deps.previews.retryFailed(userId, request.params.photoId)
      if (retried === 0) return reply.code(404).send({ error: 'PREVIEW_NOT_FOUND' })
      return reply.code(202).send({ status: 'pending' })
    },
  )
}
