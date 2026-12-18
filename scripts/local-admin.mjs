import { createHmac, pbkdf2Sync, randomBytes } from 'node:crypto'

// Used only by local provisioning and isolated tests. Never bundle into the Worker.
export async function localAdmin(db, key, adopt = false) {
  const existing = await db.prepare('SELECT user_id,username FROM accounts WHERE owner=1').first()
  if (existing?.username === 'admin') return '保留现有 admin 密码'
  if (existing && !adopt) throw Error('存在旧所有者，未修改账号')
  if (await db.prepare("SELECT 1 FROM accounts WHERE username='admin'").first())
    throw Error('用户名 admin 已被占用，未修改账号')
  if (!/^[0-9a-f]{64}$/.test(key)) throw Error('本机密钥无效')
  const mac = (s) => createHmac('sha256', Buffer.from(key, 'hex')).update(s).digest('hex')
  const salt = mac('salt:v1:admin')
  const proof = pbkdf2Sync('123456', salt, 600000, 32, 'sha256').toString('hex')
  const verifier = mac('verify:v1:admin:' + proof)
  if (existing) {
    await db.batch([
      db.prepare("UPDATE users SET login='admin' WHERE id=?").bind(existing.user_id),
      db
        .prepare("UPDATE accounts SET username='admin',verifier=? WHERE user_id=? AND owner=1")
        .bind(verifier, existing.user_id),
      db.prepare('DELETE FROM sessions WHERE user_id=?').bind(existing.user_id),
    ])
    return '已将原所有者改为 admin，保留 ID，已注销旧会话'
  }
  const id = String(randomBytes(8).readBigUInt64BE() || 1n)
  await db.batch([
    db.prepare("INSERT INTO users(id,login,last_login) VALUES(?,'admin',0)").bind(id),
    db
      .prepare(
        "INSERT INTO accounts(user_id,username,verifier,invite_hash,owner) VALUES(?,'admin',?,?,1)",
      )
      .bind(id, verifier, randomBytes(32).toString('hex')),
  ])
  return '已初始化本地 admin，请及时修改密码'
}
