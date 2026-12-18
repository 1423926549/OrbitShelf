import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
const read = (name) => readFileSync('dist/' + name, 'utf8')
const page = read('index.html')
  .replace(/<link rel="icon"[^>]+>/, '')
  .replace(/<link [^>]*href="\/([^"]+\.css)"[^>]*>/, (_, file) => '<style>' + read(file) + '</style>')
  .replace(
    /<script [^>]*src="\/([^"]+\.js)"[^>]*><\/script>/,
    (_, file) =>
      '<script type="module">' + read(file).replaceAll('</script', '<\\/script') + '</script>',
  )
mkdirSync('dist-preview', { recursive: true })
writeFileSync('dist-preview/Orbit.html', page)
