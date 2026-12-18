import { useEffect, useState } from 'react'
import { getCurrentWindow } from '@tauri-apps/api/window'
import { Copy, Minus, Square, X } from 'lucide-react'

export function WindowControls({ onError }: { onError: (message: string) => void }) {
  const [maximized, setMaximized] = useState(false)
  const app = getCurrentWindow()
  const sizeLabel = maximized ? '还原窗口' : '最大化'

  useEffect(() => {
    // Also track Windows snapping, keyboard shortcuts and title-bar double-clicks.
    const refresh = () => {
      getCurrentWindow().isMaximized().then(setMaximized).catch(console.error)
    }
    refresh()
    window.addEventListener('resize', refresh)
    return () => window.removeEventListener('resize', refresh)
  }, [])

  function report(error: unknown) {
    console.error(error)
    onError('窗口操作失败，请重试')
  }

  return (
    <div className="window-controls" role="group" aria-label="窗口控制">
      <button aria-label="最小化" title="最小化" onClick={() => app.minimize().catch(report)}>
        <Minus size={17} />
      </button>
      <button
        aria-label={sizeLabel}
        title={sizeLabel}
        onClick={() => app.toggleMaximize().catch(report)}
      >
        {maximized ? <Copy size={15} /> : <Square size={14} />}
      </button>
      <button
        className="window-close"
        aria-label="关闭窗口"
        title="关闭窗口"
        onClick={() => app.close().catch(report)}
      >
        <X size={18} />
      </button>
    </div>
  )
}
