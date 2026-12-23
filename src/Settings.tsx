import type { Options } from './notifications'
import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { FolderOpen, Folder, Settings, RotateCcw, RefreshCw, Download } from 'lucide-react'
const currentVersion = '0.1.5'

type Preferences = { directory: string; installDirectory: string | null; autoInstall: boolean }
type FolderIssue = { message: string; alternative: string | null }

export function DownloadSettings({
  onChange,
  alerts,
  focusBackground,
}: {
  onChange: (enabled: boolean) => void
  alerts: { options?: Options; setOptions: (o: Options) => void }
  focusBackground: boolean
}) {
  const [prefs, setPrefs] = useState<Preferences>()
  const { options } = alerts
  const [notifications, setNotifications] = useState(focusBackground)
  useEffect(() => setNotifications(focusBackground), [focusBackground])
  const background = notifications && !!options
  async function toggle(key: Exclude<keyof Options, 'scheduleError'>) {
    if (!options) return
    setBusy(true)
    setError('')
    try {
      alerts.setOptions(
        await invoke<Options>('background_settings', {
          options: { ...options, [key]: !options[key] },
        }),
      )
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  const [issue, setIssue] = useState<FolderIssue | null>(null)
  const [checked, setChecked] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [update, setUpdate] = useState<{ version: string; url: string } | null>(null)
  const [updateMessage, setUpdateMessage] = useState('')
  async function checkUpdate() {
    setUpdateMessage('正在检查更新…')
    try {
      const response = await fetch(
        'https://api.github.com/repos/1423926549/OrbitShelf/releases/latest',
        { headers: { Accept: 'application/vnd.github+json' } },
      )
      if (!response.ok) throw Error('GitHub 暂时无法访问')
      const release = await response.json()
      const version = String(release.tag_name || '').replace(/^v/, '')
      const asset = release.assets?.find((a: { name: string }) =>
        /^Orbit_.*_x64-setup\.exe$/i.test(a.name),
      )
      if (!/^[0-9]+\.[0-9]+\.[0-9]+$/.test(version) || !asset)
        throw Error('最新 Release 没有可用的 Windows 安装包')
      const current = currentVersion.split('.').map(Number),
        next = version.split('.').map(Number)
      const newer =
        next.some((n: number, i: number) => n > (current[i] ?? 0)) &&
        next.findIndex((n: number, i: number) => n !== (current[i] ?? 0)) >= 0
      if (!newer) {
        setUpdate(null)
        setUpdateMessage('当前已是最新版本 v' + currentVersion)
      } else {
        setUpdate({ version, url: asset.browser_download_url })
        setUpdateMessage('发现新版本 v' + version)
      }
    } catch (e) {
      setUpdate(null)
      setUpdateMessage((e as Error).message)
    }
  }
  async function run(command: string, args?: Record<string, boolean>) {
    setError('')
    setBusy(true)
    try {
      const result = await invoke<Preferences | null>(command, args)
      if (result) {
        setPrefs(result)
        onChange(result.autoInstall)
        if (command !== 'change_auto_install' && !args?.install) {
          setChecked(false)
          setIssue(null)
          setIssue(await invoke<FolderIssue | null>('check_download_dir'))
          setChecked(true)
        }
      }
    } catch (e) {
      setError(String(e))
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => {
    if (isTauri() && !background && !prefs) void run('download_settings')
  }, [background])
  return (
    <section className="preferences">
      <h2 id="dialog-title">
        <Settings size={22} />
        设置
      </h2>
      {options ? (
        <div className="settings-tabs">
          <button aria-pressed={!background} onClick={() => setNotifications(false)}>
            下载与安装
          </button>
          <button aria-pressed={background} onClick={() => setNotifications(true)}>
            后台与通知
          </button>
        </div>
      ) : (
        <h3>下载与安装</h3>
      )}
      {!background && (
        <>
          <div className="orbit-update">
            <div className="folder-title">
              <strong>Orbit 星轨自身</strong>
              <button className="link" onClick={checkUpdate} disabled={busy}>
                <RefreshCw size={14} /> 检查更新
              </button>
            </div>
            <small>当前版本 v{currentVersion}。下载新版后，从托盘退出星轨，再运行安装程序。</small>
            {updateMessage && <div role="status">{updateMessage}</div>}
            {update && (
              <button
                className="primary"
                onClick={() => window.open(update.url, '_blank', 'noopener,noreferrer')}
              >
                <Download size={15} />
                下载新版 v{update.version}
              </button>
            )}
          </div>
          {!isTauri() ? (
            <p>网页版由浏览器管理下载。请在星轨桌面版中设置下载目录和自动安装。</p>
          ) : prefs ? (
            <>
              {[false, true].map((install) => {
                const path = install ? prefs.installDirectory : prefs.directory
                const title = install ? '应用安装目录' : '安装包下载目录'
                const change = () => run('choose_directory', { install, reset: false })
                return (
                  <div className="setting-folder" key={title}>
                    <div className="folder-title">
                      <strong>{title}</strong>
                      {path && (
                        <button
                          className="link"
                          disabled={busy}
                          aria-label={install ? '恢复默认安装目录' : '恢复默认'}
                          onClick={() => run('choose_directory', { install, reset: true })}
                        >
                          <RotateCcw size={13} />
                          恢复默认
                        </button>
                      )}
                    </div>
                    <div className="folder-path">
                      {path ? (
                        <button
                          className="folder-open"
                          title={'打开' + title}
                          aria-label={'打开' + title}
                          disabled={busy}
                          onClick={() => run('open_directory', { install })}
                        >
                          <FolderOpen size={18} />
                        </button>
                      ) : (
                        <Folder size={18} />
                      )}
                      <span title={path || undefined}>{path || '由各应用自行决定'}</span>
                      <button
                        className="link"
                        disabled={busy}
                        aria-label={install ? '更改安装目录' : '更改目录'}
                        onClick={change}
                      >
                        更改目录
                      </button>
                    </div>
                    {!install &&
                      checked &&
                      (issue ? (
                        <div className="folder-issue">
                          <div role="alert">{issue.message}</div>
                          {issue.alternative && <small>备用目录　{issue.alternative}</small>}
                          <div className="inline">
                            <button
                              className="link"
                              disabled={busy}
                              onClick={() => run('download_settings')}
                            >
                              重试
                            </button>
                            <button className="link" disabled={busy} onClick={change}>
                              重新选择
                            </button>
                            {issue.alternative && (
                              <button
                                className="link"
                                disabled={busy}
                                onClick={() => run('use_local_downloads')}
                              >
                                使用备用目录
                              </button>
                            )}
                          </div>
                        </div>
                      ) : (
                        <small className="folder-available" role="status">
                          此目录可写入
                        </small>
                      ))}
                    {install && (
                      <small>
                        可选。支持自定义路径的 NSIS
                        安装包会按应用分文件夹安装，其他安装包沿用默认位置。
                      </small>
                    )}
                  </div>
                )
              })}
              <div className="install-option">
                <div className="folder-title">
                  <strong id="install-label">下载完成后自动安装</strong>
                  <button
                    role="switch"
                    aria-checked={prefs.autoInstall}
                    aria-labelledby="install-label"
                    disabled={busy}
                    onClick={() => run('change_auto_install', { enabled: !prefs.autoInstall })}
                  />
                </div>
                <p>
                  {prefs.autoInstall
                    ? '校验通过后自动安装。部分应用需要你确认权限或完成安装向导。'
                    : '校验通过后只保存安装包，你可以稍后自行安装。'}
                </p>
              </div>
              <small>更改仅对后续任务生效，不会移动已有文件。</small>
            </>
          ) : busy ? (
            <p>正在读取设置…</p>
          ) : (
            <button className="quiet" onClick={() => run('download_settings')}>
              重新读取
            </button>
          )}
        </>
      )}
      {background && options && (
        <>
          <div className="install-option background-options">
            {(
              [
                ['boot', '登录 Windows 时在后台启动'],
                ['background', '关闭主窗口后继续运行'],
                ['afterExit', '退出星轨后继续检查'],
                ['updates', '应用有更新时提醒'],
                ['listings', '新应用上架时提醒'],
              ] as const
            ).map(([key, title]) => (
              <div className="folder-title" key={key}>
                <strong>{title}</strong>
                <button
                  role="switch"
                  aria-label={title}
                  aria-checked={options[key]}
                  disabled={busy}
                  onClick={() => toggle(key)}
                />
              </div>
            ))}
            <small>
              {options.afterExit
                ? '退出后，Windows 会在你已登录时每 30 分钟检查一次。没有新提醒时自动结束。'
                : '后台每 30 分钟检查一次。从托盘退出星轨后停止检查。'}
            </small>
            {options.scheduleError && (
              <div className="folder-issue" role="alert">
                {options.afterExit ? '退出后检查尚未生效。' : '已停止检查，Windows 任务尚未清理。'}
                {options.scheduleError}
                <button
                  type="button"
                  className="link"
                  disabled={busy}
                  onClick={async () => {
                    setBusy(true)
                    setError('')
                    try {
                      alerts.setOptions(await invoke<Options>('background_settings'))
                    } catch (e) {
                      setError(String(e))
                    } finally {
                      setBusy(false)
                    }
                  }}
                >
                  重试
                </button>
              </div>
            )}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
