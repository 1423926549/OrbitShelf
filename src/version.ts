import { version } from '../package.json'

export const currentVersion = version
export const versionLabel = import.meta.env.VITE_ORBIT_BUILD_LABEL || currentVersion

export function newer(current: string | undefined, next: string) {
  if (!current || !/^v?\d+(?:\.\d+)*$/i.test(current)) return false
  const parts = current.replace(/^v/i, '').split('.').map(Number)
  const latest = next.split('.').map(Number)
  for (let i = 0; i < Math.max(parts.length, latest.length); i++) {
    const delta = (latest[i] ?? 0) - (parts[i] ?? 0)
    if (delta) return delta > 0
  }
  return false
}
