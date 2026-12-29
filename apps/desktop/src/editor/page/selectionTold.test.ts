/** @vitest-environment jsdom */
/**
 * What a visual selection covers, outside the engine: as an extension hears
 * it (`ui.active`), and to a right press.
 */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ActiveEditorWire } from "../../ipc/extensionBroker";
import type { RpcMessage } from "../../ipc/extensionHost";
import { pageUnderJsdom, settled, TestEditor } from "./controller.testKit";

pageUnderJsdom();
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});
afterEach(() => {
  vi.useRealTimers();
});

const FILE = { "/w/a.txt": "one two\nthree\nfour\n" };

it("is told to extensions whole, its last character and whole lines too, the primary first", async () => {
  const e = new TestEditor({ files: FILE });
  await e.open("/w/a.txt");
  let active: ActiveEditorWire | null | undefined;
  e.controller.hosts.connect(
    { generation: 1, peer: { kind: "ui" } },
    {
      post: (message: RpcMessage) => {
        if ("method" in message && message.method === "ui/active")
          ({ active } = message.params as unknown as {
            active: ActiveEditorWire | null;
          });
      },
      listen: () => undefined,
      close: () => undefined,
    },
  );
  const told = async (keys: string) => {
    e.keys(keys);
    await settled();
    return active?.selections.map((one) => [
      one.startLineNumber,
      one.startColumn,
      one.endLineNumber,
      one.endColumn,
    ]);
  };
  expect(await told("vl")).toEqual([[1, 1, 1, 3]]);
  expect(await told("<Esc>Vj")).toEqual([[1, 1, 2, 6]]);
  expect(await told("<Esc>")).toEqual([[2, 2, 2, 2]]);
});

it("is kept by a right press inside it, and left by one outside", async () => {
  const e = new TestEditor({ files: FILE });
  const window = await e.open("/w/a.txt");
  const press = (lineNumber: number, column: number) =>
    e.controller["openEditMenu"](
      window,
      { lineNumber, column },
      { x: 0, y: 0 },
    );
  e.keys("Vj");
  await press(1, 6);
  expect(e.mode).toBe("visualLine");
  await press(3, 2);
  expect(e.mode).toBe("normal");
  expect(e.cursor).toEqual([3, 2]);
});
