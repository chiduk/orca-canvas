// Where canvas.talk events come from (design §7.10). `hook` (hook-talk.ts) when the worker could
// register agent.prompt.before / agent.tool.before; otherwise `none`, which never emits.
import type { Features, TalkEvent } from '../protocol'

export type TalkSource = {
  readonly kind: Features['talkSource']
  start(emit: (event: TalkEvent) => void): void
  stop(): void
}

/** kind 'none'; start and stop do nothing */
export const noneTalkSource: TalkSource = {
  kind: 'none',
  start() {},
  stop() {}
}
