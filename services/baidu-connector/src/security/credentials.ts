import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

const algorithm = 'aes-256-gcm'
const ivLength = 12
const authTagLength = 16
const aadEnvelopeVersion = 'v2'

function assertKey(key: Buffer): void {
  if (key.length !== 32) throw new Error('Credential encryption keys must be 32 bytes')
}

function decodePart(value: string, expectedLength?: number): Buffer {
  if (!/^[A-Za-z0-9_-]*$/.test(value)) throw new Error('Credential envelope is malformed')
  const decoded = Buffer.from(value, 'base64url')
  if (decoded.toString('base64url') !== value) {
    throw new Error('Credential envelope is malformed')
  }
  if (expectedLength !== undefined && decoded.length !== expectedLength) {
    throw new Error('Credential envelope is malformed')
  }
  return decoded
}

export function sealCredential(value: string, key: Buffer, keyVersion: number): string {
  assertKey(key)
  if (!Number.isSafeInteger(keyVersion) || keyVersion < 1) {
    throw new Error('Credential key version must be a positive integer')
  }

  const iv = randomBytes(ivLength)
  const cipher = createCipheriv(algorithm, key, iv, { authTagLength })
  const authenticatedHeader = `${aadEnvelopeVersion}.${keyVersion}`
  cipher.setAAD(Buffer.from(authenticatedHeader, 'ascii'))
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  const authTag = cipher.getAuthTag()

  return [
    aadEnvelopeVersion,
    String(keyVersion),
    iv.toString('base64url'),
    authTag.toString('base64url'),
    ciphertext.toString('base64url'),
  ].join('.')
}

export function openCredential(envelope: string, keys: Map<number, Buffer>): string {
  const parts = envelope.split('.')
  const isLegacy = parts.length === 4
  const isAadEnvelope = parts.length === 5 && parts[0] === aadEnvelopeVersion
  const keyVersionPart = isLegacy ? parts[0] : parts[1]
  if ((!isLegacy && !isAadEnvelope) || !/^[1-9]\d*$/.test(keyVersionPart)) {
    throw new Error('Credential envelope is malformed')
  }

  const keyVersion = Number(keyVersionPart)
  if (!Number.isSafeInteger(keyVersion)) {
    throw new Error('Credential envelope is malformed')
  }
  const key = keys.get(keyVersion)
  if (!key) throw new Error('Credential key version is unavailable')
  assertKey(key)

  const partOffset = isLegacy ? 0 : 1
  const iv = decodePart(parts[partOffset + 1], ivLength)
  const authTag = decodePart(parts[partOffset + 2], authTagLength)
  const ciphertext = decodePart(parts[partOffset + 3])
  const decipher = createDecipheriv(algorithm, key, iv, { authTagLength })
  if (isAadEnvelope) {
    decipher.setAAD(Buffer.from(`${aadEnvelopeVersion}.${keyVersionPart}`, 'ascii'))
  }
  decipher.setAuthTag(authTag)

  return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8')
}
