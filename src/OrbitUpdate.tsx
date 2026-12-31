import { useState } from 'react'
import { Channel, invoke, isTauri } from '@tauri-apps/api/core'
import { Copy, Download, FolderOpen, LoaderCircle, RefreshCw } from 'lucide-react'
import { currentVersion, newer, versionLabel } from './version'

const releases = 'https://github.com/1423926549/OrbitShelf/releases'
type Update = { version: string; url: string }
type Progress = { phase: 'downloading' | 'retrying' | 'verifying'; percent: number }
type State = {
  status: string
  update?: Update
  path?: string
  error?: string
  checking?: boolean
  progress?: Progress
}

// Live at Store level so closing the settings dialog never loses a running transfer.
export function useOrbitUpdate() {
  const [state, set] = useState<State>({ status: 'Windows 64 位' })
  async function check() {
    set({ checking: true, status: '正在检查更新…' })
    try {
      const response = await fetch(
        'https://api.github.com/repos/1423926549/OrbitShelf/releases/latest',
        {
          headers: { Accept: 'application/vnd.github+json' },
          signal: AbortSignal.timeout(20000),
          cache: 'no-store',
        },
      )
      if (!response.ok) throw Error('GitHub 暂时无法访问（HTTP ' + response.status + '）')
      const release = await response.json()
      const match = /^v(\d+\.\d+\.\d+)$/.exec(release.tag_name)
      if (!match || release.draft || release.prerelease) throw Error('无法确认最新正式版本')
      const version = match[1]
      if (!newer(currentVersion, version)) {
        set({ status: '已是最新版本' })
        return
      }
      const name = 'Orbit_' + version + '_x64-setup.exe'
      const url = releases + '/download/v' + version + '/' + name
      const asset = release.assets?.find((item: { name: string }) => item.name === name)
      if (asset?.state !== 'uploaded' || asset.browser_download_url !== url)
        throw Error('暂未找到对应的 Windows 安装包')
      set({ update: { version, url }, status: '发现新版本 v' + version })
    } catch (e) {
      set({
        status: '检查失败',
        error:
          e instanceof TypeError || e instanceof DOMException
            ? '无法连接 GitHub，请检查网络后重试。'
            : (e as Error).message,
      })
    }
  }

  async function download(update: Update) {
    set({ update, progress: { phase: 'downloading', percent: 0 }, status: '正在连接 GitHub…' })
    const progress = new Channel<Progress>()
    progress.onmessage = (p) => {
      const status =
        p.phase === 'verifying'
          ? '正在校验安装包…'
          : (p.phase === 'retrying' ? '正在重连 ' : '正在下载 ') + p.percent + '%'
      set((prev) => (prev.progress ? { update, progress: p, status } : prev))
    }
    try {
      const path = await invoke<string>('download_orbit_update', {
        version: update.version,
        progress,
      })
      set({ update, path, status: 'v' + update.version + ' 已下载并通过校验' })
    } catch (e) {
      set({ update, error: String(e), status: '下载失败，请重试' })
    }
  }

  async function showFolder() {
    try {
      await invoke('open_orbit_update_folder')
      set((prev) => ({ ...prev, error: undefined }))
    } catch (e) {
      set((prev) => ({ ...prev, error: String(e) }))
    }
  }
  return { state, check, download, showFolder }
}

export function OrbitUpdate({ task }: { task: ReturnType<typeof useOrbitUpdate> }) {
  const {
    state: { update, checking, progress, error, path, status },
    check,
    download,
    showFolder,
  } = task
  const [copyResult, setCopyResult] = useState('')
  const url = update?.url || releases + '/latest'
  const action = (
    <>
      <Download size={15} />
      下载新版 v{update?.version}
    </>
  )
  return (
    <div className="orbit-update">
      <div className="update-row">
        <img src="/orbit.svg" width="42" height="42" alt="" />
        <div className="update-info">
          <strong>Orbit 星轨</strong>
          <span>v{versionLabel}</span>
          <small role="status">{status}</small>
        </div>
        {progress ? (
          <LoaderCircle className="orbit-spinner" size={18} />
        ) : (
          <>
            <button
              className={'update-action' + (update ? ' icon-only' : '')}
              aria-label="检查更新"
              title="检查更新"
              onClick={() => {
                setCopyResult('')
                void check()
              }}
              disabled={checking}
            >
              <RefreshCw size={15} className={checking ? 'orbit-spinner' : ''} />
              {!update && (checking ? '检查中' : '检查更新')}
            </button>
            {path ? (
              <button className="update-action" onClick={showFolder}>
                <FolderOpen size={16} />
                打开所在文件夹
              </button>
            ) : (
              update &&
              (isTauri() ? (
                <button
                  className="update-action highlighted"
                  onClick={() => {
                    setCopyResult('')
                    void download(update)
                  }}
                >
                  {action}
                </button>
              ) : (
                <a className="update-action highlighted" href={url} rel="noreferrer">
                  {action}
                </a>
              ))
            )}
          </>
        )}
      </div>
      {progress && <progress aria-label="星轨下载进度" max={100} value={progress.percent} />}
      {path && (
        <div className="update-saved">
          <span>{path}</span>
          <small>从托盘退出星轨后，运行上面的安装包完成更新。</small>
        </div>
      )}
      {error && (
        <div className="update-error">
          <span role="alert">{error}</span>
          {!path && (
            <button
              className="link"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(url)
                  setCopyResult('已复制')
                } catch {
                  setCopyResult(url)
                }
              }}
            >
              <Copy size={13} />
              {copyResult === '已复制' ? copyResult : '复制下载链接'}
            </button>
          )}
          {copyResult === url && <span>{url}</span>}
        </div>
      )}
    </div>
  )
}
