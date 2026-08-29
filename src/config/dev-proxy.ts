export function assertLoopbackProxyTarget(value: string): string {
  let target: URL
  try {
    target = new URL(value)
  } catch {
    throw new Error('BAIDU_CONNECTOR_DEV_TARGET must be a valid loopback HTTP(S) origin')
  }
  const loopbackHosts = new Set(['127.0.0.1', 'localhost', '[::1]'])
  if (
    !['http:', 'https:'].includes(target.protocol)
    || !loopbackHosts.has(target.hostname)
    || target.username
    || target.password
    || target.pathname !== '/'
    || target.search
    || target.hash
  ) {
    throw new Error('BAIDU_CONNECTOR_DEV_TARGET must be a loopback HTTP(S) origin')
  }
  return target.origin
}
