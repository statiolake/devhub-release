// @vitest-environment jsdom

import { expect, it, vi } from "vitest";
import type { Rows } from "./selection";
import { PointedLinks } from "./pointedLinks";
import { shellBridgeOf } from "../../bridge.testKit.js";
import { fakeOf } from "../../../model/fake.testKit.js";
import type { TerminalDisplay } from "./display.js";
import type { TerminalMarks } from "./marks.js";

/** The links of a screen of one line, the cursor in it at `x`. */
function pointed(line: string, x: number, there: boolean) {
  const terminalFileThere = vi.fn().mockResolvedValue(there);
  const openTerminalLink = vi.fn().mockResolvedValue(undefined);
  window.devhub = shellBridgeOf({
    terminalIssueContext: vi
      .fn()
      .mockResolvedValue({ current: undefined, known: [] }),
    terminalFileThere,
    openTerminalLink,
  });
  const rows: Rows = {
    width: 40,
    height: 1,
    cell: (at) => line[at] ?? "",
    wrapped: () => false,
  };
  const display = fakeOf<TerminalDisplay>("TerminalDisplay", {
    rows: () => rows,
    inside: () => true,
    view: { cursor: { x, y: 0 }, linkIds: undefined, linkUris: new Map() },
  });
  const say = vi.fn();
  const links = new PointedLinks(
    "surface",
    document.createElement("div"),
    display,
    fakeOf<TerminalMarks>("TerminalMarks", {
      hover: undefined,
      underline: vi.fn(),
    }),
    say,
  );
  return { links, openTerminalLink, say, terminalFileThere };
}

it("the key opens the file named at the cursor, as a click there does", async () => {
  const { links, openTerminalLink, say } = pointed("see src/a.ts:12", 6, true);
  links.openAtCursor();
  await vi.waitFor(() => expect(openTerminalLink).toHaveBeenCalledTimes(1));
  expect(openTerminalLink.mock.calls[0]?.[1]).toMatchObject({
    kind: "file",
    path: "src/a.ts",
  });
  expect(say).not.toHaveBeenCalled();
});

it("the key says that nothing is linked where the path is no file", async () => {
  const { links, openTerminalLink, say } = pointed("see src/a.ts:12", 6, false);
  links.openAtCursor();
  await vi.waitFor(() => expect(say).toHaveBeenCalledTimes(1));
  expect(openTerminalLink).not.toHaveBeenCalled();
});

it("the key finds a file made since it was last pressed", async () => {
  const { links, openTerminalLink, say, terminalFileThere } = pointed(
    "see src/a.ts",
    6,
    false,
  );
  links.openAtCursor();
  await vi.waitFor(() => expect(say).toHaveBeenCalledTimes(1));
  terminalFileThere.mockResolvedValue(true);
  links.openAtCursor();
  await vi.waitFor(() => expect(openTerminalLink).toHaveBeenCalledTimes(1));
});
