import { describe, expect, it, vi } from "vitest";
import { openEventStream } from "./eventStream";

/** A stream, DevHub's side of it, and what the page heard. */
function opened(status = 200) {
  let far!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      far = controller;
    },
  });
  let signal: AbortSignal | null | undefined;
  const source = openEventStream([], (_path, init) => {
    signal = init.signal;
    return Promise.resolve(new Response(body, { status }));
  });
  const heard: string[] = [];
  source.onmessage = ({ data }) => heard.push(data);
  const lost = vi.fn();
  source.onerror = lost;
  return { source, heard, lost, far, called: () => signal };
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("the stream of pushes", () => {
  it("hears each message whole, however the network cut it", async () => {
    const { heard, far, lost } = opened();
    const bytes = new TextEncoder().encode('data: "あ"\n\ndata: 2\n\ndata: 3');
    for (const byte of bytes) far.enqueue(Uint8Array.of(byte));
    await settle();
    expect(heard).toEqual(['"あ"', "2"]);
    expect(lost).not.toHaveBeenCalled();
    far.enqueue(new TextEncoder().encode("\n\n"));
    await settle();
    expect(heard).toEqual(['"あ"', "2", "3"]);
  });

  it("is lost when it ends, breaks or is refused", async () => {
    const ended = opened();
    ended.far.close();
    const broken = opened();
    broken.far.error(new TypeError("network error"));
    const refused = opened(401);
    await settle();
    for (const { lost } of [ended, broken, refused])
      expect(lost).toHaveBeenCalledTimes(1);
  });

  it("says nothing more once it is closed", async () => {
    const { source, heard, lost, far, called } = opened();
    source.close();
    far.enqueue(new TextEncoder().encode("data: 1\n\n"));
    far.close();
    await settle();
    expect(called()?.aborted).toBe(true);
    expect(heard).toEqual([]);
    expect(lost).not.toHaveBeenCalled();
  });
});
