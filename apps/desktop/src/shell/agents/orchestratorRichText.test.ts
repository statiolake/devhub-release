import { anAgentId } from "../../model/ids.testKit";
import { describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import { taskPlaces } from "./taskPlaces";
import { workspaceHolding } from "./orchestratorRichText";
import { taskWire } from "./task.fixture";
import { resolveInFolders } from "../../model/foldersInTurn";

/** This Mac, holding exactly these files. */
function mac(files: readonly string[]) {
  return vi.fn((cwd: string | undefined, paths: readonly string[]) =>
    Promise.resolve(
      paths.map((path) => {
        const absolute = path.startsWith("/") ? path : `${cwd}/${path}`;
        return files.includes(absolute) ? absolute : null;
      }),
    ),
  );
}

const WORKSPACES = [
  {
    id: "w-app",
    root: "/work/app",
    location: { kind: "local" },
    agents: [],
  },
  {
    id: "w-wt",
    root: "/work/app-wt-retry",
    location: { kind: "local" },
    agents: [{ id: "a1" }],
  },
  {
    id: "w-other",
    root: "/work/app-wt-ui",
    location: { kind: "local" },
    agents: [{ id: "a2" }],
  },
] as unknown as AppSnapshotWire["workspaces"];

describe("a worker's text shown on the Orchestrator screen", () => {
  const task = taskWire({
    agents: [
      {
        agentId: anAgentId("a2"),
        name: "ui",
        live: true,
        resumable: false,
        folder: "/work/app-wt-ui",
      },
      {
        agentId: anAgentId("a1"),
        name: "retry",
        live: true,
        resumable: false,
        folder: "/work/app-wt-retry",
      },
    ],
  });

  it("looks a relative path up in the task's agents' folders, the latest first, then the orchestrator's", () => {
    const places = taskPlaces(task, WORKSPACES, "/work/orch");
    expect(places.bases).toEqual(["/work/app-wt-retry", "/work/app-wt-ui"]);
    expect(taskPlaces(taskWire(), WORKSPACES, "/work/orch").bases).toEqual([
      "/work/orch",
    ]);
  });

  it("opens the first folder that has it, and a file under a Workspace in its editor", async () => {
    const resolve = mac([
      "/work/app-wt-ui/src/b.ts",
      "/work/app-wt-retry/src/a.ts",
    ]);
    const places = taskPlaces(task, WORKSPACES, "/work/orch");
    expect(
      await resolveInFolders(resolve, places.bases[0], places.bases, [
        "src/a.ts",
        "src/b.ts",
        "src/gone.ts",
      ]),
    ).toEqual([
      "/work/app-wt-retry/src/a.ts",
      "/work/app-wt-ui/src/b.ts",
      null,
    ]);
    expect(
      workspaceHolding(places.workspaces, "/work/app-wt-ui/src/b.ts"),
    ).toBe("w-other");
  });
});
