import { describe, expect, it } from "vitest";
import type { JsonValue } from "../../ipc/extensionHost.js";
import { PartContext } from "./context.js";

/** A `ui` part's context over a transport that records what it is asked. */
function uiPart() {
  const calls: [string, readonly JsonValue[], string | undefined][] = [];
  const context = new PartContext(
    {
      extension: {
        repository: "me/sample",
        name: "sample",
        version: "1.0.0",
        directory: "/ext",
      },
      role: "ui",
      main: "/ext/dist/ui.js",
      settings: { global: {}, languages: {} },
    },
    {
      call: (member, args, subscription) => {
        calls.push([member, args, subscription]);
        return Promise.resolve(null);
      },
      notify: () => undefined,
      unsubscribe: () => undefined,
      callPart: () => Promise.resolve(null),
    },
  );
  return { context, calls };
}

describe("a part's commands", () => {
  it("runs a subcommand with its words, and a task entry's with the task", async () => {
    const { context, calls } = uiPart();
    const runs: unknown[] = [];
    context.ctx.commands.register("diff", (args, task) => {
      runs.push([args, task]);
    });
    await Promise.resolve();
    const subscription = calls[0]?.[2];
    expect(calls[0]?.slice(0, 2)).toEqual(["commands.register", ["diff"]]);
    if (subscription === undefined) throw new Error("not subscribed");
    const task = { task: { id: 7, workspace: "w1", prs: [] } };
    await context.event("commands.run", subscription, [["a", "b"]]);
    await context.event("commands.run", subscription, [[], task]);
    expect(runs).toEqual([
      [["a", "b"], undefined],
      [[], task],
    ]);
  });

  it("registers a command's title with its id, and answers its completion", async () => {
    const { context, calls } = uiPart();
    context.ctx.commands.register("wave", () => undefined, {
      title: "手を振る",
      complete: (args) => [`${String(args.length)} so far`],
    });
    await Promise.resolve();
    expect(calls[0]?.slice(0, 2)).toEqual([
      "commands.register",
      ["wave", "手を振る"],
    ]);
    const subscription = calls[0]?.[2];
    if (subscription === undefined) throw new Error("not subscribed");
    expect(
      await context.event("commands.complete", subscription, [["a"]]),
    ).toEqual(["1 so far"]);
  });

  it("asks DevHub to show its page in a Workspace (pages.show)", async () => {
    const { context, calls } = uiPart();
    await context.ctx.pages.show("w1");
    expect(calls).toEqual([["pages.show", ["w1"], undefined]]);
  });
});
