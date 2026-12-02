// 8×8 pixel-art avatars from the approved mockup. '.' is transparent; a–d index the palette.
// Palette display names live in strings.ts (S.palette).
import { isCustomColor, type AvatarPalette, type CustomColor, type PaletteId, type SpriteId } from '../shared/canvas-model'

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
  sun: { bg: '#2e2812', a: '#f5c542', b: '#b48a1c', c: '#fff6d6', d: '#1a1608' },
  rose: { bg: '#301822', a: '#ff6f9e', b: '#b33d66', c: '#ffe3ec', d: '#1a0b11' },
  teal: { bg: '#122a2b', a: '#2ec4b6', b: '#1a7f77', c: '#d8f7f3', d: '#081515' },
  mint: { bg: '#18291f', a: '#8ee6a8', b: '#4fa86a', c: '#effcf2', d: '#0b140e' },
  slate: { bg: '#1f242c', a: '#8a9bb4', b: '#56647a', c: '#e7ecf3', d: '#0e1116' },
  coral: { bg: '#2f1c17', a: '#ff7a5c', b: '#b84a33', c: '#ffe4dc', d: '#1a0c08' },
  lilac: { bg: '#2a2030', a: '#d39bea', b: '#9461ad', c: '#f7ebfc', d: '#140e18' }
}

type Shades = { bg: string; a: string; b: string; c: string; d: string }

function mix(hex: CustomColor, toward: 0 | 255, amount: number): string {
  const channel = (i: number): string => {
    const value = Number.parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16)
    return Math.round(value + (toward - value) * amount)
      .toString(16)
      .padStart(2, '0')
  }
  return `#${channel(0)}${channel(1)}${channel(2)}`
}

/** The five shades of a custom colour, built like the presets: the colour itself for the body,
 *  a darker shade, a light highlight, a near-black for eyes, and a dark background. */
export function customShades(color: CustomColor): Shades {
  return {
    bg: mix(color, 0, 0.8),
    a: color,
    b: mix(color, 0, 0.4),
    c: mix(color, 255, 0.82),
    d: mix(color, 0, 0.88)
  }
}

export function shadesOf(palette: AvatarPalette): Shades {
  return isCustomColor(palette) ? customShades(palette) : PALETTES[palette]
}

/** Paints one avatar into an 8×8 canvas; CSS scales it with `image-rendering: pixelated`. */
export function paintAvatar(canvas: HTMLCanvasElement, sprite: SpriteId, palette: AvatarPalette): void {
  canvas.width = 8
  canvas.height = 8
  const context = canvas.getContext('2d')
  if (!context) return
  const colors = shadesOf(palette)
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
export function avatarElement(sprite: SpriteId, palette: AvatarPalette): HTMLSpanElement {
  const avatar = document.createElement('span')
  avatar.className = 'avatar'
  avatar.style.background = shadesOf(palette).bg
  avatar.setAttribute('aria-hidden', 'true')
  const pixels = document.createElement('canvas')
  paintAvatar(pixels, sprite, palette)
  avatar.append(pixels)
  return avatar
}
