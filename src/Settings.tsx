import { useEffect, useState } from 'react'
import { invoke, isTauri } from '@tauri-apps/api/core'
import { FolderOpen, Folder, Settings, RotateCcw } from 'lucide-react'

type Preferences = { directory: string; installDirectory: string | null; autoInstall: boolean }
type FolderIssue = { message: string; alternative: string | null }

export function DownloadSettings({ onChange }: { onChange: (enabled: boolean) => void }) {
  const [prefs, setPrefs] = useState<Preferences>()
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
    if (isTauri()) void run('download_settings')
  }, [])
  return (
    <section className="preferences">
      <h2 id="dialog-title">
        <Settings size={22} />
        设置
      </h2>
      <h3>下载与安装</h3>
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
                    可选。支持自定义路径的 NSIS 安装包会按应用分文件夹安装，其他安装包沿用默认位置。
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
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
