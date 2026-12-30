/**
 * Every form an id kept in DevHub's files has ever been written in, and that
 * the readers of those files take it: an update never loses what is kept under
 * one. A form is never taken out of here.
 */
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  type AgentId,
  type PageId,
  type PaneId,
  type PtyId,
  type WorkspaceId,
  isAgentProfileId,
  isId,
  isSessionId,
  readId,
} from "./ids.js";
import { isMachineId } from "./machineId.js";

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
    takes: [isId<AgentId>, readId<AgentId>],
    forms: [UUID, randomUUID()],
  },
  "a Workspace's": {
    takes: [isId<WorkspaceId>, readId<WorkspaceId>],
    forms: [UUID, randomUUID()],
  },
  "a page's": {
    takes: [isId<PageId>, readId<PageId>],
    forms: [UUID, randomUUID()],
  },
  // Any other form was a layout's of before, which is not read
  // (`stateMigrations.ts`, version 24).
  "a pane's": {
    takes: [isId<PaneId>, readId<PaneId>],
    forms: [UUID, randomUUID()],
  },
  "a PTY's": {
    takes: [isId<PtyId>, readId<PtyId>],
    forms: [UUID, randomUUID()],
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
});
