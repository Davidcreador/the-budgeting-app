// The answer while it is being written. The model call reports the text so far here and the
// screen listens; nothing is stored (the finished answer is saved with the conversation).
import { Effect, Queue, Stream } from "effect"

const listeners = new Set<(text: string) => void>()

export const reportLiveText = (text: string): void => {
  for (const listener of listeners) listener(text)
}

/** The text so far, at most a few times a second, and always the last one. */
export const liveText: Stream.Stream<string> = Stream.callback<string>(Effect.fnUntraced(function*(queue) {
  let latest: string | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const flush = () => {
    timer = undefined
    if (latest !== undefined) Queue.offerUnsafe(queue, latest)
    latest = undefined
  }
  const listener = (text: string) => {
    latest = text
    // An empty text ends a step: say so at once.
    if (text === "") {
      clearTimeout(timer)
      flush()
    } else if (timer === undefined) timer = setTimeout(flush, 90)
  }
  yield* Effect.acquireRelease(
    Effect.sync(() => listeners.add(listener)),
    () =>
      Effect.sync(() => {
        listeners.delete(listener)
        clearTimeout(timer)
      })
  )
}))
