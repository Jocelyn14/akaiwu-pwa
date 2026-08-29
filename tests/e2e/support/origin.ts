const configuredPort = process.env.FRAME_INDEX_E2E_PORT ?? '42831'
const parsedPort = Number(configuredPort)

if (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535) {
  throw new Error('FRAME_INDEX_E2E_PORT must be an integer between 1024 and 65535')
}

export const e2ePort = parsedPort
export const e2eOrigin = `http://127.0.0.1:${e2ePort}`
