/**
 * The render workers' pool (`renderService.ts`): two workers, a request to
 * the one with less to do, a question asked twice asked once, every answer
 * kept, and a worker's failure said to every request it held.
 */

import { describe, expect, it } from "vitest";
import { markdownToHast } from "./markdownHast";
import {
  InPlaceRenderService,
  type RenderRequest,
  WorkerRenderService,
} from "./renderService";

/** A worker stood in for: it answers when told to, as `renderWorker.ts` does. */
class FakeWorker extends EventTarget {
  readonly asked: { id: number; request: RenderRequest }[] = [];
  postMessage(message: { id: number; request: RenderRequest }): void {
    this.asked.push(message);
  }
  answerAll(): void {
    for (const { id, request } of this.asked.splice(0)) {
      const value =
        request.kind === "markdown"
          ? markdownToHast(request.source, request.mode)
          : [[{ text: request.code, light: undefined, dark: undefined }]];
      this.dispatchEvent(
        Object.assign(new Event("message"), { data: { id, ok: true, value } }),
      );
    }
  }
  fail(message: string): void {
    this.dispatchEvent(Object.assign(new Event("error"), { message }));
  }
}

function pool() {
  const workers: FakeWorker[] = [];
  const service = new WorkerRenderService(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  });
  return { service, workers };
}

describe("the render workers", () => {
  it("are two, and a request goes to the one with less to do", () => {
    const { service, workers } = pool();
    expect(workers).toHaveLength(2);
    void service.markdown("a", "settled");
    void service.markdown("b", "settled");
    void service.markdown("c", "settled");
    expect(workers.map((one) => one.asked.length)).toEqual([2, 1]);
  });

  it("ask a question once while it is in flight, and answer it at once when asked again", async () => {
    const { service, workers } = pool();
    const first = service.markdown("# Hi", "settled");
    const again = service.markdown("# Hi", "settled");
    expect(first).toBeInstanceOf(Promise);
    expect(again).toBe(first);
    expect(workers[0]!.asked.length + workers[1]!.asked.length).toBe(1);
    for (const worker of workers) worker.answerAll();
    const tree = await first;
    expect(service.markdown("# Hi", "settled")).toBe(tree);
    // A mode is another question.
    expect(service.markdown("# Hi", "unsettled")).toBeInstanceOf(Promise);
  });

  it("keep a code block's colouring by grammar and code", async () => {
    const { service, workers } = pool();
    const colouring = service.colour("let x", "rust");
    for (const worker of workers) worker.answerAll();
    const made = await colouring;
    expect(service.colour("let x", "rust")).toBe(made);
    expect(service.colour("let x", "typescript")).toBeInstanceOf(Promise);
  });

  it("say a worker's failure to every request it held, and leave none waiting", async () => {
    const { service, workers } = pool();
    const held = service.markdown("x", "settled");
    const where = workers.findIndex((one) => one.asked.length === 1);
    workers[where]!.fail("no module");
    await expect(held).rejects.toThrow(/render worker failed: no module/);
    // Asked again, it is asked afresh.
    expect(service.markdown("x", "settled")).toBeInstanceOf(Promise);
  });

  it("ask a worker that failed nothing more, and say why once none is left", async () => {
    const { service, workers } = pool();
    workers[0]!.fail("no module");
    const held = [
      service.markdown("a", "settled"),
      service.markdown("b", "settled"),
    ];
    expect(workers.map((one) => one.asked.length)).toEqual([0, 2]);
    workers[1]!.fail("out of memory");
    for (const each of [...held, service.markdown("c", "settled")])
      await expect(each).rejects.toThrow(/render worker failed: out of memory/);
  });

  it("in a document with no workers, are done in place: the same tree, at once", () => {
    const service = new InPlaceRenderService();
    const tree = service.markdown("**b**", "settled");
    expect(tree).toEqual(markdownToHast("**b**", "settled"));
    expect(service.markdown("**b**", "settled")).toBe(tree);
  });
});
