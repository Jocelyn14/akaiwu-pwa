import { StrictMode, useEffect, useMemo, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import type { Session, SupabaseClient } from '@supabase/supabase-js'
import { FrameIndexApp } from './App'
import { ArchiveDatabase } from './data/archive-database'
import { createConfiguredSupabaseClient, SupabaseRemoteArchive } from './data/cloud-sync'
import { BaiduClient } from './data/baidu-client'
import { claimPrivatePreviewCacheForOwner, clearPrivatePreviewCache } from './offline/private-preview-cache'

const client = createConfiguredSupabaseClient()
const localDatabase = new ArchiveDatabase('frame-index', 'local-user')

function SignIn({ client: authClient }: { client: SupabaseClient }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(event: FormEvent) {
    event.preventDefault()
    setBusy(true)
    setError('')
    const result = await authClient.auth.signInWithPassword({ email, password })
    if (result.error) setError(result.error.message)
    setBusy(false)
  }

  return (
    <main className="auth-shell">
      <section className="auth-card">
        <div className="brand-mark">FI</div>
        <p className="eyebrow">INVITATION ONLY</p>
        <h1>FRAME INDEX</h1>
        <p>阿凱巫 · 仅限受邀账户</p>
        <form onSubmit={submit}>
          <label><span>邮箱</span><input type="email" required autoComplete="email" value={email} onChange={(event) => setEmail(event.target.value)} /></label>
          <label><span>密码</span><input type="password" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} /></label>
          {error && <p className="field-error" role="alert">{error}</p>}
          <button className="primary-action" type="submit" disabled={busy}>{busy ? '正在登录…' : '进入档案'}</button>
        </form>
      </section>
    </main>
  )
}

function ConnectedArchive({ session, authClient }: { session: Session; authClient: SupabaseClient }) {
  const ownerId = session.user.id
  const database = useMemo(() => new ArchiveDatabase(`frame-index-${ownerId}`, ownerId), [ownerId])
  const remote = useMemo(() => new SupabaseRemoteArchive(authClient), [authClient])
  const baiduClient = useMemo(() => new BaiduClient(async () => {
    const { data } = await authClient.auth.getSession()
    return data.session?.access_token ?? null
  }, import.meta.env.VITE_BAIDU_CONNECTOR_BASE_URL || '/api'), [authClient])
  const [ready, setReady] = useState(false)
  const [syncWarning, setSyncWarning] = useState('')

  useEffect(() => {
    let active = true
    async function hydrate() {
      database.beginCloudHydration()
      try {
        await remote.flushMutations(database)
        const snapshot = await remote.loadSnapshot(ownerId)
        await database.replaceSnapshot(snapshot)
      } catch {
        if (active) setSyncWarning('云端暂不可用，已打开此设备上的离线档案。')
      } finally {
        if (active) setReady(true)
      }
    }
    void hydrate()
    return () => {
      active = false
      database.beginCloudHydration()
    }
  }, [database, ownerId, remote])

  if (!ready) return <div className="boot-state">正在连接私人档案…</div>
  return (
    <>
      {syncWarning && <div className="global-sync-warning" role="status">{syncWarning}</div>}
      <FrameIndexApp database={database} ownerId={ownerId} remote={remote} baiduClient={baiduClient} onSignOut={async () => {
        await clearPrivatePreviewCache()
        await authClient.auth.signOut()
      }} />
    </>
  )
}

function Root() {
  const [session, setSession] = useState<Session | null>(null)
  const [checkingSession, setCheckingSession] = useState(Boolean(client))

  useEffect(() => {
    if (!client) return
    client.auth.getSession().then(async ({ data }) => {
      if (data.session) await claimPrivatePreviewCacheForOwner(data.session.user.id)
      setSession(data.session)
      setCheckingSession(false)
    })
    const { data } = client.auth.onAuthStateChange((event, nextSession) => {
      if (event === 'SIGNED_OUT') void clearPrivatePreviewCache()
      else if (nextSession) void claimPrivatePreviewCacheForOwner(nextSession.user.id)
      setSession(nextSession)
    })
    return () => data.subscription.unsubscribe()
  }, [])

  if (!client) return <FrameIndexApp database={localDatabase} ownerId="local-user" />
  if (checkingSession) return <div className="boot-state">正在读取登录状态…</div>
  if (!session) return <SignIn client={client} />
  return <ConnectedArchive session={session} authClient={client} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode><Root /></StrictMode>
)
