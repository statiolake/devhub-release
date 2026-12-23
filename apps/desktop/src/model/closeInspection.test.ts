import { describe, expect, it } from "vitest";
import {
  agentsInspection,
  asksBeforeClose,
  closesOfInspection,
  closeInspectionProjection,
  busy,
  CLEAN,
  CLEAN_INSPECTION,
  unknownResource,
  unsavedEditors,
} from "./closeInspection.js";
import { interruptsNothing } from "./agent.js";
import type { AgentStatus } from "./agentStatus.js";
import { DomainError, DomainErrorCode } from "./domainError.js";
import { workspaceId } from "./ids.js";
import { NO_NAME } from "./editorSession.js";

const UUID_A = "550e8400-e29b-41d4-a716-446655440000";
function codeOf(run: () => unknown): DomainErrorCode | undefined {
  try {
    run();
  } catch (error) {
    return error instanceof DomainError ? error.code : undefined;
  }
  return undefined;
}

describe("close inspection", () => {
  it("asks nothing when every resource is clean", () => {
    expect(asksBeforeClose(CLEAN_INSPECTION)).toBe(false);
  });

  it("asks about anything busy, unsaved or not known", () => {
    for (const some of [
      { agents: busy(2) },
      { terminalProcesses: unknownResource("close_terminal_unknown") },
      { unsavedEditors: unsavedEditors(["main.ts"]) },
      {
        unsavedEditors: {
          kind: "unknown",
          diagnostic: "close_editor_unresponsive",
        },
      },
      { looseCommits: busy(4) },
    ] as const)
      expect(asksBeforeClose({ ...CLEAN_INSPECTION, ...some })).toBe(true);
  });

  it("does not ask about what is idle", () => {
    expect(
      asksBeforeClose({
        ...CLEAN_INSPECTION,
        idle: { agents: 5, terminals: 6 },
      }),
    ).toBe(false);
  });

  it("saves nothing into a folder that goes, nor a file without a name", () => {
    const of = (tab: string, worktree: "keep" | "remove") =>
      closesOfInspection(
        { ...CLEAN_INSPECTION, unsavedEditors: unsavedEditors([tab]) },
        worktree,
        [],
      ).unsaved;
    expect(of("main.ts", "keep")).toBe("savable");
    expect(of("main.ts", "remove")).toBe("unsavable");
    expect(of(NO_NAME, "keep")).toBe("unsavable");
  });

  it("rejects a busy count of zero", () => {
    expect(codeOf(() => busy(0))).toBe(DomainErrorCode.InvalidBusyCount);
  });

  it("retains workspace identity and every resource state in the projection", () => {
    const projection = closeInspectionProjection(
      workspaceId(UUID_A),
      "DevHub",
      {
        ...CLEAN_INSPECTION,
        agents: busy(2),
        terminalProcesses: unknownResource("close_terminal_unknown"),
        unsavedEditors: unsavedEditors(["main.ts"]),
      },
    );
    expect(projection.workspaceId).toBe(UUID_A);
    expect(projection.workspaceLabel).toBe("DevHub");
    expect(projection.agents).toEqual({ kind: "busy", count: 2 });
    expect(projection.unsavedEditors).toEqual({
      kind: "unsaved",
      tabs: ["main.ts"],
    });
  });

  it("calls a workbench with nothing modified clean, not unsaved", () => {
    expect(unsavedEditors([])).toEqual({ kind: "clean" });
  });
});

describe("what the Agents in a workspace amount to for a close", () => {
  const read = (...statuses: AgentStatus[]) =>
    statuses.map((status) => ({ status, reading: {}, label: status }));
  /** Counted, and each named with what ends with it. */
  const stops = (...each: string[]) => ({
    kind: "busy",
    count: each.length,
    each,
  });

  it("counts only the ones stopping would interrupt", () => {
    expect(
      agentsInspection(read("idle", "working", "idle", "waiting")),
    ).toEqual(
      stops("「working」: 進行中のターン", "「waiting」: 回答を待っている質問"),
    );
  });

  it("is clean when every Agent is sitting at its prompt", () => {
    expect(agentsInspection(read("idle", "idle"))).toEqual(CLEAN);
    expect(agentsInspection([])).toEqual(CLEAN);
  });

  it("counts an Agent whose background tasks a close would stop", () => {
    expect(agentsInspection(read("idle", "background"))).toEqual(
      stops("「background」: バックグラウンドで動いている処理"),
    );
  });

  it("counts an idle Agent that goes on by itself with a loop or a goal", () => {
    expect(
      agentsInspection([
        { status: "idle", reading: { loop: "CI を見る" }, label: "a" },
        { status: "idle", reading: { goal: "テストを通す" }, label: "b" },
        { status: "idle", reading: {}, label: "c" },
      ]),
    ).toEqual(
      stops("「a」: 繰り返し「CI を見る」", "「b」: 目標「テストを通す」"),
    );
  });

  it("counts an Agent nobody has read, and one that failed", () => {
    // Not knowing is not idle, and an error is on a screen that stopping the
    // Agent throws away.
    expect(agentsInspection(read("unknown"))).toMatchObject({ count: 1 });
    expect(agentsInspection(read("error"))).toMatchObject({ count: 1 });
  });

  it("does not count a GUI Agent whose CLI stopped itself", () => {
    // Signed out or refusing to start, the CLI takes no turn and runs
    // nothing, and what it said is in the journal, not only on a screen.
    for (const code of [
      "conversation_not_signed_in",
      "conversation_refused",
    ] as const) {
      expect(
        agentsInspection([
          { status: "error", failure: { code }, reading: {}, label: "a" },
        ]),
      ).toEqual(CLEAN);
      expect(interruptsNothing({ status: "error", failure: { code } })).toBe(
        true,
      );
    }
    // A conversation DevHub stopped reading may still be mid-turn.
    expect(
      interruptsNothing({
        status: "error",
        failure: { code: "conversation_protocol_mismatch" },
      }),
    ).toBe(false);
  });
});
