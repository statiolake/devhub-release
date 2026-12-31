/** @vitest-environment jsdom */
/** The comparison with the disk (`diskDiff.ts`) shows the disk as it is now. */

import { expect, it, vi } from "vitest";
import { pageUnderJsdom, TestEditor } from "../controller.testKit";

pageUnderJsdom();

it("shows the newest disk text, whichever read answers last", async () => {
  const e = new TestEditor({ files: { "/w/a.txt": "mine\n" } });
  await e.open("/w/a.txt");
  const { diskDiff, files, session } = e.controller;
  const win = [...session.windows.values()][0]!;

  let hash = "1";
  const answers = new Map<string, (text: string) => void>();
  vi.spyOn(files, "conflictOf").mockImplementation(() => hash);
  vi.spyOn(files, "diskText").mockImplementation(() => {
    const read = hash;
    return new Promise((resolve) => answers.set(read, resolve));
  });
  const answer = async (read: string, text: string) => {
    answers.get(read)?.(text);
    await Promise.resolve();
    await Promise.resolve();
  };
  const disk = () => {
    const nodes =
      diskDiff.over({ windowId: win.id, bufferId: win.bufferId })?.state
        .regions ?? [];
    return nodes.flatMap((one) =>
      one.type === "diffView" ? [one.old.text] : [],
    );
  };

  const shown = diskDiff.show(win.bufferId);
  await answer("1", "first\n");
  await shown;
  expect(disk()).toEqual(["first\n"]);

  hash = "2";
  diskDiff.sync();
  hash = "3";
  diskDiff.sync();
  await answer("3", "third\n");
  await answer("2", "second\n");
  expect(disk()).toEqual(["third\n"]);
});
