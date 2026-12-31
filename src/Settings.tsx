import type { Options } from './notifications'
import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { Bell, CheckCircle2, Download, FolderOpen, Folder, Settings, RotateCcw } from 'lucide-react'
import { OrbitUpdate, type useOrbitUpdate } from './OrbitUpdate'

type Preferences = { directory: string; installDirectory: string | null; autoInstall: boolean }
type FolderIssue = { message: string; alternative: string | null }

export function DownloadSettings({
  orbitUpdate,
  onChange,
  alerts,
  focusBackground,
}: {
  orbitUpdate: ReturnType<typeof useOrbitUpdate>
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
      <div className="settings-header">
        <h2 id="dialog-title">
          <Settings size={20} />
          设置
        </h2>
        {options && (
          <div className="settings-tabs">
            <button aria-pressed={!background} onClick={() => setNotifications(false)}>
              <Download size={15} />
              下载与安装
            </button>
            <button aria-pressed={background} onClick={() => setNotifications(true)}>
              <Bell size={15} />
              后台与通知
            </button>
          </div>
        )}
      </div>
      <div className="settings-body" key={background ? 'background' : 'download'}>
        {!background && (
          <>
            <OrbitUpdate task={orbitUpdate} />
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
                        {!install && checked && !issue && (
                          <small className="folder-available" role="status">
                            <CheckCircle2 size={13} />
                            此目录可写入
                          </small>
                        )}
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
                      {!install && checked && issue && (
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
                      )}
                      {install && (
                        <small>支持自选路径的应用将分文件夹安装，其他应用使用默认位置。</small>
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
                      ? '应用校验通过后自动安装，星轨自身更新需手动运行安装包。'
                      : '校验通过后只保存安装包，你可以稍后自行安装。'}
                  </p>
                </div>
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
                  ['boot', '登录 Windows 时在后台启动', '登录后自动检查，无需打开商店窗口。'],
                  ['background', '关闭主窗口后继续运行', '星轨保留在系统托盘，随时可以再次打开。'],
                  [
                    'afterExit',
                    '退出星轨后继续检查',
                    '通过 Windows 计划任务，每 30 分钟静默检查一次。',
                  ],
                  ['updates', '应用有更新时提醒', '已安装的应用有新版本时显示桌面通知。'],
                  ['listings', '新应用上架时提醒', '商店有新应用时显示桌面通知。'],
                ] as const
              ).map(([key, title, description]) => (
                <div className="folder-title" key={key}>
                  <div>
                    <strong>{title}</strong>
                    <small>{description}</small>
                  </div>
                  <button
                    role="switch"
                    aria-label={title}
                    aria-checked={options[key]}
                    disabled={busy}
                    onClick={() => toggle(key)}
                  />
                </div>
              ))}
              {options.scheduleError && (
                <div className="folder-issue" role="alert">
                  {options.afterExit
                    ? '退出后检查尚未生效。'
                    : '已停止检查，Windows 任务尚未清理。'}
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
      </div>
    </section>
  )
}
