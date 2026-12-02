// The view registry (design §8.2, G1). A view file's only top-level side effect is registerView;
// the build imports the view folders that exist, then main.ts asks for them by id.
import type { PanelStore } from './store'

export type ViewId = 'canvas' | 'list'
export type ShellApi = {
  /** Switches to the canvas view and asks it to open the picker for this project. */
  showAvatarPicker(key: string): void
  /** Polite live region, gated by ANNOUNCE_MIN_GAP_MS. */
  announce(text: string): void
  /** Positioned layer above the view for the menu, picker and selection bar. */
  readonly overlay: HTMLElement
}
export type ViewContext = { store: PanelStore; shell: ShellApi }
export type View = {
  readonly id: ViewId
  /** the shell appends it and toggles `hidden` */
  readonly root: HTMLElement
  /** becomes the shown view: subscribe, render */
  activate(): void
  /** hidden: unsubscribe, close its menu/picker */
  deactivate(): void
  /** move focus into the view (after a view switch by keyboard) */
  focus(): void
  /** canvas only */
  openAvatarPicker?(key: string): void
}

const factories = new Map<ViewId, (context: ViewContext) => View>()

export function registerView(id: ViewId, factory: (context: ViewContext) => View): void {
  factories.set(id, factory)
}

/** main.ts only. */
export function createViews(context: ViewContext): Partial<Record<ViewId, View>> {
  const views: Partial<Record<ViewId, View>> = {}
  for (const [id, factory] of factories) views[id] = factory(context)
  return views
}
