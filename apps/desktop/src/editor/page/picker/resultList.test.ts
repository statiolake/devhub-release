// @vitest-environment jsdom
/**
 * `<CR>` on a result list's line (`pickers.ts` `resultKey`), in the Editor's
 * page driven whole: the file it was written for, on the side it is on.
 */

import { expect, it } from "vitest";
import type { FileRef } from "../../../model/workspaceFile";
import { locationListText } from "../../core/locations";
import { addList, editBuffer } from "../../session/buffers";
import { parseSession, serializeSession } from "../../session/persist";
import {
  editor,
  pageUnderJsdom,
  settled,
  textFile,
} from "../controller.testKit";
import type { EditorSearchRequestWire } from "../../../ipc/editorFiles";
import { Pickers } from "./pickers";

pageUnderJsdom();

const SHARED = "/usr/lib/x.txt";

it.each(["toolchain", "machine"] as const)(
  "opens the %s's file, where the other side has one at the same path",
  async (on) => {
    const e = await editor();
    e.disk.set(`toolchain:${SHARED}`, textFile("a\nb\n"));
    e.disk.set(`machine:${SHARED}`, textFile("a\nb\n"));
    const file: FileRef = { on, path: SHARED };
    const text = locationListText(
      [
        {
          file,
          range: {
            startLineNumber: 2,
            startColumn: 1,
            endLineNumber: 2,
            endColumn: 2,
          },
        },
      ],
      { file: undefined, line: () => "" },
    );
    const added = addList(e.controller.session, { title: "参照", text });
    e.controller.apply(editBuffer(added.session, { bufferId: added.bufferId }));
    await settled();
    // Kept with the session: a list goes on after a restart as it was made.
    const kept = parseSession(serializeSession(e.controller.session), "/w");
    expect(kept.session.buffers.get(added.bufferId)?.list?.text).toBe(text);

    const pickers = new Pickers(e.controller, {
      search: () => undefined,
      cancelSearch: () => undefined,
      readFile: () => Promise.resolve({ kind: "absent" }),
    });
    expect(pickers.resultKey("<CR>")).toBe(true);
    await settled();
    const opened = [...e.controller.session.buffers.values()].flatMap((b) =>
      b.file?.path === SHARED ? [b.file] : [],
    );
    expect(opened).toEqual([file]);
  },
);

it("a grep sent comes to its list, whatever picker opens before it is done", async () => {
  const e = await editor();
  const asked: EditorSearchRequestWire[] = [];
  const cancelled: number[] = [];
  const pickers = new Pickers(e.controller, {
    search: (request) => asked.push(request),
    cancelSearch: (id) => cancelled.push(id),
    readFile: () => Promise.resolve({ kind: "absent" }),
  });
  const send = (query: string) => {
    pickers.show("grep");
    pickers.send(query);
    return asked.at(-1)?.id ?? 0;
  };
  const first = send("one");
  const second = send("two");
  pickers.show("files");
  for (const [id, text] of [
    [second, "two"],
    [first, "one"],
  ] as const) {
    pickers.searchEvent({
      id,
      kind: "matches",
      matches: [{ path: "a.txt", line: 1, column: 1, text }],
    });
    pickers.searchEvent({ id, kind: "done", count: 1, capped: false });
  }
  const lists = [...e.controller.session.buffers.values()].flatMap((one) =>
    one.list === undefined ? [] : [one.list.title],
  );
  expect(lists).toEqual(["Grep: two", "Grep: one"]);
  expect(cancelled).toEqual([]);
  // The picker is still there, and lists its own.
  expect(pickers.state?.source).toBe("files");
  pickers.searchEvent({
    id: asked.at(-1)?.id ?? 0,
    kind: "files",
    paths: ["b.txt"],
  });
  expect(pickers.state?.items).toHaveLength(1);
});
