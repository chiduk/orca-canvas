// Group menu (design §10.4; FR-GROUP-05, D3): `Rename · Collapse|Expand · Tidy up · Fit to tiles ·
// — · Ungroup`. `Tidy up` only for an expanded group (FR-GROUP-07 A1); `Fit to tiles` only for an
// expanded group whose frame was resized; no `Open all in new window` (OI-10) and a
// single `Ungroup` (D3). The actions are the same ones the header buttons and keys use.
import { S } from '../../strings'
import type { PanelStore } from '../store'
import type { MenuItem } from './menu'

export type GroupMenuActions = {
  rename(groupId: string): void
  collapse(groupId: string): void
  expand(groupId: string): void
  tidy(groupId: string): void
  fit(groupId: string): void
  ungroup(groupId: string): void
}

export function groupMenuItems(context: { store: PanelStore; groupId: string; actions: GroupMenuActions }): MenuItem[] {
  const { groupId, actions } = context
  const group = context.store.getState().layout.groups.find((g) => g.id === groupId)
  if (!group) return []
  return [
    { kind: 'item', label: S.menu.rename, shortcut: 'F2', run: () => actions.rename(groupId) },
    group.collapsed
      ? { kind: 'item', label: S.menu.expand, run: () => actions.expand(groupId) }
      : { kind: 'item', label: S.menu.collapse, run: () => actions.collapse(groupId) },
    ...(group.collapsed ? [] : [{ kind: 'item', label: S.menu.tidy, run: () => actions.tidy(groupId) } as const]),
    ...(group.collapsed || !group.box
      ? []
      : [{ kind: 'item', label: S.menu.fit, run: () => actions.fit(groupId) } as const]),
    { kind: 'separator' },
    { kind: 'item', label: S.menu.ungroup, run: () => actions.ungroup(groupId) }
  ]
}
