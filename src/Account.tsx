import { useEffect, useState, useRef } from 'react'
import { UserRound, Ticket, Copy } from 'lucide-react'
import * as api from './api'
import type { Member, Invite } from '../shared/store'

export function Login({ finish }: { finish: (token: string) => void }) {
  const [register, setRegister] = useState(false)
  const [activate, setActivate] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => active.current?.abort(), [])
  return (
    <form
      className="editor auth-form"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        const data = new FormData(e.currentTarget)
        const value = (k: string) => String(data.get(k) ?? '')
        if ((register || activate) && value(activate ? 'next' : 'password') !== value('confirm')) {
          setError('两次输入的密码不一致')
          return
        }
        const controller = new AbortController()
        active.current = controller
        setBusy(true)
        setError('')
        try {
          const result = await api.authenticate(
            value('login'),
            value('password'),
            register ? value('invite') : undefined,
            AbortSignal.any([controller.signal, AbortSignal.timeout(25000)]),
            activate ? { code: value('activation').trim(), password: value('next') } : undefined,
          )
          if (controller.signal.aborted) return
          if ('activationRequired' in result) setActivate(true)
          else finish(result.token)
        } catch (err) {
          if (!controller.signal.aborted) setError((err as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      <UserRound size={28} />
      <h2 id="dialog-title">{activate ? '激活管理员' : register ? '加入星轨' : '登录星轨'}</h2>
      <div hidden={activate} style={{ display: activate ? 'none' : 'contents' }}>
        <label>
          用户名
          <input
            autoFocus
            name="login"
            required
            maxLength={24}
            autoComplete="username"
            placeholder="2–24 位中文、字母、数字或下划线"
          />
        </label>
        <label>
          密码
          <input
            name="password"
            type="password"
            required
            minLength={register ? 10 : 1}
            maxLength={128}
            autoComplete={register ? 'new-password' : 'current-password'}
            placeholder={register ? '至少 10 位，建议使用独立长密码' : '输入密码'}
          />
        </label>
      </div>
      {activate && (
        <>
          <small>首次登录需要本机保存的管理员激活码。以后使用新密码登录。</small>
          <label>
            激活码
            <input
              name="activation"
              autoFocus
              type="password"
              autoComplete="off"
              required
              maxLength={128}
            />
          </label>
          <label>
            新密码
            <input
              name="next"
              type="password"
              autoComplete="new-password"
              placeholder="至少 10 位"
              required
              minLength={10}
              maxLength={128}
            />
          </label>
          <label>
            确认新密码
            <input name="confirm" type="password" autoComplete="new-password" required maxLength={128} />
          </label>
        </>
      )}
      {register && (
        <>
          <label>
            确认密码
            <input name="confirm" type="password" autoComplete="new-password" required maxLength={128} />
          </label>
          <label>
            邀请码
            <input
              name="invite"
              required
              autoComplete="off"
              maxLength={6}
              minLength={6}
              placeholder="输入 6 位字母和数字"
              autoCapitalize="characters"
              spellCheck={false}
            />
          </label>
        </>
      )}
      {error && <small role="alert">{error}</small>}
      <button type="submit" className="primary" disabled={busy}>
        {busy ? '请稍候…' : activate ? '激活并登录' : register ? '注册并登录' : '登录'}
      </button>
      <button
        className="link blue"
        type="button"
        disabled={busy}
        onClick={() => {
          setError('')
          if (activate) setActivate(false)
          else setRegister(!register)
        }}
      >
        {activate ? '返回登录' : register ? '已有账号，去登录' : '使用邀请码注册'}
      </button>
    </form>
  )
}
export function ChangePassword({ login, done }: { login: string; done: () => void }) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="editor auth-form"
      onSubmit={async (e) => {
        e.preventDefault()
        if (busy) return
        const data = new FormData(e.currentTarget)
        const current = String(data.get('current')),
          next = String(data.get('next'))
        if (next !== data.get('repeat')) {
          setError('两次输入的新密码不一致')
          return
        }
        if (next === current) {
          setError('新密码不能与当前密码相同')
          return
        }
        setBusy(true)
        setError('')
        try {
          await api.changePassword(login, current, next)
          done()
        } catch (e) {
          setError((e as Error).message)
        } finally {
          setBusy(false)
        }
      }}
    >
      <h2 id="dialog-title">修改密码</h2>
      <label>
        当前密码
        <input
          autoFocus
          type="password"
          name="current"
          autoComplete="current-password"
          required
          maxLength={128}
        />
      </label>
      <label>
        新密码
        <input
          type="password"
          name="next"
          autoComplete="new-password"
          placeholder="至少 10 位"
          required
          minLength={10}
          maxLength={128}
        />
      </label>
      <label>
        确认新密码
        <input
          type="password"
          name="repeat"
          autoComplete="new-password"
          required
          minLength={10}
          maxLength={128}
        />
      </label>
      <small>修改后，其他设备需要重新登录。</small>
      {error && <small role="alert">{error}</small>}
      <button type="submit" className="primary" disabled={busy}>
        {busy ? '正在保存…' : '保存密码'}
      </button>
    </form>
  )
}
export function Members() {
  const [users, setUsers] = useState<Member[]>([])
  const [codes, setCodes] = useState<Invite[]>([])
  const [fresh, setFresh] = useState<{ id: string; code: string }>()
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function update(task?: () => Promise<unknown>) {
    setBusy(true)
    setError('')
    try {
      if (task) await task()
      const [people, list] = await Promise.all([api.users(), api.invites()])
      setUsers(people)
      setCodes(list)
      setFresh((prev) => (list.some((c) => c.id === prev?.id) ? prev : undefined))
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    void update()
  }, [])
  return (
    <div className="members">
      <h2 id="dialog-title">成员与邀请</h2>
      <small>六位邀请码，7 天内可用一次。完整邀请码仅在生成时显示，请及时复制。</small>
      <button
        className="primary"
        disabled={busy}
        onClick={() =>
          update(async () => {
            const r = await api.issue()
            setFresh(r)
            setCopied(false)
          })
        }
      >
        <Ticket size={17} />
        生成邀请码
      </button>
      {fresh && (
        <div className="new-code">
          <code>{fresh.code}</code>
          <button
            className="link blue"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(fresh.code)
                setCopied(true)
              } catch {
                setError('请选中邀请码手动复制')
              }
            }}
          >
            <Copy size={14} />
            {copied ? '已复制' : '复制'}
          </button>
        </div>
      )}
      {error && <small role="alert">{error}</small>}
      <h3>待使用 · {codes.length}</h3>
      {codes.map((c) => (
        <div className="member" key={c.id}>
          <div>
            •••• {c.hint}
            <small>{new Date(c.expires * 1000).toLocaleString('zh-CN')} 到期</small>
          </div>
          <button
            className="quiet"
            disabled={busy}
            onClick={() =>
              update(async () => {
                await api.revoke(c.id)
                if (fresh?.id === c.id) setFresh(undefined)
              })
            }
          >
            撤销
          </button>
        </div>
      ))}
      <h3>成员 · {users.length}</h3>
      {users.map((p) => (
        <div key={p.id} className="member">
          <div>
            <strong>{p.login}</strong>
            <small>
              {p.disabled ? '已禁用 · ' : ''}ID {p.id}
            </small>
          </div>
          {p.owner ? (
            <span className="badge">所有者</span>
          ) : (
            <button
              className="quiet"
              disabled={busy}
              onClick={() => update(() => api.setDisabled(p.id, !p.disabled))}
            >
              {p.disabled ? '启用' : '禁用'}
            </button>
          )}
        </div>
      ))}
      <button className="link blue" disabled={busy} onClick={() => update()}>
        刷新列表
      </button>
    </div>
  )
}
