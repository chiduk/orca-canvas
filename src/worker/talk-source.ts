// Where canvas.talk events would come from (design §7.10). v0.1 defers FR-TALK (plan D1): the only
// source is `none`, which never emits.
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
