import { aTaskAgentWire } from "../ipc/orchestratorBoard.testKit.js";
import {
  anAgentId,
  aWorkspaceId,
  aTaskNumber,
  anExtension,
} from "./ids.testKit.js";
import type { WorkspaceId, AgentId } from "./ids.js";
import { knownItem } from "./github.testKit.js";
import { describe, expect, it } from "vitest";
import type { TaskAgentWire } from "../ipc/orchestratorBoard.js";
import { taskCommandContext, taskCommandOffers } from "./taskCommands.js";
import { workspaceOfTask, workspaceOfTaskAgent } from "../ipc/taskPlaces.js";

const agent = (agentId: AgentId, workspaceId?: WorkspaceId): TaskAgentWire =>
  aTaskAgentWire({
    agentId,
    name: agentId,
    live: true,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  });

const workspaces = [
  { id: aWorkspaceId("w1"), agents: [{ id: anAgentId("a1") }] },
  { id: aWorkspaceId("w2"), agents: [] },
];

const pull = { repo: "o/r", number: 3, url: "https://github.com/o/r/pull/3" };

describe("a task entry's context", () => {
  it("names the task, its Workspace, its Issue and its pull requests", () => {
    expect(
      taskCommandContext(
        {
          number: aTaskNumber(7),
          issue: knownItem("https://github.com/o/r/issues/1", {
            title: "kept out",
          }),
          pulls: [knownItem(pull.url, { title: "kept out" })],
        },
        aWorkspaceId("w2"),
      ),
    ).toEqual({
      task: {
        number: 7,
        workspace: "w2",
        issue: {
          repo: "o/r",
          number: 1,
          url: "https://github.com/o/r/issues/1",
        },
        prs: [pull],
      },
    });
    expect(taskCommandContext({ number: aTaskNumber(8) }, undefined)).toEqual({
      task: { number: 8, prs: [] },
    });
  });

  it("is worked in the Workspace of its first Agent whose Workspace is open", () => {
    expect(
      workspaceOfTask(
        [
          agent(anAgentId("gone"), aWorkspaceId("w9")),
          agent(anAgentId("a2"), aWorkspaceId("w2")),
          agent(anAgentId("a1")),
        ],
        workspaces,
      ),
    ).toBe("w2");
    expect(
      workspaceOfTask([agent(anAgentId("gone"))], workspaces),
    ).toBeUndefined();
  });

  it("finds an Agent's Workspace by its list first, then where it was bound", () => {
    expect(
      workspaceOfTaskAgent(
        agent(anAgentId("a1"), aWorkspaceId("w2")),
        workspaces,
      ),
    ).toBe("w1");
    expect(
      workspaceOfTaskAgent(
        agent(anAgentId("x"), aWorkspaceId("w2")),
        workspaces,
      ),
    ).toBe("w2");
    expect(
      workspaceOfTaskAgent(
        agent(anAgentId("x"), aWorkspaceId("w9")),
        workspaces,
      ),
    ).toBeUndefined();
  });
});

describe("the entries offered on a task", () => {
  const extensions = [
    {
      repository: anExtension("o/review"),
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
      repository: anExtension("o/pr"),
      entries: [{ id: "pr", title: "PR", when: { taskHas: "pr" } }],
    },
  ] as const;

  it("keeps the extensions' and manifests' order, and leaves out one whose when does not hold", () => {
    const ids = (context: Parameters<typeof taskCommandOffers>[1]) =>
      taskCommandOffers(extensions, context).map(
        (one) => `${one.repository}:${one.entry.id}`,
      );
    expect(
      ids({
        task: {
          number: aTaskNumber(1),
          workspace: aWorkspaceId("w1"),
          prs: [pull],
        },
      }),
    ).toEqual(["o/review:open", "o/review:always", "o/pr:pr"]);
    expect(ids({ task: { number: aTaskNumber(1), prs: [] } })).toEqual([
      "o/review:always",
    ]);
  });
});
