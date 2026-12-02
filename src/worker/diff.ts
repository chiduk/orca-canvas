// Project diff and post sizing (design §7.8; SRS W5, N7, §5.6).
import { POST_MAX_BYTES } from '../constants'
import type { ProjectsChanged, ProjectView } from '../protocol'
import { keyString, type ProjectKey } from '../shared/canvas-model'

/** equality = JSON.stringify of the view */
export function diffProjects(
  previous: ReadonlyMap<string, ProjectView>,
  next: readonly ProjectView[]
): { upserts: ProjectView[]; removed: ProjectKey[] } {
  const upserts: ProjectView[] = []
  const seen = new Set<string>()
  for (const view of next) {
    const k = keyString(view)
    seen.add(k)
    const before = previous.get(k)
    if (!before || JSON.stringify(before) !== JSON.stringify(view)) upserts.push(view)
  }
  const removed: ProjectKey[] = []
  for (const [k, view] of previous) {
    if (!seen.has(k)) removed.push({ hostId: view.hostId, projectId: view.projectId })
  }
  return { upserts, removed }
}

/** UTF-8 length */
export function jsonBytes(value: unknown): number {
  const json = JSON.stringify(value)
  return json === undefined ? 0 : new TextEncoder().encode(json).length
}

/** null when there is nothing to post and truncated did not change; `full: true` when the diff is
 *  larger than POST_MAX_BYTES. */
export function projectsPost(
  epoch: string,
  rev: number,
  diff: ReturnType<typeof diffProjects>,
  truncated: boolean,
  truncatedChanged: boolean
): ProjectsChanged | null {
  if (diff.upserts.length === 0 && diff.removed.length === 0 && !truncatedChanged) return null
  const post: ProjectsChanged = { epoch, rev, upserts: diff.upserts, removed: diff.removed, truncated }
  return jsonBytes(post) > POST_MAX_BYTES ? { epoch, rev, full: true } : post
}
