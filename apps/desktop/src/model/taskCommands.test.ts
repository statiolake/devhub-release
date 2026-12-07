import { describe, expect, it } from "vitest";
import type { TaskAgentWire } from "../ipc/contract.js";
import {
  taskCommandContext,
  taskCommandOffers,
  workspaceOfTaskAgent,
} from "./taskCommands.js";

const agent = (agentId: string, workspaceId?: string): TaskAgentWire => ({
  agentId,
  name: agentId,
  live: true,
  resumable: false,
  ...(workspaceId === undefined ? {} : { workspaceId }),
});

const workspaces = [
  { id: "w1", agents: [{ id: "a1" }] },
  { id: "w2", agents: [] },
];

const pull = { repo: "o/r", number: 3, url: "https://github.com/o/r/pull/3" };

describe("a task entry's context", () => {
  it("names the task, its first Agent's open Workspace, its Issue and its pull requests", () => {
    expect(
      taskCommandContext(
        {
          id: 7,
          agents: [agent("gone", "w9"), agent("a2", "w2"), agent("a1")],
          issue: {
            repo: "o/r",
            number: 1,
            url: "https://github.com/o/r/issues/1",
            title: "kept out",
          },
          pulls: [{ ...pull, title: "kept out", additions: 3 }],
        },
        (one) => workspaceOfTaskAgent(one, workspaces),
      ),
    ).toEqual({
      task: {
        id: 7,
        workspace: "w2",
        issue: {
          repo: "o/r",
          number: 1,
          url: "https://github.com/o/r/issues/1",
        },
        prs: [pull],
      },
    });
    expect(
      taskCommandContext({ id: 8, agents: [agent("gone")] }, () => undefined),
    ).toEqual({ task: { id: 8, prs: [] } });
  });

  it("finds an Agent's Workspace by its list first, then where it was bound", () => {
    expect(workspaceOfTaskAgent(agent("a1", "w2"), workspaces)).toBe("w1");
    expect(workspaceOfTaskAgent(agent("x", "w2"), workspaces)).toBe("w2");
    expect(workspaceOfTaskAgent(agent("x", "w9"), workspaces)).toBeUndefined();
  });
});

describe("the entries offered on a task", () => {
  const extensions = [
    {
      repository: "o/review",
      entries: [
        {
          id: "open",
          title: "差分を開く",
          key: "d",
          when: { taskHas: "workspace" },
        },
        { id: "always", title: "Always" },
      ],
    },
    {
      repository: "o/pr",
      entries: [{ id: "pr", title: "PR", when: { taskHas: "pr" } }],
    },
  ] as const;

  it("keeps the extensions' and manifests' order, and leaves out one whose when does not hold", () => {
    const ids = (context: Parameters<typeof taskCommandOffers>[1]) =>
      taskCommandOffers(extensions, context).map(
        (one) => `${one.repository}:${one.entry.id}`,
      );
    expect(ids({ task: { id: 1, workspace: "w1", prs: [pull] } })).toEqual([
      "o/review:open",
      "o/review:always",
      "o/pr:pr",
    ]);
    expect(ids({ task: { id: 1, prs: [] } })).toEqual(["o/review:always"]);
  });
});
