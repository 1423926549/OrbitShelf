import { useState, useEffect } from 'react'
import type { StoreItem } from '../shared/store'
import { request } from './api'
import { Code2, ChevronRight, ArrowLeft } from 'lucide-react'

type Developer = {
  id: string
  login: string
  developer: boolean
  disabled: boolean
  owned: string[]
  assigned: string[]
}
export function Developers({ apps }: { apps: StoreItem[] }) {
  const [people, setPeople] = useState<Developer[]>()
  const [edit, setEdit] = useState<Developer>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    request('/admin/developers')
      .then((r) => r.json())
      .then(setPeople)
      .catch((e) => setError(e.message))
  }, [])
  async function save(person: Developer) {
    setBusy(true)
    setError('')
    try {
      await request('/admin/developers/' + person.id, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          developer: person.developer,
          assigned: person.developer ? person.assigned : [],
        }),
      })
      setPeople((rows) =>
        rows?.map((p) =>
          p.id === person.id ? { ...person, assigned: person.developer ? person.assigned : [] } : p,
        ),
      )
      setEdit(undefined)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="members developers">
      <h2 id="dialog-title">
        <Code2 /> 开发者管理
      </h2>
      {edit ? (
        <>
          <button
            className="quiet"
            disabled={busy}
            onClick={() => {
              setEdit(undefined)
              setError('')
            }}
          >
            <ArrowLeft size={16} /> 返回成员列表
          </button>
          <label className="dev-row">
            <strong>{edit.login}</strong>开发者权限
            <input
              type="checkbox"
              checked={edit.developer}
              disabled={busy || (edit.disabled && !edit.developer)}
              onChange={(e) => setEdit({ ...edit, developer: e.target.checked })}
            />
          </label>
          {edit.developer ? (
            <>
              <small>
                可直接上架新应用，升级自己发布的应用和下方勾选的应用。星轨自身仅限管理员更新。
              </small>
              <h3>可维护的应用</h3>
              <div className="dev-list">
                {apps
                  .filter((a) => a.id !== 'orbit-shelf')
                  .map((a) => {
                    const own = edit.owned.includes(a.id)
                    return (
                      <label key={a.id} className="dev-row">
                        <strong>{a.name}</strong>
                        {own ? '自己发布' : !a.published ? '已下架' : ''}
                        <input
                          type="checkbox"
                          disabled={own || busy}
                          checked={own || edit.assigned.includes(a.id)}
                          onChange={(e) =>
                            setEdit({
                              ...edit,
                              assigned: e.target.checked
                                ? [...edit.assigned, a.id]
                                : edit.assigned.filter((id) => id !== a.id),
                            })
                          }
                        />
                      </label>
                    )
                  })}
              </div>
            </>
          ) : (
            <small>关闭后无法发布或升级应用。已有应用会保留，协作分配将清空。</small>
          )}
          <button
            className="primary"
            disabled={busy || (edit.disabled && edit.developer)}
            onClick={() => save(edit)}
          >
            {busy ? '保存中…' : '保存权限'}
          </button>
        </>
      ) : (
        <>
          <small>从已注册成员中选择开发者，为他们分配可以维护的应用。</small>
          {!people && !error && '正在加载…'}
          {people?.length === 0 && '暂无成员，请先通过「成员与邀请」邀请朋友注册。'}
          <div className="dev-list">
            {people?.map((p) => (
              <button
                key={p.id}
                className="dev-row"
                disabled={p.disabled && !p.developer}
                onClick={() => setEdit(p)}
              >
                <strong>{p.login}</strong>
                {p.disabled
                  ? '账号停用'
                  : p.developer
                    ? '开发者 · ' + (p.owned.length + p.assigned.length) + ' 款'
                    : '普通成员'}
                <ChevronRight size={16} />
              </button>
            ))}
          </div>
        </>
      )}
      {error && <div role="alert">{error}</div>}
    </div>
  )
}
