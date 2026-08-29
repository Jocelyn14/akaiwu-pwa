import { spawn, spawnSync } from 'node:child_process'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const serviceRoot = join(import.meta.dirname, '..')
const repositoryRoot = join(serviceRoot, '..', '..')
const temporaryRoot = await mkdtemp(join(tmpdir(), 'frame-index-connector-runtime-'))
const deployment = join(temporaryRoot, 'app')
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'

async function unusedPort() {
  const server = createServer()
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('failed to allocate a smoke-test port')
  await new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()))
  return address.port
}

async function waitForListening(child, port) {
  const deadline = Date.now() + 10_000
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`production connector exited before listening with status ${child.exitCode}`)
    }
    const connected = await new Promise((resolve) => {
      const socket = createServer().listen({ host: '127.0.0.1', port, exclusive: true })
      socket.once('error', () => resolve(true))
      socket.once('listening', () => socket.close(() => resolve(false)))
    })
    if (connected) return
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error('production connector did not listen within 10 seconds')
}

try {
  const deployArguments = [
    '--config.inject-workspace-packages=true',
    '--filter', '@frame-index/baidu-connector', 'deploy', '--prod', deployment,
  ]
  const pnpmScript = process.env.npm_execpath
  const deployed = spawnSync(
    pnpmScript ? process.execPath : pnpm,
    pnpmScript ? [pnpmScript, ...deployArguments] : deployArguments,
    { cwd: repositoryRoot, encoding: 'utf8', shell: !pnpmScript && process.platform === 'win32' },
  )
  if (deployed.status !== 0) {
    throw new Error(`production deployment failed\n${deployed.stdout ?? ''}${deployed.stderr ?? ''}`)
  }

  await access(join(deployment, 'dist', 'server.js'))
  const packageJson = JSON.parse(await readFile(join(deployment, 'package.json'), 'utf8'))
  if (packageJson.dependencies?.['@frame-index/baidu-contracts']) {
    throw new Error('production package declares the workspace contracts package')
  }
  await access(join(deployment, 'node_modules', '@frame-index', 'baidu-contracts'))
    .then(() => {
      throw new Error('production deployment still depends on the workspace contracts package')
    }, () => undefined)

  const port = await unusedPort()
  const child = spawn(process.execPath, ['dist/server.js'], {
    cwd: deployment,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: 'postgresql://frame_index_connector:password@127.0.0.1:1/frame_index',
      SUPABASE_URL: 'https://supabase.example.com',
      SUPABASE_SERVICE_ROLE_KEY: `sb_secret_${'a'.repeat(20)}`,
      CREDENTIAL_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
      FRAME_INDEX_PUBLIC_URL: 'https://frame-index.example.com',
      BAIDU_REDIRECT_URI: 'https://connector.example.com/api/baidu/oauth/callback',
      BAIDU_PROVIDER_MODE: 'http',
      BAIDU_AUTHORIZE_URL: 'https://openapi.baidu.com/oauth/2.0/authorize',
      BAIDU_TOKEN_URL: 'https://openapi.baidu.com/oauth/2.0/token',
      BAIDU_FILE_API_URL: 'https://pan.baidu.com/rest/2.0/xpan/file',
      BAIDU_MULTIMEDIA_API_URL: 'https://pan.baidu.com/rest/2.0/xpan/multimedia',
      BAIDU_CLIENT_ID: 'runtime-smoke-client',
      BAIDU_CLIENT_SECRET: 'runtime-smoke-secret',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  try {
    await waitForListening(child, port)
  } catch (error) {
    throw new Error(`${error.message}\n${output}`)
  } finally {
    child.kill('SIGTERM')
    await new Promise((resolve) => child.once('exit', resolve))
  }
  process.stdout.write('production connector runtime smoke passed\n')
} finally {
  await rm(temporaryRoot, { recursive: true, force: true })
}
