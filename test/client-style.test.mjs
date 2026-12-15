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
  const dark = client.slice(client.lastIndexOf('@media (prefers-color-scheme:dark)'))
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
