import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const client = readFileSync(new URL('../client.js', import.meta.url), 'utf8')

test('crystal tube avoids GPU-composited blur and blend layers', () => {
  assert.doesNotMatch(client, /mix-blend-mode\s*:/)
  assert.doesNotMatch(client, /backdrop-filter\s*:/)
  assert.doesNotMatch(client, /filter\s*:\s*(?:blur|brightness|drop-shadow)\s*\(/)
  assert.doesNotMatch(client, /repeating-radial-gradient\s*\(/)
  assert.doesNotMatch(client, /#29105b/i)
})

test('menu removes retired spark styles and keeps a separate ordinary infinity button', () => {
  assert.doesNotMatch(client, /dsh-continuous-chip__spark/)
  assert.match(client, /dsh-continuous-chip__infinity-button/)
  assert.match(client, /width:calc\(100% - 50px\)/)
})

test('dark mode explicitly styles both ordinary and drag-preview tracks', () => {
  assert.match(client, /background:linear-gradient\(180deg,#282b36 0%,#30333f 48%,#282b36 100%\)/)
  const dark = client
  assert.match(
    dark,
    /\.dsh-continuous-chip\.dsh-continuous-chip--menu\[data-continuous-mode="off"\]\s+\.dsh-continuous-chip__rail\s+\.dsh-continuous-chip__track/,
  )
  assert.match(
    dark,
    /\.dsh-continuous-chip\.dsh-continuous-chip--menu\[data-continuous-preview="ordinary"\]\s+\.dsh-continuous-chip__rail\s+\.dsh-continuous-chip__track/,
  )
})

test('pulling an active thumb left switches the menu to an ordinary preview', () => {
  assert.match(client, /data-continuous-preview/)
  assert.match(client, /previewPersistent\s*=\s*enabled\s*&&\s*\(dragging\s*\?\s*dragProgress\s*>=\s*0\.985\s*:\s*true\)/)
  assert.match(client, /\[data-continuous-preview="ordinary"\]\[data-continuous-dragging="true"\][^{]*__fill\{opacity:1\}/)
  assert.match(client, /\[data-continuous-preview="ordinary"\]\[data-continuous-dragging="true"\][^{]*__cosmos/)
})

test('glass tube uses the promo film vector scene on a high-DPI canvas', () => {
  assert.match(client, /function paintCrystalGlass\(g, width, height, time\)/)
  assert.match(client, /const CRYSTAL_DUST = Array\.from\(\{ length: 58 \}/)
  assert.match(client, /const CRYSTAL_BOKEH = Array\.from\(\{ length: 9 \}/)
  assert.match(client, /getContext\('2d'\)/)
  assert.match(client, /Math\.min\(3,\s*Math\.max\(2,\s*window\.devicePixelRatio \|\| 1\)\)/)
  assert.match(client, /requestAnimationFrame\(/)
  assert.match(client, /cancelAnimationFrame\(/)
  assert.match(client, /ResizeObserver/)
  assert.match(client, /prefers-reduced-motion: reduce/)
  for (const color of ['#4A278B', '#653DB2', '#8056CB', '#7449BD', '#6036A9', '#5B32A4']) {
    assert.match(client, new RegExp(color, 'i'))
  }
  assert.match(client, /cloud\.dir \* cloud\.speed \* time/)
  assert.match(client, /star\.dir \* star\.speed \* time/)
  assert.match(client, /star\.glint/)
})

test('canvas layer shows only for the glass state and yields to ordinary drag preview', () => {
  assert.match(client, /className: 'dsh-continuous-chip__crystal-canvas'/)
  assert.match(client, /const visible = mode === 'on' && !\(preview === 'ordinary' && dragging\)/)
  assert.match(client, /h\(CrystalCanvas, \{ key: 'crystal-canvas' \}\)/)
  assert.match(client, /\[data-continuous-mode="on"\] [^{]*__crystal-canvas\{opacity:1\}/)
  assert.match(client, /\[data-continuous-preview="ordinary"\]\[data-continuous-dragging="true"\] [^{]*__crystal-canvas\{\s*opacity:0/)
})

test('model strength keeps the provider off effort as the lowest selectable level', () => {
  assert.doesNotMatch(client, /OFF_HIDDEN_PROVIDERS/)
  assert.doesNotMatch(client, /effort\.id !== 'off'/)
  assert.match(client, /effort\.id === 'off' \? offLabel/)
  assert.match(client, /effortOff: '关闭思考'/)
  assert.match(client, /effortOff: 'Off'/)
})

test('persistent menu keeps only a compact pause or resume action', () => {
  assert.match(client, /const showPanel = Boolean\(state\?\.enabled\)/)
  assert.match(client, /state\.paused \? 'resume' : 'pause'/)
  assert.match(client, /className: 'dsh-continuous-chip__panel-button'/)
  assert.doesNotMatch(client, /dsh-continuous-chip__panel-(?:status|review|companion|actions|phase|label|verdict|meta|text|issue)/)
  assert.doesNotMatch(client, /panelRetry|panelStop|panelCompanion|panelReview/)
})
