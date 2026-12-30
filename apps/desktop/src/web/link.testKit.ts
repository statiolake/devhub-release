import type { PushStream } from "./link";

/** The page's stream as DevHub fills it: `push` is a word on it, `reopen` a new one in its place. */
export function fakeStream() {
  const listeners = new Map<string, (payload: unknown) => void>();
  const reopened: (() => unknown)[] = [];
  let streams = 1;
  const hear: PushStream["on"] = (channel, listener) => {
    listeners.set(channel, listener);
    return () => listeners.delete(channel);
  };
  const stream: PushStream = {
    id: () => Promise.resolve(`S${String(streams)}`),
    on: hear,
    onState: hear,
    onReopened: (listener) => {
      reopened.push(listener);
      return () => undefined;
    },
  };
  return {
    stream,
    push: (channel: string, payload: unknown) =>
      listeners.get(channel)?.(payload),
    /** Resolves once what the stream followed is read again. */
    reopen: () => {
      streams += 1;
      return Promise.all(reopened.map((each) => each()));
    },
  };
}
