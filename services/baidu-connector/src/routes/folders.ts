import type { RemoteFolder } from '@frame-index/baidu-contracts'
import type { FastifyInstance } from 'fastify'
import { BaiduProviderError, type BaiduProvider } from '../baidu/provider.js'
import type { Authenticate } from './oauth.js'
import type { CredentialAccess } from './credential-access.js'
import { sendBaiduProviderError } from './provider-errors.js'

interface FolderRouteDependencies {
  provider: BaiduProvider
  access: CredentialAccess
  authenticate: Authenticate
}

interface FolderQuery {
  parent_id?: string | string[]
  cursor?: string | string[]
}

function queryValue(value: unknown, maximumLength: number, required: boolean): string | null {
  if (value === undefined) return required ? null : ''
  if (typeof value !== 'string' || value.length === 0 || value.length > maximumLength) return null
  if (value !== value.trim()) return null
  return value
}

function publicFolder(folder: RemoteFolder): RemoteFolder {
  return {
    id: folder.id,
    name: folder.name,
    path: folder.path,
    webUrl: folder.webUrl,
  }
}

export function registerFolderRoutes(app: FastifyInstance, deps: FolderRouteDependencies): void {
  app.get<{ Querystring: FolderQuery }>('/api/baidu/folders', async (request, reply) => {
    const userId = await deps.authenticate(request, reply)
    if (!userId) return
    const parentId = queryValue(request.query.parent_id, 2_048, true)
    const cursor = queryValue(request.query.cursor, 256, false)
    if (parentId === null || cursor === null) {
      return reply.code(400).send({ error: 'Request Error' })
    }

    try {
      const page = await deps.access.runProviderCall(userId, (access) =>
        deps.provider.folders(access.accessToken, parentId, cursor || null))
      if (!page) {
        return reply.code(401).send({ error: 'BAIDU_REAUTH_REQUIRED' })
      }
      return {
        items: page.items.map(publicFolder),
        nextCursor: page.nextCursor,
      }
    } catch (error) {
      const providerError = sendBaiduProviderError(reply, error)
      if (providerError) return providerError
      if (error instanceof BaiduProviderError) {
        return reply.code(502).send({ error: error.code })
      }
      throw error
    }
  })
}
