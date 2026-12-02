// 8×8 pixel-art avatars from the approved mockup. '.' is transparent; a–d index the palette.
// Palette display names live in strings.ts (S.palette).
import type { PaletteId, SpriteId } from '../shared/canvas-model'

export const SPRITES: Record<SpriteId, readonly string[]> = {
  orca: ['........', '...aa...', '.aaaaaa.', 'aadaaaaa', 'aaaaaaaa', '.cccccaa', '..cccaa.', '........'],
  cat: ['a......a', 'aa....aa', 'aaaaaaaa', 'adaaaada', 'aaaccaaa', 'aaaaaaaa', '.aaaaaa.', '.a....a.'],
  robot: ['...cc...', '...b....', '.aaaaaa.', '.adaada.', '.aaaaaa.', '.abbbba.', '.aaaaaa.', '.b....b.'],
  ghost: ['..aaaa..', '.aaaaaa.', 'aacaacaa', 'aadaadaa', 'aaaaaaaa', 'aaaaaaaa', 'aaaaaaaa', 'a.aa.aa.'],
  slime: ['........', '...aa...', '..aaca..', '.aaaaaa.', '.adaada.', 'aaaaaaaa', 'abbbbbba', '.aaaaaa.'],
  mushroom: ['..aaaa..', '.acaaca.', 'aaaaaaaa', 'acaaaaca', '.bbbbbb.', '..cdcd..', '..cccc..', '..cccc..'],
  frog: ['.cc..cc.', '.cd..dc.', 'aaaaaaaa', 'aaaaaaaa', 'abbbbbba', 'aaaaaaaa', '.aa..aa.', '........'],
  fox: ['a......a', 'aa....aa', 'aaaaaaaa', 'adaaaada', 'caaaaaac', '.ccddcc.', '..cccc..', '...cc...'],
  alien: ['..aaaa..', '.aaaaaa.', 'addaadda', 'addaadda', 'aaaaaaaa', '.aaaaaa.', '..abba..', '...aa...'],
  duck: ['..aaa...', '.aaaaa..', '.adaacc.', '.aaaacc.', '..aaa...', '.aaaaaa.', 'aabbbaa.', '.aaaaa..']
}

export const PALETTES: Record<PaletteId, { bg: string; a: string; b: string; c: string; d: string }> = {
  mono: { bg: '#2a2a2a', a: '#d4d4d4', b: '#8a8a8a', c: '#f5f5f5', d: '#141414' },
  ocean: { bg: '#16263d', a: '#4c7dff', b: '#2c4fa8', c: '#dfe8ff', d: '#0b1220' },
  moss: { bg: '#1d2a1b', a: '#6cc04a', b: '#3f7a2a', c: '#e6f5d8', d: '#0d150b' },
  ember: { bg: '#2e1b14', a: '#ff8a4c', b: '#b8502a', c: '#ffe6d6', d: '#1a0d08' },
  grape: { bg: '#241a33', a: '#a77bff', b: '#6a45b8', c: '#efe6ff', d: '#120b1c' },
  sun: { bg: '#2e2812', a: '#f5c542', b: '#b48a1c', c: '#fff6d6', d: '#1a1608' }
}

/** Paints one avatar into an 8×8 canvas; CSS scales it with `image-rendering: pixelated`. */
export function paintAvatar(canvas: HTMLCanvasElement, sprite: SpriteId, palette: PaletteId): void {
  canvas.width = 8
  canvas.height = 8
  const context = canvas.getContext('2d')
  if (!context) return
  const colors = PALETTES[palette]
  context.clearRect(0, 0, 8, 8)
  SPRITES[sprite].forEach((row, y) => {
    for (let x = 0; x < 8; x += 1) {
      const slot = row[x] as 'a' | 'b' | 'c' | 'd' | '.'
      if (slot === '.') continue
      context.fillStyle = colors[slot]
      context.fillRect(x, y, 1, 1)
    }
  })
}

/** A <span class="avatar"> with the palette background and an 8×8 canvas; CSS sizes it. */
export function avatarElement(sprite: SpriteId, palette: PaletteId): HTMLSpanElement {
  const avatar = document.createElement('span')
  avatar.className = 'avatar'
  avatar.style.background = PALETTES[palette].bg
  avatar.setAttribute('aria-hidden', 'true')
  const pixels = document.createElement('canvas')
  paintAvatar(pixels, sprite, palette)
  avatar.append(pixels)
  return avatar
}
