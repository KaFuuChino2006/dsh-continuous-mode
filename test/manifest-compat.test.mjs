import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const root = new URL('../', import.meta.url)
const packageJson = JSON.parse(await readFile(new URL('package.json', root), 'utf8'))
const readme = await readFile(new URL('README.md', root), 'utf8')

test('release manifest targets the verified DSH 0.4 prerelease line', () => {
  assert.equal(packageJson.version, '1.15.0')
  assert.equal(packageJson.engines.dsh, '>=0.4.0-alpha.1')
  assert.deepEqual(packageJson.exports, {
    '.': './index.js',
    './client': './client.js',
    './package.json': './package.json',
  })
})

test('release stays dependency-free and install-script-free', () => {
  assert.equal(packageJson.type, 'module')
  for (const field of ['dependencies', 'optionalDependencies', 'peerDependencies', 'scripts']) {
    assert.equal(packageJson[field], undefined, `${field} must stay absent`)
  }
})

test('user docs state the new compatibility floor and the rc.4 fallback', () => {
  assert.match(readme, /0\.4\.0-alpha\.1/)
  assert.match(readme, /旧版 DSH Desktop `0\.3\.0-rc\.4` 请继续使用 `v1\.13\.2`/)
  assert.match(readme, /v1\.15\.0/)
  assert.match(readme, /0\.4\.1-alpha\.2/)
  assert.match(readme, /0\.4\.0-rc\.2/)
  assert.doesNotMatch(readme, /当前共 50 项/)
})
