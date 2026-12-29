import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import type { MachairaDatabase } from './database.js'

interface EncodedSecret {
  ciphertext: Buffer
  iv: Buffer
  auth_tag: Buffer
}

export function parseSecretKey(encoded: string): Buffer {
  const key = Buffer.from(encoded, 'base64')
  if (key.length !== 32) throw new Error('MACHAIRA_SECRET_KEY must be a base64-encoded 32-byte key')
  return key
}

export class SecretStore {
  constructor(
    private readonly db: MachairaDatabase,
    private readonly key: Buffer
  ) {}

  versionToken(purpose: string, values: string[]): string {
    return createHmac('sha256', this.key).update(JSON.stringify([purpose, ...values])).digest('base64url')
  }

  private encrypt(aad: string, value: string): EncodedSecret {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', this.key, iv)
    cipher.setAAD(Buffer.from(aad, 'utf8'))
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return { ciphertext, iv, auth_tag: cipher.getAuthTag() }
  }

  private decrypt(aad: string, row: EncodedSecret): string {
    const decipher = createDecipheriv('aes-256-gcm', this.key, row.iv)
    decipher.setAAD(Buffer.from(aad, 'utf8'))
    decipher.setAuthTag(row.auth_tag)
    return Buffer.concat([decipher.update(row.ciphertext), decipher.final()]).toString('utf8')
  }

  set(userId: string, name: string, value: string): void {
    if (!name.trim()) throw new Error('Secret name is required')
    const { ciphertext, iv, auth_tag } = this.encrypt(`${userId}:${name}`, value)
    this.db.prepare(`
      INSERT INTO user_secrets (user_id, name, ciphertext, iv, auth_tag, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(user_id, name) DO UPDATE SET
        ciphertext = excluded.ciphertext,
        iv = excluded.iv,
        auth_tag = excluded.auth_tag,
        updated_at = excluded.updated_at
    `).run(userId, name, ciphertext, iv, auth_tag, Date.now())
  }

  get(userId: string, name: string): string | null {
    const row = this.db.prepare(`
      SELECT ciphertext, iv, auth_tag FROM user_secrets WHERE user_id = ? AND name = ?
    `).get(userId, name) as EncodedSecret | undefined
    return row ? this.decrypt(`${userId}:${name}`, row) : null
  }

  has(userId: string, name: string): boolean {
    return this.db.prepare(
      'SELECT 1 FROM user_secrets WHERE user_id = ? AND name = ?'
    ).get(userId, name) !== undefined
  }

  remove(userId: string, name: string): void {
    this.db.prepare('DELETE FROM user_secrets WHERE user_id = ? AND name = ?').run(userId, name)
  }

  setDeployment(name: string, value: string): void {
    if (!name.trim()) throw new Error('Secret name is required')
    const { ciphertext, iv, auth_tag } = this.encrypt(JSON.stringify(['deployment', name]), value)
    this.db.prepare(`
      INSERT INTO deployment_secrets (name, ciphertext, iv, auth_tag, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(name) DO UPDATE SET
        ciphertext = excluded.ciphertext,
        iv = excluded.iv,
        auth_tag = excluded.auth_tag,
        updated_at = excluded.updated_at
    `).run(name, ciphertext, iv, auth_tag, Date.now())
  }

  removeDeployment(name: string): void {
    this.db.prepare('DELETE FROM deployment_secrets WHERE name = ?').run(name)
  }

  hasDeployment(name: string): boolean {
    return this.db.prepare('SELECT 1 FROM deployment_secrets WHERE name = ?').get(name) !== undefined
  }

  getDeployment(name: string): string | null {
    const row = this.db.prepare(`
      SELECT ciphertext, iv, auth_tag FROM deployment_secrets WHERE name = ?
    `).get(name) as EncodedSecret | undefined
    return row ? this.decrypt(JSON.stringify(['deployment', name]), row) : null
  }
}
