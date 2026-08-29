import type { FastifyReply } from 'fastify'
import { BaiduProviderError } from '../baidu/provider.js'
import { BaiduReauthRequiredError } from './credential-access.js'

export function sendBaiduProviderError(
  reply: FastifyReply,
  error: unknown,
): FastifyReply | null {
  if (error instanceof BaiduReauthRequiredError) {
    return reply.code(401).send({ error: error.code })
  }
  if (!(error instanceof BaiduProviderError) || error.code !== 'BAIDU_RATE_LIMITED') {
    return null
  }
  return reply
    .header('retry-after', String(error.retryAfterSeconds ?? 1))
    .code(429)
    .send({ error: 'BAIDU_RATE_LIMITED' })
}
