// Small DOM helpers (design §8.5). Text is always set with textContent; markup strings are never
// parsed in src/panel/** (S4, SC4). This is the only file that reads metaKey / ctrlKey (PD1, SC7).

type ElementProps = {
  class?: string
  text?: string
  attrs?: Record<string, string>
  on?: Record<string, EventListener>
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: ElementProps = {},
  children: readonly Node[] = []
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (props.class) node.className = props.class
  if (props.text !== undefined) node.textContent = props.text
  for (const [name, value] of Object.entries(props.attrs ?? {})) node.setAttribute(name, value)
  for (const [type, listener] of Object.entries(props.on ?? {})) node.addEventListener(type, listener)
  if (tag === 'button' && !props.attrs?.type) node.setAttribute('type', 'button')
  for (const child of children) node.append(child)
  return node
}

const SVG_NS = 'http://www.w3.org/2000/svg'

/** A 24×24 stroke icon in currentColor, hidden from assistive technology. */
export function svgIcon(paths: readonly string[], size = 16): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg')
  svg.setAttribute('width', String(size))
  svg.setAttribute('height', String(size))
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '2')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path')
    path.setAttribute('d', d)
    svg.append(path)
  }
  return svg
}

export const IS_MAC: boolean =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)

/** metaKey on macOS, ctrlKey elsewhere — the only place either is read (PD1). */
export function isMod(event: KeyboardEvent | MouseEvent | WheelEvent): boolean {
  return IS_MAC ? event.metaKey : event.ctrlKey
}

export function modLabel(): string {
  return IS_MAC ? '⌘' : 'Ctrl+'
}

const TEXT_INPUT_TYPES = new Set(['text', 'search', 'email', 'url', 'tel', 'password', 'number'])

/** Shortcuts yield to text entry. */
export function isTextInput(target: EventTarget | null): boolean {
  if (typeof HTMLElement === 'undefined' || !(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true
  return target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type)
}
