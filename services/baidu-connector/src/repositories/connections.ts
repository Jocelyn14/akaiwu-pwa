import type { CloudConnection } from '@frame-index/baidu-contracts'

export interface QueryExecutor {
  query<Row>(text: string, values: readonly unknown[]): Promise<{ rows: Row[] }>
}

export interface ConnectionRepository {
  findForUser(userId: string): Promise<CloudConnection | null>
}

export interface MutableConnectionRepository extends ConnectionRepository {
  saveConnected(input: ConnectedAccountInput): Promise<CloudConnection>
  markNeedsReauth(userId: string, updatedAt: string): Promise<void>
}

export interface ConnectedAccountInput {
  userId: string
  accountLabel: string
  grantedScopes: string[]
  updatedAt: string
}

export interface StoredCredential {
  connectionId: string
  encryptedAccessToken: string
  encryptedRefreshToken: string
  tokenExpiresAt: string
  keyVersion: number
  updatedAt: string
}

export interface CredentialRepository {
  findForUser(userId: string): Promise<StoredCredential | null>
}

export interface ConnectionDisconnector {
  disconnectForUser(userId: string, updatedAt: string): Promise<void>
}

export interface MutableCredentialRepository extends CredentialRepository {
  saveForUser(userId: string, credential: StoredCredentialInput): Promise<void>
  saveConnectedWithCredential(input: ConnectedCredentialInput): Promise<CloudConnection>
  replaceCredentialIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    credential: StoredCredentialInput,
  ): Promise<boolean>
  markNeedsReauthIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    updatedAt: string,
  ): Promise<boolean>
}

export interface StoredCredentialInput {
  encryptedAccessToken: string
  encryptedRefreshToken: string
  tokenExpiresAt: string
  keyVersion: number
  updatedAt: string
}

export interface ConnectedCredentialInput extends ConnectedAccountInput {
  credential: StoredCredentialInput
}

interface ConnectionRow {
  id: string
  user_id: string
  provider: CloudConnection['provider']
  account_label: string
  status: CloudConnection['status']
  granted_scopes: string[]
  last_synced_at: Date | string | null
  created_at: Date | string
  updated_at: Date | string
}

interface CredentialRow {
  connection_id: string
  encrypted_access_token: string
  encrypted_refresh_token: string
  token_expires_at: Date | string
  key_version: number
  updated_at: Date | string
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString()
}

function toConnection(row: ConnectionRow): CloudConnection {
  return {
    id: row.id,
    ownerId: row.user_id,
    provider: row.provider,
    accountLabel: row.account_label,
    status: row.status,
    grantedScopes: row.granted_scopes,
    lastSyncedAt: row.last_synced_at === null ? null : iso(row.last_synced_at),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }
}

export class PostgresConnectionRepository implements MutableConnectionRepository {
  constructor(private readonly database: QueryExecutor) {}

  async findForUser(userId: string): Promise<CloudConnection | null> {
    const result = await this.database.query<ConnectionRow>(
      `select id, user_id, provider, account_label, status, granted_scopes,
              last_synced_at, created_at, updated_at
         from public.cloud_connections
        where user_id = $1 and provider = 'baidu'
        limit 1`,
      [userId],
    )
    return result.rows[0] ? toConnection(result.rows[0]) : null
  }

  async saveConnected(input: ConnectedAccountInput): Promise<CloudConnection> {
    const result = await this.database.query<ConnectionRow>(
      `insert into public.cloud_connections
              (user_id, provider, account_label, status, granted_scopes, updated_at)
       values ($1, 'baidu', $2, 'connected', $3, $4)
       on conflict (user_id, provider) do update
         set account_label = excluded.account_label,
             status = 'connected',
             granted_scopes = excluded.granted_scopes,
             updated_at = excluded.updated_at
       returning id, user_id, provider, account_label, status, granted_scopes,
                 last_synced_at, created_at, updated_at`,
      [input.userId, input.accountLabel, input.grantedScopes, input.updatedAt],
    )
    const row = result.rows[0]
    if (!row) throw new Error('Connected account was not persisted')
    return toConnection(row)
  }

  async markNeedsReauth(userId: string, updatedAt: string): Promise<void> {
    await this.database.query(
      `update public.cloud_connections
          set status = 'needs_reauth', updated_at = $2
        where user_id = $1 and provider = 'baidu'`,
      [userId, updatedAt],
    )
  }
}

export class PostgresCredentialRepository implements MutableCredentialRepository, ConnectionDisconnector {
  constructor(
    private readonly database: QueryExecutor,
    private readonly connections: ConnectionRepository,
  ) {}

  async findForUser(userId: string): Promise<StoredCredential | null> {
    const ownedConnection = await this.connections.findForUser(userId)
    if (!ownedConnection) return null

    const result = await this.database.query<CredentialRow>(
      `select connection_id, encrypted_access_token, encrypted_refresh_token,
              token_expires_at, key_version, updated_at
         from private.cloud_credentials
        where connection_id = $1`,
      [ownedConnection.id],
    )
    const row = result.rows[0]
    if (!row) return null
    return {
      connectionId: row.connection_id,
      encryptedAccessToken: row.encrypted_access_token,
      encryptedRefreshToken: row.encrypted_refresh_token,
      tokenExpiresAt: iso(row.token_expires_at),
      keyVersion: row.key_version,
      updatedAt: iso(row.updated_at),
    }
  }

  async disconnectForUser(userId: string, updatedAt: string): Promise<void> {
    await this.database.query(
      `with owned_connection as (
         select connection.id
           from public.cloud_connections connection
          where connection.user_id = $1
            and connection.provider = 'baidu'
          for update
       ), deleted_credential as (
         delete from private.cloud_credentials credential
          using owned_connection
          where credential.connection_id = owned_connection.id
         returning credential.connection_id
       )
       update public.cloud_connections connection
          set status = 'disconnected', updated_at = $2
        where connection.id in (select id from owned_connection)
          and (
            connection.status <> 'disconnected'
            or exists (select 1 from deleted_credential)
          )`,
      [userId, updatedAt],
    )
  }

  async saveForUser(userId: string, credential: StoredCredentialInput): Promise<void> {
    const ownedConnection = await this.connections.findForUser(userId)
    if (!ownedConnection) throw new Error('Connection ownership is required')

    await this.database.query(
      `insert into private.cloud_credentials
              (connection_id, encrypted_access_token, encrypted_refresh_token,
               token_expires_at, key_version, updated_at)
       values ($1, $2, $3, $4, $5, $6)
       on conflict (connection_id) do update
         set encrypted_access_token = excluded.encrypted_access_token,
             encrypted_refresh_token = excluded.encrypted_refresh_token,
             token_expires_at = excluded.token_expires_at,
             key_version = excluded.key_version,
             updated_at = excluded.updated_at`,
      [
        ownedConnection.id,
        credential.encryptedAccessToken,
        credential.encryptedRefreshToken,
        credential.tokenExpiresAt,
        credential.keyVersion,
        credential.updatedAt,
      ],
    )
  }

  async saveConnectedWithCredential(input: ConnectedCredentialInput): Promise<CloudConnection> {
    const result = await this.database.query<ConnectionRow>(
      `with connected as (
         insert into public.cloud_connections
                (user_id, provider, account_label, status, granted_scopes, updated_at)
         values ($1, 'baidu', $2, 'connected', $3, $4)
         on conflict (user_id, provider) do update
           set account_label = excluded.account_label,
               status = 'connected',
               granted_scopes = excluded.granted_scopes,
               updated_at = excluded.updated_at
         returning id, user_id, provider, account_label, status, granted_scopes,
                   last_synced_at, created_at, updated_at
       ), saved_credential as (
         insert into private.cloud_credentials
                (connection_id, encrypted_access_token, encrypted_refresh_token,
                 token_expires_at, key_version, updated_at)
         select id, $5, $6, $7, $8, $4 from connected
         on conflict (connection_id) do update
           set encrypted_access_token = excluded.encrypted_access_token,
               encrypted_refresh_token = excluded.encrypted_refresh_token,
               token_expires_at = excluded.token_expires_at,
               key_version = excluded.key_version,
               updated_at = excluded.updated_at
         returning connection_id
       )
       select connected.*
         from connected
         join saved_credential on saved_credential.connection_id = connected.id`,
      [
        input.userId,
        input.accountLabel,
        input.grantedScopes,
        input.updatedAt,
        input.credential.encryptedAccessToken,
        input.credential.encryptedRefreshToken,
        input.credential.tokenExpiresAt,
        input.credential.keyVersion,
      ],
    )
    const row = result.rows[0]
    if (!row) throw new Error('Connected account and credential were not persisted')
    return toConnection(row)
  }

  async replaceCredentialIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    credential: StoredCredentialInput,
  ): Promise<boolean> {
    const result = await this.database.query<{ connection_id: string }>(
      `with replaced as (
         update private.cloud_credentials credential
            set encrypted_access_token = $4,
                encrypted_refresh_token = $5,
                token_expires_at = $6,
                key_version = $7,
                updated_at = $8
           from public.cloud_connections connection
          where credential.connection_id = connection.id
            and connection.user_id = $1
            and connection.provider = 'baidu'
            and connection.id = $2
            and credential.encrypted_refresh_token = $3
         returning credential.connection_id
       ), connected as (
         update public.cloud_connections
            set status = 'connected', updated_at = $8
          where id in (select connection_id from replaced)
         returning id
       )
       select replaced.connection_id
         from replaced join connected on connected.id = replaced.connection_id`,
      [
        userId,
        connectionId,
        expectedEncryptedRefreshToken,
        credential.encryptedAccessToken,
        credential.encryptedRefreshToken,
        credential.tokenExpiresAt,
        credential.keyVersion,
        credential.updatedAt,
      ],
    )
    return result.rows.length === 1
  }

  async markNeedsReauthIfCurrent(
    userId: string,
    connectionId: string,
    expectedEncryptedRefreshToken: string,
    updatedAt: string,
  ): Promise<boolean> {
    const result = await this.database.query<{ id: string }>(
      `with current_credential as (
         update private.cloud_credentials credential
            set updated_at = credential.updated_at
           from public.cloud_connections connection
          where connection.user_id = $1
            and connection.provider = 'baidu'
            and connection.id = $2
            and credential.connection_id = connection.id
            and credential.encrypted_refresh_token = $3
         returning credential.connection_id
       )
       update public.cloud_connections
          set status = 'needs_reauth', updated_at = $4
        where id in (select connection_id from current_credential)
       returning id`,
      [userId, connectionId, expectedEncryptedRefreshToken, updatedAt],
    )
    return result.rows.length === 1
  }
}
