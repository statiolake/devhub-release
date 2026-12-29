/**
 * Every form an id kept in DevHub's files has ever been written in, and that
 * the readers of those files take it: an update never loses what is kept under
 * one. A form is never taken out of here.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  agentIdWritten,
  isAgentId,
  isAgentProfileId,
  isSessionId,
  isWorkspaceId,
  workspaceIdWritten,
} from "./ids.js";
import { browserTabWritten, isBrowserTabId } from "./browserTabId.js";
import { isMachineId } from "./machineId.js";
import { isPageId, pageIdWritten } from "./pageId.js";
import { ptyIdWritten } from "./ptyId.js";
import { readLayout } from "./layoutRead.js";

const UUID = "0b9f2c1e-5d3a-4c77-9e21-7f0a6b8c4d12";

const FORMS: Readonly<
  Record<
    string,
    {
      readonly takes: readonly ((form: string) => unknown)[];
      readonly forms: readonly string[];
    }
  >
> = {
  "an Agent's": {
    takes: [isAgentId, agentIdWritten],
    forms: [UUID, randomUUID()],
  },
  "a Workspace's": {
    takes: [isWorkspaceId, workspaceIdWritten],
    forms: [UUID, randomUUID()],
  },
  "a pane's": {
    takes: [isPageId, pageIdWritten],
    // Drawn, and made of an Agent's id, filled up with zeros.
    forms: ["rk3v09xq1", "r00000abc", "r12345678"],
  },
  "a PTY's: a pane's, or its Agent's": {
    takes: [ptyIdWritten],
    forms: ["rk3v09xq1", UUID],
  },
  "a browser tab's, as a pane names it": {
    takes: [browserTabWritten, (form) => isBrowserTabId(Number(form))],
    forms: ["1", "2", "417"],
  },
  "a machine's": {
    takes: [isMachineId],
    forms: ["local", "ssh:build", "ssh:alice@example.com", "ssh:10.0.0.1"],
  },
  "a profile's": {
    takes: [isAgentProfileId],
    forms: ["claude", "codex", "claude-2", "my_agent", `a${"0".repeat(63)}`],
  },
  "a CLI's session": {
    takes: [isSessionId],
    forms: [
      UUID,
      // Codex's (UUIDv7), OpenCode's, and what DevHub calls the side questions.
      "0199a3b4-7c1d-7e2f-8a3b-4c5d6e7f8091",
      "ses_41f0c2d9effe3kQxZbW7YtLmNp",
      "side-questions",
    ],
  },
};

describe("the forms ids were ever kept in", () => {
  it.each(Object.entries(FORMS))("all read: %s", (_kind, { takes, forms }) => {
    for (const form of forms)
      for (const take of takes)
        expect([form, Boolean(take(form))]).toEqual([form, true]);
  });

  it("a layout of them reads, and one whose browser pane names no tab does not", () => {
    const layout = (page: string) => ({
      tabs: [
        {
          root: { kind: "pane", id: "rk3v09xq1", of: "browser", page },
          focused: "rk3v09xq1",
        },
      ],
      active: 0,
    });
    expect(readLayout(layout("417"))).toMatchObject({ tabs: [{}] });
    expect(readLayout(layout("https://example.com"))).toBeUndefined();
  });
});
