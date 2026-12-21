export function drawSky(canvas, id = '') {
  const ctx = canvas.getContext('2d')
  canvas.width = 1880
  canvas.height = 540
  ctx.scale(2, 2)
  const hash = [...id].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261)
  let seed = id ? hash : 233
  const rand = () => (seed = (Math.imul(1664525, seed) + 1013904223) >>> 0) / 4294967296
  const variant = id ? hash % 4 : 0
  canvas.style.filter = id ? 'hue-rotate(' + (((hash >>> 6) % 190) - 88) + 'deg)' : ''
  function glow(x, y, r, ...colors) {
    const g = ctx.createRadialGradient(x, y, 0, x, y, r)
    colors.forEach((s, i) => g.addColorStop(i / (colors.length - 1), s))
    return g
  }
  function disk(x, y, r, fill) {
    ctx.fillStyle = fill
    ctx.beginPath()
    ctx.arc(x, y, r, 0, Math.PI * 2)
    ctx.fill()
  }
  ctx.fillStyle = glow(642, 237, 610, '#f8bcca', '#6d63da', '#203b88', '#0c183b', '#0b1531')
  ctx.fillRect(0, 0, 940, 270)
  for (let i = 0; i < 160; i++) {
    let x = rand() * 990,
      y = 230 - 0.22 * x + rand() * 126,
      r = 20 + rand() * 115
    disk(x, y, r, glow(x, y, r, i % 2 ? '#528cff16' : '#809fff12', '#5f5bd800'))
  }
  for (let i = 0; i < 1150; i++) {
    let x = rand() * 940,
      y = rand() * 255,
      r = rand() ** 5 + 0.16
    ctx.globalAlpha = (0.23 + rand() * 0.7) * Math.min(1, x / 380)
    disk(x, y, r, '#ecf8ff')
    if (r > 1.1) {
      ctx.fillStyle = '#effdff'
      ctx.fillRect(x - 3, y - 0.25, 6, 0.5)
      ctx.fillRect(x - 0.25, y - 3, 0.5, 6)
    }
  }
  ctx.globalAlpha = 1
  for (const [x, y, n] of [
    [365, 109, 80],
    [400, 95, 43],
    [845, 154, 72],
    [269, 191, 67],
  ]) {
    const g = ctx.createLinearGradient(x, y, x + n, y - n * 0.52)
    g.addColorStop(0, '#c4deffba')
    g.addColorStop(1, '#bbeeff00')
    ctx.strokeStyle = g
    ctx.beginPath()
    ctx.moveTo(x, y)
    ctx.lineTo(x + n, y - n * 0.52)
    ctx.stroke()
  }
  ctx.save()
  const cx = id ? 625 + rand() * 121 : 677
  ctx.translate(cx, id ? 96 + rand() * 34 : 119)
  ctx.rotate(id ? -0.52 + rand() * 0.92 : -0.35)
  const scale = [1, 0.77, 0.9, 0.66][variant]
  ctx.scale(scale, scale)
  const rings = (front) => {
    for (let i = 0; i < 245; i++) {
      const r = 120 + rand() ** 1.45 * 160
      if ((r > 161 && r < 166) || (r > 195 && r < 216)) continue
      ctx.strokeStyle = r < 163 ? '#f5dbff' : '#b7dfff'
      ctx.globalAlpha = (r < 180 ? 0.042 : 0.023) + rand() * 0.23
      ctx.lineWidth = rand() * 1.05 + 0.16
      ctx.beginPath()
      ctx.ellipse(0, 0, r, r * 0.218, 0, front ? 0 : Math.PI, front ? Math.PI : Math.PI * 2)
      ctx.stroke()
    }
    ctx.globalAlpha = 1
  }
  disk(0, 0, 155, glow(0, 0, 155, '#cafdff', '#70d4ff8f', '#458bff00'))
  if (variant % 2 === 0) rings(false)
  ctx.save()
  ctx.beginPath()
  ctx.arc(0, 0, 96, 0, Math.PI * 2)
  ctx.clip()
  ctx.fillStyle = glow(-65, -79, 184, '#e9fcff', '#75c8fb', '#4875da', '#292b85', '#12163c', '#121337')
  ctx.fillRect(-100, -100, 200, 200)
  for (let i = 0; i < 600; i++) {
    const y = rand() * 200 - 100
    ctx.strokeStyle = ['#eee4ff18', '#99c9ff14', '#111d5a0e', '#91c1ff10'][i % 4]
    ctx.lineWidth = 0.25 + rand() ** 6 * 6
    ctx.beginPath()
    ctx.moveTo(-100, y)
    ctx.bezierCurveTo(-65, y + 14 + Math.sin(y / 4) * 6, 45, y + 21 + Math.sin(y / 6) * 8, 100, y - 2)
    ctx.stroke()
  }
  ctx.fillStyle = glow(-57, -112, 198, '#9bffff00', '#4a74fd00', '#17135088', '#101240e6')
  ctx.fillRect(-100, -100, 200, 200)
  ctx.fillStyle = glow(7, 9, 111, '#eeeeff00', '#dfefff00', '#90aaff00', '#dcfaff')
  ctx.fillRect(-100, -100, 200, 200)
  ctx.restore()
  if (variant % 2 === 0) rings(true)
  else disk(20, -5, 94, glow(50, 14, 122, '#111533', '#151959', '#1e276dbb', '#3883bf00'))
  ctx.restore()
  for (let i = 0; i <= variant; i++) {
    const x = i % 2 ? cx + 136 + rand() * 68 : 405 + rand() * 115
    const y = 20 + rand() * 135
    const r = 5 + rand() * 19
    disk(x, y, r, glow(x - r * 0.55, y - r * 0.7, r * 1.55, '#c7ecff', '#738ae1', '#32327f', '#1a295c'))
  }
  for (let i = 0; i < 4; i++) {
    ctx.beginPath()
    ctx.moveTo(0, 270)
    let h = 0
    for (let x = 0; x <= 945; x += 3) {
      h = h * 0.9 + (rand() - 0.5) * 6
      let y =
        205 +
        i * 19 +
        Math.sin(x * 0.013 + i + variant) * (10 + variant * 4) +
        Math.sin(x * 0.032 + i * 1.3) * 8 +
        h -
        80 * Math.max(0, (x - 800) / 140)
      ctx.lineTo(x, y)
    }
    ctx.lineTo(945, 270)
    ctx.closePath()
    ctx.fillStyle = ['#45399f', '#302e7d', '#19265e', '#0e193c'][i]
    ctx.fill()
  }
  const fade = ctx.createLinearGradient(0, 0, 500, 0)
  fade.addColorStop(0, '#0e1935f5')
  fade.addColorStop(1, '#0e193500')
  ctx.fillStyle = fade
  ctx.fillRect(0, 0, 500, 270)
}
