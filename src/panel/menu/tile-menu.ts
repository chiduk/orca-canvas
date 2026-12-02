// Tile menu (design §10.4; FR-A11Y-01 AC4): `Open · Change avatar · Move to group ▸` with the group
// names, `New group` and `No group`. This is the keyboard path for every drag that changes a
// group (FR-A11Y-01 rule). Acts on the whole selection when the tile is part of it.
import { S } from '../../strings'
import { createGroup, groupMembers, keyString, setProjectsGroup } from '../../shared/canvas-model'
import type { PanelStore } from '../store'
import type { MenuItem } from './menu'

export function tileMenuItems(context: {
  store: PanelStore
  key: string
  openPicker(key: string): void
}): MenuItem[] {
  const { store, key } = context
  const state = store.getState()
  const loaded = state.snapshot.fetchedAt !== null && state.projects.has(key)
  const keys = state.selection.has(key) ? [...state.selection].filter((k) => state.visible.has(k)) : [key]
  const placements = state.layout.projects.filter((p) => keys.includes(keyString(p)))
  const groups = state.layout.groups.filter((g) => groupMembers(state.layout, g.id, state.visible).length > 0)

  const moveItems = (): MenuItem[] => [
    ...groups.map(
      (group): MenuItem => ({
        kind: 'item',
        label: group.name,
        disabled: placements.every((p) => p.groupId === group.id),
        run: () => void store.updateLayout((layout, s) => setProjectsGroup(layout, keys, group.id, s.visible))
      })
    ),
    ...(groups.length > 0 ? [{ kind: 'separator' } as const] : []),
    {
      kind: 'item',
      label: S.menu.newGroup,
      run: () => {
        const id = store.newGroupId()
        store.updateLayout((layout) => createGroup(layout, keys, id))
      }
    },
    {
      kind: 'item',
      label: S.menu.noGroup,
      disabled: placements.every((p) => p.groupId === null),
      run: () => void store.updateLayout((layout, s) => setProjectsGroup(layout, keys, null, s.visible))
    }
  ]

  return [
    { kind: 'item', label: S.menu.open, disabled: !loaded, run: () => void store.openProject(key) },
    { kind: 'item', label: S.menu.changeAvatar, disabled: !loaded, run: () => context.openPicker(key) },
    { kind: 'submenu', label: S.menu.moveToGroup, items: moveItems }
  ]
}
