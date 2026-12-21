import { useState, useEffect, useRef } from 'react'
import {
  PackagePlus,
  PackageOpen,
  ImagePlus,
  FileUp,
  Check,
  ChevronDown,
  Users,
  Lock,
  Globe2,
  UserCheck,
} from 'lucide-react'
import {
  visibilityLabels,
  categories,
  maxPackage,
  type Visibility,
  type StoreItem,
  type Member,
} from '../shared/store'
import * as api from './api'
import { Sky } from './Featured'

const accessIcons = { public: Globe2, members: UserCheck, selected: Users, owner: Lock }

export function Editor({
  item,
  done,
  cancel,
}: {
  item?: StoreItem
  done: () => void
  cancel: () => void
}) {
  const [access, setAccess] = useState<Visibility>(item?.visibility ?? 'owner')
  const [allowed, setAllowed] = useState<string[]>(item?.allowed ?? [])
  const [people, setPeople] = useState<Member[]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [upload, setUpload] = useState<api.UploadProgress>()
  const [paused, setPaused] = useState(false)
  const transfer = useRef<AbortController | undefined>(undefined)
  useEffect(() => () => transfer.current?.abort(), [])
  const [pkg, setPkg] = useState<File>()
  const [icon, setIcon] = useState<File>()
  const [banner, setBanner] = useState<File>()
  const [removeBanner, setRemoveBanner] = useState(false)
  const bannerInput = useRef<HTMLInputElement>(null)
  const [preview, setPreview] = useState('')
  const release = !item || !!pkg
  useEffect(() => {
    if (access === 'selected')
      api
        .users()
        .then((list) => setPeople(list.filter((p) => !p.owner && !p.disabled)))
        .catch((e) => setError(e.message))
  }, [access])
  useEffect(() => {
    let active = true,
      url = ''
    function show(file: Blob) {
      if (!active) return
      url = URL.createObjectURL(file)
      setPreview(url)
    }
    setPreview('')
    if (icon) show(icon)
    else if (item?.icon)
      api
        .request('/apps/' + item.id + '/icon')
        .then((r) => r.blob())
        .then(show)
        .catch(() => {})
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [icon, item])
  return (
    <form
      className="editor app-form"
      onSubmit={async (e) => {
        e.preventDefault()
        if (saving) return
        if (access === 'selected' && !allowed.length) {
          setError('请至少选择一位成员')
          return
        }
        const form = new FormData(e.currentTarget)
        if (banner) form.set('banner', banner)
        if (removeBanner) form.set('removeBanner', '1')
        if (item) form.set('id', item.id)
        form.set('visibility', access)
        if (access === 'selected') form.set('allowed', allowed.join(','))
        setError('')
        setSaving(true)
        setPaused(false)
        const controller = new AbortController()
        transfer.current = controller
        try {
          await api.publish(form, setUpload, controller.signal)
          if (!controller.signal.aborted) done()
        } catch (e) {
          if (controller.signal.aborted) setPaused(true)
          else setError((e as Error).message)
        } finally {
          setSaving(false)
          transfer.current = undefined
        }
      }}
    >
      <div className="edit-title">
        <span>{item ? <PackageOpen size={21} /> : <PackagePlus size={21} />}</span>
        <h2 id="dialog-title">{item ? '编辑应用' : '添加应用'}</h2>
      </div>
      <div className="edit-scroll" inert={saving}>
        <div className="app-basics">
          <label className="icon-pick" title="选择不超过 512 KB 的 PNG 图标">
            <input
              type="file"
              name="icon"
              accept="image/png"
              aria-label="选择应用图标"
              onChange={(e) => {
                const file = e.target.files?.[0]
                if (file && (file.size > 524288 || file.type !== 'image/png')) {
                  e.target.value = ''
                  setIcon(undefined)
                  setError('图标需要是 512 KB 以内的 PNG')
                  return
                }
                setError('')
                setIcon(file)
              }}
            />
            {preview ? (
              <img src={preview} alt="应用图标预览" />
            ) : (
              <>
                <ImagePlus size={25} />
                上传图标
              </>
            )}
            <span>{preview ? '更换图标' : 'PNG · 512 KB'}</span>
          </label>
          <label>
            应用名称
            <input
              autoFocus
              name="name"
              required
              maxLength={48}
              defaultValue={item?.name}
              placeholder="输入应用名称"
            />
          </label>
          <label>
            分类
            <div className="select-wrap">
              <select name="category" defaultValue={item?.category}>
                {categories.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
              <ChevronDown size={15} />
            </div>
          </label>
          <label className="brief">
            一句话简介
            <input
              name="summary"
              required
              maxLength={80}
              defaultValue={item?.summary}
              placeholder="简要说明应用的主要用途"
            />
          </label>
        </div>
        <label>
          应用介绍
          <textarea
            rows={2}
            name="description"
            maxLength={2500}
            defaultValue={item?.description}
            placeholder="选填，可介绍主要功能和使用场景"
          />
        </label>
        <div className="banner-picker">
          <div className="banner-preview">
            <Sky app={item} file={banner} reset={removeBanner} />
          </div>
          <div>
            <strong>精选横幅</strong>
            <small>PNG、JPG 或 WebP，最大 4 MB。建议 1600 × 450，主体靠右。</small>
            <input
              hidden
              type="file"
              aria-label="选择精选横幅"
              ref={bannerInput}
              accept="image/png,image/jpeg,image/webp"
              onChange={async (e) => {
                const file = e.target.files?.[0]
                if (!file) return
                if (
                  !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) ||
                  file.size > 4194304
                ) {
                  e.target.value = ''
                  setError('请使用 4 MB 以内的 PNG、JPG 或 WebP 横幅')
                  return
                }
                try {
                  const image = await createImageBitmap(file)
                  image.close()
                  if (bannerInput.current?.files?.[0] !== file) return
                  setError('')
                  setBanner(file)
                  setRemoveBanner(false)
                } catch {
                  setError('横幅图片无法读取')
                }
              }}
            />
            <div className="inline">
              <button className="link blue" type="button" onClick={() => bannerInput.current?.click()}>
                {banner || (item?.banner && !removeBanner) ? '更换横幅' : '上传横幅'}
              </button>
              {(banner || (item?.banner && !removeBanner)) && (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    if (bannerInput.current) bannerInput.current.value = ''
                    setBanner(undefined)
                    setRemoveBanner(true)
                  }}
                >
                  恢复星空
                </button>
              )}
            </div>
          </div>
        </div>
        <fieldset>
          <legend>访问权限</legend>
          <div className="access-options">
            {(Object.keys(visibilityLabels) as Visibility[]).map((v) => {
              const Icon = accessIcons[v]
              return (
                <button
                  type="button"
                  key={v}
                  onClick={() => {
                    setAccess(v)
                    setError('')
                  }}
                  aria-pressed={access === v}
                >
                  <Icon size={15} />
                  {visibilityLabels[v]}
                </button>
              )
            })}
          </div>
          {access === 'selected' && (
            <div className="member-picks">
              {people.length ? (
                people.map((p) => {
                  const checked = allowed.includes(p.id)
                  return (
                    <button
                      type="button"
                      key={p.id}
                      aria-pressed={checked}
                      onClick={() =>
                        setAllowed(checked ? allowed.filter((v) => v !== p.id) : [...allowed, p.id])
                      }
                    >
                      {checked && <Check size={14} />}
                      {p.login}
                    </button>
                  )
                })
              ) : (
                <small>暂无可选成员，请先在「成员与邀请」中邀请朋友。</small>
              )}
            </div>
          )}
        </fieldset>
        <div className="release-fields">
          <label>
            Windows 安装包
            <span className="package-pick">
              <input
                type="file"
                name="package"
                accept=".exe,.msi"
                required={!item}
                aria-label="选择安装包"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  setUpload(undefined)
                  setPaused(false)
                  if (
                    file &&
                    (!file.size || file.size > maxPackage || !/[.](exe|msi)$/i.test(file.name))
                  ) {
                    e.target.value = ''
                    setPkg(undefined)
                    setError('请选用不超过 2 GB 的非空 EXE 或 MSI 安装包')
                    return
                  }
                  setError('')
                  setPkg(file)
                }}
              />
              <FileUp size={18} />
              <span title={pkg?.name}>
                {pkg?.name ?? (item ? '保留当前版本 · v' + item.version : 'EXE 或 MSI · 最大 2 GB')}
              </span>
              <b>{pkg || item ? '更换' : '选择文件'}</b>
            </span>
          </label>
          <label>
            版本号
            <input
              name="version"
              key={release ? 'new' : 'old'}
              disabled={!release}
              defaultValue={item ? (release ? '' : item.version) : '0.1.0'}
              placeholder="如 1.0.0"
              required={release}
            />
          </label>
        </div>
        {release && (
          <label>
            更新日志
            <textarea
              rows={2}
              name="changes"
              maxLength={2000}
              placeholder="选填，记录本次版本更新内容"
            />
          </label>
        )}
      </div>
      <div className="edit-actions">
        {error ? (
          <span role="alert">{error}</span>
        ) : upload && (saving || paused) ? (
          <span className="upload-status" role="status">
            {paused ? '已暂停，点击继续上传' : upload.label + ' · ' + upload.percent + '%'}
            <progress max={100} value={upload.percent} />
          </span>
        ) : (
          <small>{access === 'owner' ? '仅你可查看和下载' : visibilityLabels[access]}</small>
        )}
        <button
          className="quiet"
          type="button"
          disabled={saving && !upload?.canPause}
          onClick={() => (saving ? transfer.current?.abort() : cancel())}
        >
          {saving && upload?.canPause ? '暂停' : '取消'}
        </button>
        <button className="primary" disabled={saving}>
          {saving
            ? upload?.canPause
              ? '上传中…'
              : '保存中…'
            : paused
              ? '继续上传'
              : item
                ? '保存更改'
                : '保存并上架'}
        </button>
      </div>
    </form>
  )
}
