import { assert, test } from 'orca/testing'
import { PALETTE_IDS, type CustomColor } from '../shared/canvas-model'
import { PALETTES, customShades, shadesOf } from './avatars'

const HEX = /^#[0-9a-f]{6}$/

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

test('every preset has five valid shades', () => {
  for (const id of PALETTE_IDS) {
    const shades = PALETTES[id]
    for (const value of Object.values(shades)) assert.match(value, HEX, `${id}`)
  }
})

test('a custom colour gives five valid shades, ordered like the presets', () => {
  for (const color of ['#3a7bd5', '#000000', '#ffffff', '#ff0000', '#7f7f7f'] as CustomColor[]) {
    const s = customShades(color)
    for (const value of Object.values(s)) assert.match(value, HEX, color)
    assert.equal(s.a, color)
    assert.ok(luminance(s.d) <= luminance(s.b) && luminance(s.b) <= luminance(s.a), `${color}: d ≤ b ≤ a`)
    assert.ok(luminance(s.a) <= luminance(s.c), `${color}: a ≤ c`)
    assert.ok(luminance(s.bg) <= luminance(s.a), `${color}: bg ≤ a`)
  }
  assert.deepEqual(shadesOf('#3a7bd5'), customShades('#3a7bd5'))
  assert.deepEqual(shadesOf('teal'), PALETTES.teal)
})
