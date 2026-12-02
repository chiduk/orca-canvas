// Panel entry (design §3.2, G1): the build imports the view folders that exist, then calls start().
import type { JsonValue } from 'orca/host'
import { systemClock } from '../shared/clock'
import { startBridge } from './bridge'
import { createLayoutSync, presentKeysOf } from './layout-sync'
import { createShell } from './shell'
import { createStore } from './store'
import { createViews } from './views'

export function start(): void {
  const root = document.getElementById('app') ?? document.body
  const store = createStore()
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  const writerId = `p-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
  const onDidChange = orca.storage.onDidChange
  const layoutSync = createLayoutSync({
    storage: {
      get: (key) => orca.storage.get(key),
      set: (key, value) => orca.storage.set(key, value as JsonValue),
      onDidChange:
        typeof onDidChange === 'function' ? (listener) => orca.storage.onDidChange(listener) : undefined
    },
    clock: systemClock,
    writerId,
    onRemote: (layout) => store.patch({ layout }),
    onStatus: (layoutStatus) => store.patch({ layoutStatus }),
    presentKeys: () => presentKeysOf(store.getState()),
    visible: () => document.visibilityState === 'visible'
  })
  const shell = createShell(root, store)
  shell.mount(createViews({ store, shell }))
  startBridge(store, layoutSync, shell)
}
