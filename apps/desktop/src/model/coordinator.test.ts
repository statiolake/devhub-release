import { describe, expect, it } from "vitest";
import { claude, codex, addRunningAgent } from "./agents.testKit.js";
import { type AppCoordinator, type Effect } from "./coordinator.js";
import {
  coordinatorFor,
  localWorkspace,
  SCRATCH_PATH,
  scratchModel,
} from "./workspaces.testKit.js";
import { AgentProfile } from "./agentProfile.js";
import {
  agentId,
  agentProfileId,
  workspaceId,
  type AgentId,
  type WorkspaceId,
  sessionId,
} from "./ids.js";
import { workspaceLocation, requestedAtPath } from "./location.js";
import type { AgentFailureCode } from "./agentFailure.js";
import type { NavigationContext } from "./navigationContext.js";
import { NO_INJECTION } from "./agentReading.js";
import {
  busy,
  CLEAN_INSPECTION,
  type CloseInspectionInputs,
  unsavedEditors,
} from "./closeInspection.js";
import { sidebarWorkspaces } from "./sidebarOrder.js";
import { type AppErrorCode } from "./appError.js";
import { InvariantViolation } from "./invariant.js";
import {
  confirmationId,
  StaleCompletion,
  operationId,
  requestedLocation,
  requestedPath,
  type IntentOutcome,
  type OperationToken,
  type ProviderEvent,
  type UserIntent,
  type WorktreeDisposition,
} from "./intents.js";
import { errorWire, errorWireAt, NamedFailure, withDetail } from "./failure.js";
import { pageIntent } from "../ipc/appShell.js";
import type { WorktreeWanted } from "./worktrees.js";
import { bothRead } from "./refusal.js";
import { THIS_MACHINE, machineOfHost } from "./machineId.js";

/** The person's Codex, started in the first Workspace. */
const createsCodex = (
  driver: Driver,
  how: Partial<Extract<UserIntent, { type: "create_agent" }>> = {},
) =>
  driver.dispatch({
    type: "create_agent",
    workspaceId: WS_A,
    profileId: agentProfileId("codex"),
    ...how,
  });

/** A window with one folder open: WS_A. */
function inProject(): Driver {
  const driver = new Driver();
  driver.openFolder("/dev/project");
  return driver;
}

const WS_A = workspaceId("550e8400-e29b-41d4-a716-446655440000");
const AG_A = agentId("550e8400-e29b-41d4-a716-4466554400a0");
const CONFIRM = confirmationId("550e8400-e29b-41d4-a716-4466554400c0");
/**
 * A test driver that plays the adapter's part: it collects the effects the
 * coordinator emits and hands back exactly the completion each one asked for.
 */
class Driver {
  readonly coordinator: AppCoordinator;
  /** What the next Workspaces and Agents are called; after these, WS_A and AG_A. */
  readonly workspaceIds: WorkspaceId[] = [];
  readonly agentIds: AgentId[] = [];
  private nextId = 0;

  constructor(model = scratchModel()) {
    this.coordinator = coordinatorFor(model, {
      workspaceId: () => this.workspaceIds.shift() ?? WS_A,
      agentId: () => this.agentIds.shift() ?? AG_A,
      confirmationId: () => CONFIRM,
    });
  }

  private freshId(): string {
    this.nextId += 1;
    return `550e8400-e29b-41d4-a716-${this.nextId.toString(16).padStart(12, "0")}`;
  }

  dispatch(intent: UserIntent): IntentOutcome {
    return this.coordinator.dispatchUser(intent, operationId(this.freshId()));
  }

  /** Every effect emitted since the last time this was called. */
  drainEffects(): Effect[] {
    return this.coordinator
      .take()
      .flatMap((event) => (event.kind === "effect" ? [event.effect] : []));
  }

  /** Every error emitted since the last drain, in order. */
  drainErrors(): NamedFailure[] {
    return this.coordinator
      .take()
      .flatMap((event) => (event.kind === "error" ? [event.error] : []));
  }

  /** Answer one effect with the completion the coordinator is waiting for. */
  answer(effect: Effect, inspection: CloseInspectionInputs = CLEAN_INSPECTION) {
    switch (effect.kind) {
      case "persist_state":
        return this.accept({ type: "state_persisted", token: effect.token });
      case "resolve_workspace_path":
        return this.accept({
          type: "workspace_path_resolved",
          token: effect.token,
          location: workspaceLocation(
            requestedAtPath(effect.location, effect.location.path),
          ),
        });
      case "resolve_agent_profile":
        return this.accept({
          type: "profile_resolution_completed",
          token: effect.token,
          workspaceId: effect.workspaceId,
          result: { kind: "resolved", profile: codex },
        });
      case "launch_agent":
        return this.accept({
          type: "agent_launch_completed",
          token: effect.token,
          agentId: effect.agentId,
          result: { kind: "started", profile: effect.profile },
        });
      case "inspect_workspace":
        return this.accept({
          type: "workspace_inspection_completed",
          token: effect.token,
          workspaceId: effect.workspaceId,
          inspection,
        });
      case "close_workspace":
        return this.accept({
          type: "workspace_close_completed",
          token: effect.token,
          workspaceId: effect.workspaceId,
          result: { kind: "closed" },
        });
      case "close_agent":
        return this.accept({
          type: "agent_close_completed",
          token: effect.token,
          agentId: effect.agentId,
          result: { kind: "closed" },
        });
      default:
        return undefined;
    }
  }

  accept(event: ProviderEvent): IntentOutcome {
    return this.coordinator.acceptProviderEvent(event);
  }

  /** Run every pending effect to completion, in order. */
  settle(inspection: CloseInspectionInputs = CLEAN_INSPECTION): void {
    for (let round = 0; round < 64; round += 1) {
      const effects = this.drainEffects();
      if (effects.length === 0) return;
      for (const effect of effects) {
        this.answer(effect, inspection);
      }
    }
    throw new Error("effects did not settle");
  }

  openFolder(path: string): void {
    this.dispatch({
      type: "open_folder",
      location: requestedLocation({ kind: "local", path }),
    });
    this.settle();
  }
}

/**
 * How a call was refused: the code a person is shown, or which of the two
 * refusals nobody is shown it was.
 */
function errorCode(
  run: () => unknown,
): AppErrorCode | "stale" | "invariant" | undefined {
  try {
    run();
  } catch (error) {
    if (error instanceof NamedFailure) return error.wire.code;
    if (error instanceof StaleCompletion) return "stale";
    if (error instanceof InvariantViolation) return "invariant";
    return undefined;
  }
  return undefined;
}

const rows = (driver: Driver) =>
  driver.coordinator.snapshot().workspaces.slice(1);

describe("dispatch", () => {
  it("answers a pure transition immediately and persists it", () => {
    const driver = new Driver();
    const outcome = driver.dispatch({ type: "resize_sidebar", width: 300 });
    expect(outcome.kind).toBe("updated");
    expect(driver.drainEffects().map((effect) => effect.kind)).toEqual([
      "persist_state",
    ]);
  });

  it("reports a transition that changed nothing as a noop", () => {
    const driver = new Driver();
    driver.dispatch({ type: "resize_sidebar", width: 300 });
    driver.settle();
    const outcome = driver.dispatch({ type: "resize_sidebar", width: 300 });
    expect(outcome.kind).toBe("noop");
  });

  it("refuses with its model's own refusal named", () => {
    const driver = new Driver();
    let refused: unknown;
    try {
      driver.dispatch({ type: "resize_sidebar", width: 1 });
    } catch (error) {
      refused = error;
    }
    // The model threw a `DomainError`; what leaves the coordinator is the
    // named failure `domainRefusal` makes of it, never the bare code.
    expect(refused).toBeInstanceOf(NamedFailure);
    expect((refused as NamedFailure).wire.code).toBe("invalid_intent");
  });
});

describe("opening a folder", () => {
  it("marks a folder the orchestrator's side added as managed, and only then", () => {
    const driver = new Driver();
    driver.workspaceIds.push(
      workspaceId("550e8400-e29b-41d4-a716-4466554400a1"),
      workspaceId("550e8400-e29b-41d4-a716-4466554400a2"),
    );
    const open = (path: string, managed?: true) => {
      driver.dispatch({
        type: "open_folder",
        location: requestedLocation({ kind: "local", path }),
        focus: "none",
        ...(managed === undefined ? {} : { managed }),
      });
      driver.settle();
    };
    open("/dev/mine");
    open("/dev/theirs", true);
    // A folder that was open already stays as it was.
    open("/dev/mine", true);
    const byRoot = Object.fromEntries(
      driver.coordinator
        .snapshot()
        .workspaces.map((workspace) => [workspace.root, workspace.managed]),
    );
    expect(byRoot).toEqual({
      [SCRATCH_PATH]: false,
      "/dev/mine": false,
      "/dev/theirs": true,
    });
  });

  it("draws and saves that the person opened a folder that was open and selected already", () => {
    const driver = inProject();
    const pinned = () =>
      driver.coordinator.snapshot().workspaces.find((one) => one.id === WS_A)
        ?.pinned;
    expect(pinned()).toBe(false);
    driver.dispatch({
      type: "open_folder",
      location: requestedLocation({ kind: "local", path: "/dev/project" }),
      byPerson: true,
    });
    const resolve = driver.drainEffects()[0];
    if (resolve === undefined) throw new Error("no effect");
    expect(driver.answer(resolve)?.kind).toBe("updated");
    expect(pinned()).toBe(true);
    expect(driver.drainEffects().map((effect) => effect.kind)).toEqual([
      "persist_state",
    ]);
  });

  it("lists a quiet open the person asked for (devhub --tell from their side) among their rows, and not the orchestrator's", () => {
    const driver = new Driver();
    driver.workspaceIds.push(
      workspaceId("550e8400-e29b-41d4-a716-4466554400b1"),
      workspaceId("550e8400-e29b-41d4-a716-4466554400b2"),
    );
    const open = (path: string, who: "person" | "orchestrator") => {
      driver.dispatch({
        type: "open_folder",
        location: requestedLocation({ kind: "local", path }),
        focus: "none",
        ...(who === "person" ? { byPerson: true } : { managed: true }),
      });
      driver.settle();
    };
    const selected = driver.coordinator.snapshot().selection;
    open("/dev/alpha", "person");
    open("/dev/member", "orchestrator");
    const snapshot = driver.coordinator.snapshot();
    // Nothing selected: the quiet open stays quiet.
    expect(snapshot.selection).toEqual(selected);
    const sides = sidebarWorkspaces(snapshot);
    expect(sides.rows.map((one) => one.root)).toEqual(["/dev/alpha"]);
    expect(sides.managed.map((one) => one.root)).toEqual(["/dev/member"]);
  });

  it("resolves the folder and adds the workspace", () => {
    const driver = new Driver();
    const outcome = driver.dispatch({
      type: "open_folder",
      location: requestedLocation({ kind: "local", path: "/dev/project" }),
    });
    expect(outcome.kind).toBe("deferred");
    driver.settle();
    const snapshot = driver.coordinator.snapshot();
    expect(snapshot.workspaces.map((workspace) => workspace.root)).toEqual([
      SCRATCH_PATH,
      "/dev/project",
    ]);
  });

  /**
   * Opening a folder is choosing it, whether or not it was open already.
   *
   * Only the second half used to be true in here. A new folder was added and
   * left unselected, and what put the person in it was its workbench
   * reporting its own folder back as a second `open_folder` — which found the
   * Workspace that now existed and selected that. When a workbench DevHub
   * builds stopped reporting itself (so that midnight's Scratch would not
   * pull anybody off what they were in), `Cmd+Q F` stopped arriving anywhere.
   */
  it("selects a folder it has just added, as it selects one that was open", () => {
    const driver = inProject();
    expect(driver.coordinator.snapshot().selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
  });

  it("selects the existing workspace when the same folder is opened again", () => {
    const driver = inProject();
    driver.dispatch({
      type: "select_context",
      context: {
        kind: "workspace",
        workspaceId: driver.coordinator.model.scratchWorkspaceId,
      },
    });
    driver.settle();
    driver.openFolder("/dev/project");
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(2);
    expect(driver.coordinator.snapshot().selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
  });
});

/**
 * Back and Forward over the ways of going somewhere the coordinator carries:
 * an explicit one (`Cmd+Q F`'s picker, a click on a Sidebar row, the command
 * line's `focus`) is a place at once; a selection passing through is not.
 */
describe("explicit destinations, for Back and Forward", () => {
  const PROJECT = { kind: "workspace", workspaceId: WS_A } as const;
  const scratch = (driver: Driver) =>
    ({
      kind: "workspace",
      workspaceId: driver.coordinator.model.scratchWorkspaceId,
    }) as const;
  const select = (
    driver: Driver,
    context: NavigationContext,
    reason?: "explicit",
  ) => {
    driver.dispatch({
      type: "select_context",
      context,
      ...(reason === undefined ? {} : { reason }),
    });
    driver.settle();
  };
  const openExplicitly = (driver: Driver, path: string) => {
    driver.dispatch({
      type: "open_folder",
      location: requestedLocation({ kind: "local", path }),
      reason: "explicit",
    });
    driver.settle();
  };
  const back = (driver: Driver) => {
    driver.dispatch({ type: "navigate_history", direction: "back" });
    driver.settle();
    return driver.coordinator.snapshot().selection.context;
  };

  it("records a folder opened on purpose (Cmd+Q F) the moment it is selected", () => {
    const driver = new Driver();
    openExplicitly(driver, "/dev/project");
    select(driver, scratch(driver));
    expect(back(driver)).toEqual(PROJECT);
    expect(back(driver)).toEqual(scratch(driver));
  });

  it("records one that was open already, opened on purpose again", () => {
    const driver = inProject();
    select(driver, scratch(driver));
    openExplicitly(driver, "/dev/project");
    select(driver, scratch(driver));
    expect(back(driver)).toEqual(PROJECT);
  });

  it("records nothing for an open that did not say so", () => {
    const driver = inProject();
    select(driver, scratch(driver));
    expect(driver.coordinator.snapshot().history.canGoBack).toBe(false);
  });

  it("records a selection that says it is explicit, and not one passing through", () => {
    const driver = inProject();
    select(driver, scratch(driver));
    // Passing through (`Cmd+Q N`/`P`): no entry, so nowhere behind Scratch.
    select(driver, PROJECT);
    select(driver, scratch(driver));
    expect(driver.coordinator.snapshot().history.canGoBack).toBe(false);
    // A click on its row: an entry.
    select(driver, PROJECT, "explicit");
    select(driver, scratch(driver));
    expect(back(driver)).toEqual(PROJECT);
  });
});

describe("opening a folder on another machine", () => {
  // An ssh open used to skip resolution and become a Workspace with the path
  // as typed. On a host whose `$HOME` is a symlink — `/home/x` canonically
  // `/volume1/home/x` — that root is not the folder's own name there, and
  // every tmux session DevHub tried to create on the host was refused as a
  // conflict: no Agent could start, and no workspace terminal either.
  it("resolves the path on the machine it is on, host and all", () => {
    const driver = new Driver();
    driver.dispatch({
      type: "open_folder",
      location: requestedLocation({
        kind: "ssh",
        host: "build.example.com",
        path: "/srv/api",
      }),
    });
    const effects = driver.drainEffects();
    expect(effects.map((effect) => effect.kind)).toEqual([
      "resolve_workspace_path",
    ]);
    const [effect] = effects;
    if (effect?.kind !== "resolve_workspace_path") {
      throw new Error("unexpected");
    }
    // The machine travels with the path, so the adapter asks that host rather
    // than this Mac about a folder this Mac has never had.
    expect(effect.location).toEqual({
      kind: "ssh",
      host: "build.example.com",
      path: "/srv/api",
    });
  });

  it("adds it as a Workspace like any other, and keeps the machine", () => {
    const driver = new Driver();
    driver.dispatch({
      type: "open_folder",
      location: requestedLocation({
        kind: "ssh",
        host: "build.example.com",
        path: "/srv/api",
      }),
    });
    driver.settle();
    const [, workspace] = driver.coordinator.snapshot().workspaces;
    expect(workspace?.location).toEqual({
      kind: "ssh",
      host: "build.example.com",
      path: "/srv/api",
    });
    expect(workspace?.key).toBe("ssh://build.example.com/srv/api");
    // An Agent is a process and a process runs where the folder is — which is
    // now a machine DevHub has a runtime for either way, so the row offers one.
    expect(workspace?.canCreateAgent).toBe(true);
  });

  it("keeps a second machine's identical path as a second Workspace", () => {
    // The identity of a place is the machine and the path together. Keyed on
    // the path, the second open would have selected the first row instead of
    // adding one.
    const driver = new Driver();
    driver.workspaceIds.push(
      WS_A,
      workspaceId("550e8400-e29b-41d4-a716-4466554400b1"),
    );
    for (const host of ["build.example.com", "staging.example.com"]) {
      driver.dispatch({
        type: "open_folder",
        location: requestedLocation({ kind: "ssh", host, path: "/srv/api" }),
      });
      driver.settle();
    }
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(3);
  });
});

describe("a Workspace on another machine, from the ask until it is open", () => {
  const SSH = requestedLocation({
    kind: "ssh",
    host: "build.example.com",
    path: "/srv/api",
  });
  const WS_B = workspaceId("550e8400-e29b-41d4-a716-4466554400b1");
  const asked = (
    driver: Driver,
    more: Partial<Extract<UserIntent, { type: "open_folder" }>> = {},
  ) => {
    const outcome = driver.dispatch({
      type: "open_folder",
      location: SSH,
      ...more,
    });
    const effect = driver
      .drainEffects()
      .find((one) => one.kind === "resolve_workspace_path");
    return { outcome, effect };
  };
  /** An Agent asked for there: its profile is the settings', known at once. */
  const agentIn = (driver: Driver, workspaceId: WorkspaceId) => {
    driver.dispatch({
      type: "create_agent",
      workspaceId,
      profileId: agentProfileId("codex"),
    });
    const profile = driver
      .drainEffects()
      .find((one) => one.kind === "resolve_agent_profile");
    if (profile === undefined) throw new Error("no profile asked for");
    driver.answer(profile);
  };
  const refused = (driver: Driver, effect: Effect | undefined) => {
    if (effect?.kind !== "resolve_workspace_path") throw new Error("no effect");
    try {
      driver.accept({
        type: "workspace_path_unresolved",
        token: effect.token,
        failure: withDetail(
          errorWireAt("workspace_unavailable"),
          "/srv/app was not opened: no such folder",
        ),
        reason: "no such folder",
      });
    } catch (error) {
      return errorWire(error);
    }
    throw new Error("it was not refused");
  };

  it("has its row, selected, before anything answers, and is not open", () => {
    const driver = new Driver();
    const { outcome, effect } = asked(driver, { byPerson: true });
    expect(outcome.kind).toBe("deferred");
    expect(rows(driver)).toMatchObject([
      { id: WS_A, state: { kind: "under_way" }, pinned: true },
    ]);
    expect(driver.coordinator.snapshot().selection.context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
    // Nothing that runs in a folder finds one here.
    expect(driver.coordinator.model.workspaces).toHaveLength(1);
    if (effect === undefined) throw new Error("no effect");
    expect(driver.answer(effect)).toMatchObject({
      kind: "updated",
      workspaceId: WS_A,
    });
    expect(rows(driver)).toMatchObject([{ state: { kind: "available" } }]);
    expect(driver.coordinator.model.workspaces).toHaveLength(2);
  });

  it("asked for again while it opens is that one, and nothing more is asked of the machine", () => {
    const driver = new Driver();
    asked(driver);
    const again = asked(driver);
    expect(again.outcome).toMatchObject({ kind: "noop", workspaceId: WS_A });
    expect(again.effect).toBeUndefined();
    expect(rows(driver)).toHaveLength(1);
  });

  it("stays with its reason when the person asked, and opens when tried again", () => {
    const driver = new Driver();
    const { effect } = asked(driver);
    // Whoever waits is refused, and it is said on the row already.
    expect(refused(driver, effect)).toMatchObject({
      code: "workspace_unavailable",
      detail: "no such folder",
      reported: true,
    });
    expect(rows(driver)).toMatchObject([
      { state: { kind: "failed", detail: "no such folder" } },
    ]);
    driver.dispatch({ type: "retry_workspace", workspaceId: WS_A });
    expect(rows(driver)).toMatchObject([{ state: { kind: "under_way" } }]);
    driver.settle();
    expect(rows(driver)).toMatchObject([{ state: { kind: "available" } }]);
  });

  it("goes when a program asked for it, which is told why", () => {
    const driver = new Driver();
    const { effect } = asked(driver, { focus: "none" });
    expect(rows(driver)).toHaveLength(1);
    expect(refused(driver, effect).reported).not.toBe(true);
    expect(rows(driver)).toEqual([]);
  });

  it("closes at once with nothing asked, and ends what was under way", () => {
    const driver = new Driver();
    const { effect } = asked(driver);
    if (effect?.kind !== "resolve_workspace_path") throw new Error("no effect");
    agentIn(driver, WS_A);
    expect(
      driver.dispatch({
        type: "request_close_workspace",
        workspaceId: WS_A,
        worktree: "keep",
      }).kind,
    ).toBe("updated");
    expect(rows(driver)).toEqual([]);
    expect(driver.drainEffects()).toContainEqual({
      kind: "leave_opening",
      agentIds: [AG_A],
      resolving: effect.token,
    });
    expect(refused(driver, effect)).toMatchObject({
      code: "request_refused",
      reported: true,
    });
  });

  it("has an Agent at once, which starts in it once it is open", () => {
    const driver = new Driver();
    const { effect } = asked(driver);
    agentIn(driver, WS_A);
    expect(rows(driver)).toMatchObject([
      { agents: [{ id: AG_A, launch: { kind: "under_way" } }] },
    ]);
    if (effect === undefined) throw new Error("no effect");
    driver.answer(effect);
    driver.settle();
    expect(rows(driver)[0]?.agents[0]?.launch).toBeUndefined();
  });

  it("is the Workspace that has the folder already, with its Agents, when it is asked for by another name", () => {
    const driver = new Driver();
    driver.workspaceIds.push(WS_A, WS_B);
    const first = asked(driver);
    if (first.effect === undefined) throw new Error("no effect");
    driver.answer(first.effect);
    driver.settle();
    const { effect } = asked(driver, {
      location: requestedLocation({
        kind: "ssh",
        host: "build.example.com",
        path: "/srv/link",
      }),
    });
    agentIn(driver, WS_B);
    if (effect?.kind !== "resolve_workspace_path") throw new Error("no effect");
    expect(
      driver.accept({
        type: "workspace_path_resolved",
        token: effect.token,
        location: workspaceLocation(SSH),
      }),
    ).toMatchObject({ kind: "updated", workspaceId: WS_A });
    driver.settle();
    expect(rows(driver)).toMatchObject([{ id: WS_A, agents: [{ id: AG_A }] }]);
    expect(rows(driver)[0]?.agents[0]?.launch).toBeUndefined();
    expect(driver.coordinator.snapshot().selection.context).toEqual({
      kind: "agent",
      agentId: AG_A,
    });
  });
});

describe("a Workspace whose worktree is made first", () => {
  const LOCATION = requestedLocation({
    kind: "local",
    path: "/dev/project_topic",
  });
  const TOPIC: WorktreeWanted = {
    clone: "/dev/project",
    work: { kind: "branch" },
    branch: "topic",
  };
  const asked = (
    driver: Driver,
    worktree = TOPIC,
    more: Partial<Extract<UserIntent, { type: "open_folder" }>> = {},
  ) => {
    driver.dispatch({
      type: "open_folder",
      location: LOCATION,
      worktree,
      ...more,
    });
    return driver
      .drainEffects()
      .find((one) => one.kind === "resolve_workspace_path");
  };

  it("has its row where it is expected, and says how far the worktree is", () => {
    const driver = new Driver();
    const effect = asked(driver);
    expect(effect).toMatchObject({ location: LOCATION, worktree: TOPIC });
    expect(rows(driver)).toMatchObject([
      { root: "/dev/project_topic", state: { kind: "under_way" } },
    ]);
    const say = (step?: "waiting_for_git") =>
      driver.dispatch({
        type: "workspace_opening_step",
        workspaceId: WS_A,
        ...(step === undefined ? {} : { step }),
      });
    say("waiting_for_git");
    expect(rows(driver)[0]?.state).toEqual({
      kind: "under_way",
      step: "waiting_for_git",
    });
    say();
    expect(rows(driver)[0]?.state).toEqual({ kind: "under_way" });
    // Nothing of that is written down.
    expect(driver.drainEffects()).toEqual([]);
    if (effect === undefined) throw new Error("no effect");
    driver.answer(effect);
    // A step that comes late moves nothing.
    expect(say("waiting_for_git").kind).toBe("noop");
    expect(rows(driver)[0]?.state).toEqual({ kind: "available" });
  });

  it("asks for the same worktree when it is tried again", () => {
    const driver = new Driver();
    const effect = asked(driver);
    if (effect?.kind !== "resolve_workspace_path") throw new Error("no effect");
    expect(() =>
      driver.accept({
        type: "workspace_path_unresolved",
        token: effect.token,
        failure: errorWireAt("workspace_unavailable"),
        reason: "not now",
      }),
    ).toThrow(NamedFailure);
    driver.drainEffects();
    driver.dispatch({ type: "retry_workspace", workspaceId: WS_A });
    expect(rows(driver)[0]?.state).toEqual({ kind: "under_way" });
    expect(driver.drainEffects()).toContainEqual(
      expect.objectContaining({
        kind: "resolve_workspace_path",
        worktree: TOPIC,
      }),
    );
  });

  it("asked for by a program takes no focus, has git's own time, and goes when it is refused, in git's words to who asked", () => {
    const driver = new Driver();
    const { selection } = driver.coordinator.snapshot();
    const effect = asked(driver, TOPIC, { focus: "none", managed: true });
    if (effect?.kind !== "resolve_workspace_path") throw new Error("no effect");
    expect(rows(driver)).toMatchObject([
      { root: "/dev/project_topic", state: { kind: "under_way" } },
    ]);
    expect(driver.coordinator.snapshot().selection).toEqual(selection);
    expect(driver.coordinator.hasOwnTime(effect.token.operationId)).toBe(true);
    const failure = withDetail(
      errorWireAt("git_fetch_failed"),
      "the fetch failed",
    );
    let refusal: unknown;
    try {
      driver.accept({
        type: "workspace_path_unresolved",
        token: effect.token,
        failure,
        reason: "the fetch failed",
        askerSays: true,
      });
    } catch (error) {
      refusal = error;
    }
    expect(errorWire(refusal)).toEqual(failure);
    expect(rows(driver)).toEqual([]);
  });

  it("is git's to say when a Workspace is open on that folder, or being opened for another branch", () => {
    const driver = new Driver();
    driver.openFolder("/dev/project_topic");
    const effect = asked(driver);
    expect(effect).toMatchObject({ worktree: TOPIC });
    expect(rows(driver)).toMatchObject([{ state: { kind: "available" } }]);
    // With no row to say how it goes, it still has git's time.
    if (effect?.kind !== "resolve_workspace_path") throw new Error("no effect");
    expect(driver.coordinator.hasOwnTime(effect.token.operationId)).toBe(true);

    const other = new Driver();
    asked(other);
    expect(asked(other, { ...TOPIC, branch: "topic-2" })).toMatchObject({
      worktree: { branch: "topic-2" },
    });
    expect(rows(other)).toHaveLength(1);
    // The same one asked for twice is asked for once.
    expect(asked(other)).toBeUndefined();
  });
});

describe("tokens", () => {
  it("rejects a completion for a superseded generation", () => {
    const driver = new Driver();
    driver.dispatch({
      type: "open_folder",
      location: requestedLocation({ kind: "local", path: "/dev/project" }),
    });
    const [effect] = driver.drainEffects();
    if (effect.kind !== "resolve_workspace_path") throw new Error("unexpected");
    const stale: OperationToken = {
      operationId: effect.token.operationId,
      generation: effect.token.generation + 1,
    };
    expect(
      errorCode(() =>
        driver.accept({
          type: "workspace_path_resolved",
          token: stale,
          location: workspaceLocation({
            kind: "local",
            path: "/dev/project",
          }),
        }),
      ),
    ).toBe("stale");
  });

  it("says where a Workspace's folder went, once the person located it", () => {
    const driver = new Driver();
    driver.dispatch({
      type: "open_folder",
      location: requestedLocation({ kind: "local", path: "/dev/project" }),
    });
    driver.settle();
    const id = driver.coordinator
      .snapshot()
      .workspaces.find(({ location }) => location.path === "/dev/project")!.id;
    driver.dispatch({
      type: "workspace_root_unreadable",
      workspaceId: id,
      reason: "root_missing",
    });
    driver.dispatch({
      type: "locate_workspace",
      workspaceId: id,
      path: requestedPath("/dev/moved"),
    });
    for (const effect of driver.drainEffects()) driver.answer(effect);
    expect(driver.drainEffects()).toContainEqual({
      kind: "workspace_moved",
      from: workspaceLocation({ kind: "local", path: "/dev/project" }),
      to: workspaceLocation({ kind: "local", path: "/dev/moved" }),
    });
  });

  it("rejects a completion for an operation nobody started", () => {
    const driver = new Driver();
    expect(
      errorCode(() =>
        driver.accept({
          type: "state_persisted",
          token: {
            operationId: operationId("550e8400-e29b-41d4-a716-4466554400ff"),
            generation: 1,
          },
        }),
      ),
    ).toBe("invariant");
  });
});

/** The close request every test sends; a plain Workspace keeps its folder. */
function closeIntent(
  worktree: WorktreeDisposition = "keep",
  byPerson?: true,
): UserIntent {
  return {
    type: "request_close_workspace",
    workspaceId: WS_A,
    worktree,
    ...(byPerson === undefined ? {} : { byPerson }),
  };
}

/**
 * A driver that has opened a workspace and asked to close it, stopped at the
 * `close_workspace` effect — that is, with every question answered and no step
 * yet run.
 */
function atTheFirstStep(): {
  driver: Driver;
  effect: Extract<Effect, { kind: "close_workspace" }>;
} {
  const driver = inProject();
  driver.dispatch(closeIntent());
  const inspect = driver.drainEffects()[0];
  if (inspect.kind !== "inspect_workspace") throw new Error("unexpected");
  driver.answer(inspect);
  const effect = driver.drainEffects()[0];
  if (effect?.kind !== "close_workspace") throw new Error("unexpected");
  return { driver, effect };
}

describe("closing a workspace", () => {
  it("only lets go of the person's reference while the orchestrator holds it too", () => {
    const driver = inProject();
    const model = driver.coordinator.model;
    const held = model.workspace(WS_A)!;
    held.setManaged(true);
    held.setPinned(true);
    driver.dispatch(closeIntent("keep", true));
    expect(driver.drainEffects().map((effect) => effect.kind)).not.toContain(
      "inspect_workspace",
    );
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(2);
    expect(held.pinned).toBe(false);
    expect(held.managed).toBe(true);
    // Nobody holds it now: a second close closes it.
    held.setManaged(false);
    driver.dispatch(closeIntent("keep", true));
    expect(driver.drainEffects()[0]?.kind).toBe("inspect_workspace");
  });

  it("closes a Workspace both hold when the close is not the person's in the window", () => {
    // `devhub --tell workspace close` and the orchestrator's auto-close
    // close it, as they always have: they are not the person letting go.
    const driver = inProject();
    const held = driver.coordinator.model.workspace(WS_A)!;
    held.setManaged(true);
    held.setPinned(true);
    driver.dispatch(closeIntent());
    expect(driver.drainEffects()[0]?.kind).toBe("inspect_workspace");
    expect(held.pinned).toBe(true);
  });

  it("closes without a confirmation when nothing is busy", () => {
    const driver = inProject();
    driver.dispatch(closeIntent());
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(1);
  });

  it("asks everything before it does anything", () => {
    // The whole of rule one. Between the request and the answer there is
    // exactly one effect — the question — and no step has run.
    const driver = inProject();
    driver.dispatch(closeIntent());
    expect(driver.drainEffects().map((effect) => effect.kind)).toEqual([
      "inspect_workspace",
    ]);
  });

  it("runs the steps as one act, not one save at a time", () => {
    // A close used to be four effects with a save between each, and the file
    // it wrote between them was a midpoint somebody could resume from. There
    // is one effect now, and the only save is the one that makes the close
    // final.
    const { driver, effect } = atTheFirstStep();
    expect(driver.drainEffects()).toHaveLength(0);
    driver.answer(effect);
    expect(driver.drainEffects().map((one) => one.kind)).toEqual([
      "persist_state",
    ]);
  });

  it("carries the answer about the folder into the close", () => {
    // The folder question is asked before the close is requested, so what
    // reaches the environment is the decision, not a question to raise.
    const driver = inProject();
    driver.dispatch(closeIntent("remove-anyway"));
    driver.answer(driver.drainEffects()[0]);
    const effect = driver.drainEffects()[0];
    if (effect?.kind !== "close_workspace") throw new Error("unexpected");
    expect(effect.worktree).toBe("remove-anyway");
    expect(effect.looseCommits).toEqual({ kind: "clean" });
  });

  it("asks about commits no branch has before a clean worktree goes, and carries what the answer was given to", () => {
    const driver = inProject();
    driver.dispatch(closeIntent("remove"));
    const inspect = driver.drainEffects()[0];
    if (inspect.kind !== "inspect_workspace") throw new Error("unexpected");
    // What goes with the folder is read for what is done with it.
    expect(inspect.worktree).toBe("remove");
    const required = driver.accept({
      type: "workspace_inspection_completed",
      token: inspect.token,
      workspaceId: WS_A,
      inspection: { ...CLEAN_INSPECTION, looseCommits: busy(2) },
    });
    expect(required?.kind).toBe("confirmation_required");
    expect(driver.drainEffects()).toHaveLength(0);

    driver.dispatch({
      type: "confirm_close_workspace",
      confirmationId: CONFIRM,
    });
    const close = driver.drainEffects()[0];
    if (close?.kind !== "close_workspace") throw new Error("unexpected");
    expect(close.looseCommits).toEqual({ kind: "busy", count: 2 });
    expect(close.save).toBe(false);
  });

  it("asks for confirmation when a resource is busy, then closes on confirm", () => {
    const driver = inProject();
    driver.dispatch(closeIntent());

    const inspect = driver.drainEffects()[0];
    if (inspect.kind !== "inspect_workspace") throw new Error("unexpected");
    const required = driver.accept({
      type: "workspace_inspection_completed",
      token: inspect.token,
      workspaceId: WS_A,
      inspection: {
        ...CLEAN_INSPECTION,
        unsavedEditors: unsavedEditors(["main.ts"]),
      },
    });
    expect(required.kind).toBe("confirmation_required");
    if (required.kind !== "confirmation_required") return;
    expect(required.purpose.kind).toBe("workspace_close");
    // The question is on screen and nothing has been closed.
    expect(driver.drainEffects()).toHaveLength(0);

    driver.dispatch({
      type: "confirm_close_workspace",
      confirmationId: CONFIRM,
    });
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(1);
  });

  it("refuses a confirmed close, stopping nothing, once the Workspace is the Orchestrator's", () => {
    const driver = inProject();
    driver.dispatch(closeIntent());
    const inspect = driver.drainEffects()[0];
    if (inspect?.kind !== "inspect_workspace") throw new Error("unexpected");
    driver.accept({
      type: "workspace_inspection_completed",
      token: inspect.token,
      workspaceId: WS_A,
      inspection: {
        ...CLEAN_INSPECTION,
        unsavedEditors: unsavedEditors(["main.ts"]),
      },
    });
    const { root } = driver.coordinator.model.workspace(WS_A)!;
    driver.dispatch({ type: "orchestrator_root_resolved", root });
    driver.drainEffects();
    expect(() =>
      driver.dispatch({
        type: "confirm_close_workspace",
        confirmationId: CONFIRM,
      }),
    ).toThrow(NamedFailure);
    expect(driver.drainEffects()).toEqual([]);
  });

  for (const worktree of ["remove", "remove-anyway"] as const) {
    it(`asks about unsaved editors before a "${worktree}" close touches the worktree`, () => {
      // A clean worktree is removed without a question of its own, and a
      // dirty one has had its three-way sheet answered; either way, the
      // unsaved editors are still asked about, and nothing — the worktree
      // above all — is acted on until that is answered.
      const driver = inProject();
      driver.dispatch(closeIntent(worktree));
      const inspect = driver.drainEffects()[0];
      if (inspect.kind !== "inspect_workspace") throw new Error("unexpected");
      const required = driver.accept({
        type: "workspace_inspection_completed",
        token: inspect.token,
        workspaceId: WS_A,
        inspection: {
          ...CLEAN_INSPECTION,
          unsavedEditors: unsavedEditors(["Untitled-1"]),
        },
      });
      expect(required?.kind).toBe("confirmation_required");
      // Cancel is this question never being answered: no step has run.
      expect(driver.drainEffects()).toHaveLength(0);
      expect(driver.coordinator.snapshot().workspaces).toHaveLength(2);

      driver.dispatch({
        type: "confirm_close_workspace",
        confirmationId: CONFIRM,
      });
      const close = driver.drainEffects()[0];
      if (close?.kind !== "close_workspace") throw new Error("unexpected");
      expect(close.worktree).toBe(worktree);
    });
  }

  for (const worktree of ["keep", "remove", "remove-anyway"] as const) {
    it(`tells the question that the close will "${worktree}" the worktree`, () => {
      const driver = inProject();
      driver.dispatch(closeIntent(worktree));
      const inspect = driver.drainEffects()[0];
      if (inspect.kind !== "inspect_workspace") throw new Error("unexpected");
      const required = driver.accept({
        type: "workspace_inspection_completed",
        token: inspect.token,
        workspaceId: WS_A,
        inspection: {
          ...CLEAN_INSPECTION,
          unsavedEditors: unsavedEditors(["Untitled-1"]),
        },
      });
      if (required?.kind !== "confirmation_required") {
        throw new Error("unexpected");
      }
      if (required.purpose.kind !== "workspace_close") {
        throw new Error("unexpected");
      }
      expect(required.purpose.worktree).toBe(worktree);
    });
  }

  it("says a close is under way from the request until it is decided or done", () => {
    const driver = inProject();
    expect(driver.coordinator.closeUnderway(WS_A)).toBe(false);
    driver.dispatch(closeIntent());
    // Being inspected.
    expect(driver.coordinator.closeUnderway(WS_A)).toBe(true);
    const inspect = driver.drainEffects()[0];
    if (inspect.kind !== "inspect_workspace") throw new Error("unexpected");
    driver.accept({
      type: "workspace_inspection_completed",
      token: inspect.token,
      workspaceId: WS_A,
      inspection: { ...CLEAN_INSPECTION, agents: busy(1) },
    });
    // The question is the person's now: nothing is under way until they answer.
    expect(driver.coordinator.closeUnderway(WS_A)).toBe(false);
    driver.dispatch({
      type: "confirm_close_workspace",
      confirmationId: CONFIRM,
    });
    expect(driver.coordinator.closeUnderway(WS_A)).toBe(true);
    driver.settle();
    expect(driver.coordinator.closeUnderway(WS_A)).toBe(false);
  });

  it("changes nothing when the question is left unanswered", () => {
    const driver = inProject();
    driver.dispatch(closeIntent());
    const inspect = driver.drainEffects()[0];
    if (inspect.kind !== "inspect_workspace") throw new Error("unexpected");
    driver.accept({
      type: "workspace_inspection_completed",
      token: inspect.token,
      workspaceId: WS_A,
      inspection: { ...CLEAN_INSPECTION, agents: busy(1) },
    });
    // Cancel is the sheet closing itself: the confirmation is simply never
    // answered. The Workspace is exactly where it was, and no step has run.
    expect(driver.drainEffects()).toHaveLength(0);
    const workspace = driver.coordinator.snapshot().workspaces[1];
    expect(workspace).toBeDefined();
    expect(workspace.close).toEqual({ kind: "idle" });
  });

  it("closes a workspace whose Agents are all idle, and stops them with it", () => {
    // What the inspection reports is `agentsInspection`'s answer, and idle
    // Agents are not a reason to ask anything. Nothing is asked, and the
    // close takes them with it.
    const driver = inProject();
    createsCodex(driver);
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(1);

    driver.dispatch(closeIntent());
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(1);
  });

  it("closes a workspace whose Agent was killed from outside", () => {
    // The Agents step reports success because its session is already gone —
    // which is the state it was trying to reach. The row, and the Agent on
    // it, go with the close: "already gone" is not a reason to stop.
    const driver = inProject();
    createsCodex(driver);
    driver.settle();
    driver.dispatch(closeIntent());
    driver.answer(driver.drainEffects()[0]);
    const close = driver.drainEffects()[0];
    if (close?.kind !== "close_workspace") throw new Error("unexpected");
    driver.accept({
      type: "workspace_close_completed",
      token: close.token,
      workspaceId: WS_A,
      result: { kind: "closed" },
    });
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(1);
  });

  it("refuses a second close while one is running", () => {
    const { driver } = atTheFirstStep();
    expect(errorCode(() => driver.dispatch(closeIntent()))).toBe(
      "workspace_closing",
    );
  });

  it("names the step and the cause when one fails, and keeps the row", () => {
    const { driver, effect } = atTheFirstStep();
    driver.drainErrors();
    driver.accept({
      type: "workspace_close_completed",
      token: effect.token,
      workspaceId: WS_A,
      result: {
        kind: "failed",
        step: "agents",
        diagnostic: "close_agents_unknown",
      },
    });

    const workspace = driver.coordinator.snapshot().workspaces[1];
    expect(workspace).toBeDefined();
    expect(workspace.close).toEqual({
      kind: "failed",
      step: "agents",
      diagnostic: "close_agents_unknown",
    });
    // Open, not a third state: the folder is there and the Workspace is in
    // the list. Only the close has anything to say.
    expect(workspace.state).toEqual({ kind: "available" });
    // Not a port that would not answer. It used to be raised as one, and the
    // page drew "the native app shell is unavailable" over a workspace whose
    // agents simply could not be confirmed stopped.
    const errors = driver.drainErrors();
    expect(errors).toHaveLength(1);
    expect(errors[0].wire.code).toBe("workspace_close_failed");
    // The notice alone says which step and why.
    expect(errors[0].wire.detail).toBe(
      "エージェントを閉じる途中で閉じる処理が止まりました。エージェントの状態を確認できませんでした。",
    );
  });

  it("succeeds on the next attempt once the cause is gone", () => {
    // Nothing is resumed and nothing is remembered: the same close runs the
    // same steps, and the ones that finished last time find themselves done.
    const { driver, effect } = atTheFirstStep();
    driver.accept({
      type: "workspace_close_completed",
      token: effect.token,
      workspaceId: WS_A,
      result: {
        kind: "failed",
        step: "terminal",
        diagnostic: "close_terminal_unknown",
      },
    });
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(2);

    driver.dispatch(closeIntent());
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(1);
  });

  it("clears a previous failure when the next close starts", () => {
    const { driver, effect } = atTheFirstStep();
    driver.accept({
      type: "workspace_close_completed",
      token: effect.token,
      workspaceId: WS_A,
      result: {
        kind: "failed",
        step: "worktree",
        diagnostic: "cleanup_failed",
      },
    });
    driver.settle();
    driver.dispatch(closeIntent());
    driver.answer(driver.drainEffects()[0]);
    expect(driver.coordinator.snapshot().workspaces[1].close).toEqual({
      kind: "running",
    });
  });

  it("refuses a confirmation that was never issued", () => {
    const driver = new Driver();
    expect(
      errorCode(() =>
        driver.dispatch({
          type: "confirm_close_workspace",
          confirmationId: CONFIRM,
        }),
      ),
    ).toBe("invalid_intent");
  });
});

describe("launching an agent", () => {
  it("resolves the profile, launches, and selects the Agent", () => {
    const driver = inProject();
    createsCodex(driver);
    driver.settle();
    const snapshot = driver.coordinator.snapshot();
    expect(snapshot.workspaces[1].agents.map((agent) => agent.id)).toEqual([
      AG_A,
    ]);
    expect(snapshot.selection).toEqual({
      context: { kind: "agent", agentId: AG_A },
    });
  });

  it("has the Agent from the ask, under the name its start gave it", () => {
    const driver = inProject();
    createsCodex(driver, { name: "API 500 investigation" });
    driver.answer(driver.drainEffects()[0]);
    // Its launch has not been answered, and its row and its pane are there.
    const agent = driver.coordinator.snapshot().workspaces[1].agents[0];
    expect(agent?.name).toBe("API 500 investigation");
    expect(agent?.named).toBe(true);
    expect(driver.coordinator.snapshot().selection).toEqual({
      context: { kind: "agent", agentId: AG_A },
    });
  });

  it("adds an Agent with its own pairs from its first moment", () => {
    const driver = inProject();
    createsCodex(driver, { focus: "none", meta: { purpose: "delivery" } });
    driver.answer(driver.drainEffects()[0]);
    driver.answer(driver.drainEffects()[0]);
    const workspace = driver.coordinator.snapshot().workspaces[1];
    expect(workspace?.agents[0]?.meta).toEqual({ purpose: "delivery" });
    // One of DevHub's own from the start: it never had a tab.
    expect(workspace?.terminalLayout).toBeUndefined();
  });

  /** An Agent asked for in WS_A, up to its launch. */
  function launching(focus?: "none") {
    const driver = inProject();
    createsCodex(driver, { ...(focus === undefined ? {} : { focus }) });
    driver.answer(driver.drainEffects()[0]);
    const launch = driver.drainEffects()[0];
    if (launch?.kind !== "launch_agent") throw new Error("unexpected");
    return {
      driver,
      launch,
      agent: () => driver.coordinator.snapshot().workspaces[1].agents[0],
    };
  }

  it("says which step its launch is at, and nothing of it once it has started", () => {
    const { driver, launch, agent } = launching();
    const id = launch.token.operationId;
    expect(driver.coordinator.agentOf(id)).toBe(AG_A);
    expect(agent()?.launch).toEqual({
      kind: "under_way",
      step: "starting",
      blank: true,
    });
    driver.dispatch({
      type: "agent_launch_step",
      agentId: AG_A,
      step: "connecting",
    });
    expect(agent()?.launch).toEqual({
      kind: "under_way",
      step: "connecting",
      blank: true,
    });
    driver.answer(launch);
    expect(driver.coordinator.agentOf(id)).toBeUndefined();
    expect(agent()?.launch).toBeUndefined();
  });

  it("keeps an Agent the person asked for when its launch fails, saying why", () => {
    const { driver, launch, agent } = launching();
    let refusal: unknown;
    try {
      driver.accept({
        type: "agent_launch_completed",
        token: launch.token,
        agentId: AG_A,
        result: {
          kind: "failed",
          code: "agent_runtime_unavailable",
          reason: bothRead("tmux did not start."),
        },
      });
    } catch (error) {
      refusal = error;
    }
    expect(agent()?.launch).toEqual({ kind: "failed" });
    expect(agent()?.failure).toMatchObject({
      code: "agent_runtime_unavailable",
      reason: bothRead("tmux did not start."),
    });
    // Whoever asked is refused all the same, and it is said already.
    expect(errorWire(refusal)).toMatchObject({
      code: "agent_runtime_unavailable",
      reported: true,
    });
    // It did not run: there is nothing of it to end.
    expect(
      driver.drainEffects().filter((one) => one.kind === "close_agent"),
    ).toEqual([]);
  });

  it("launches one that failed again, on its profile as it is now, and once", () => {
    const { driver, launch, agent } = launching();
    const retry = { type: "retry_agent_launch", agentId: AG_A } as const;
    // Under way: there is nothing to try again.
    expect(driver.dispatch(retry).kind).toBe("noop");
    expect(() =>
      driver.accept({
        type: "agent_launch_completed",
        token: launch.token,
        agentId: AG_A,
        result: { kind: "failed", code: "agent_runtime_unavailable" },
      }),
    ).toThrow(NamedFailure);
    driver.drainEffects();
    expect(driver.dispatch(retry).kind).toBe("deferred");
    expect(agent()?.launch).toMatchObject({ kind: "under_way" });
    expect(agent()?.failure).toBeUndefined();
    expect(driver.dispatch(retry).kind).toBe("noop");
    const resolve = driver.drainEffects()[0];
    expect(resolve?.kind).toBe("resolve_agent_profile");
    driver.answer(resolve);
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(1);
    expect(agent()?.launch).toBeUndefined();
  });

  it("saves one that failed, which stays without ever having started", () => {
    const { driver, launch } = launching();
    driver.drainEffects();
    expect(() =>
      driver.accept({
        type: "agent_launch_completed",
        token: launch.token,
        agentId: AG_A,
        result: { kind: "failed", code: "agent_runtime_unavailable" },
      }),
    ).toThrow(NamedFailure);
    expect(driver.drainEffects().map((one) => one.kind)).toEqual([
      "persist_state",
    ]);
  });

  it("launches one an earlier run left, with what it was asked for with", () => {
    const driver = inProject();
    const ask = {
      extraArgs: ["--verbose"],
      resume: sessionId("a-session"),
      model: { name: "gpt-5", chosen: true },
    };
    driver.coordinator.model.restoreAgent({
      id: AG_A,
      workspaceId: WS_A,
      profile: codex,
      ordinal: 1,
      ask,
    });
    const agent = () => driver.coordinator.snapshot().workspaces[1].agents[0];
    expect(agent()).toMatchObject({
      launch: { kind: "failed" },
      failure: { code: "not_started" },
    });
    expect(
      driver.dispatch({ type: "retry_agent_launch", agentId: AG_A }).kind,
    ).toBe("deferred");
    // Tried in this run, it is under way: how that ends is this run's to say.
    expect(agent()?.failure).toBeUndefined();
    const resolve = driver.drainEffects()[0];
    expect(resolve).toMatchObject({
      kind: "resolve_agent_profile",
      workspaceId: WS_A,
      profileId: "codex",
      ask,
    });
    driver.answer(resolve);
    driver.settle();
    expect(agent()?.id).toBe(AG_A);
    expect(agent()?.launch).toBeUndefined();
    expect(agent()?.ask).toBeUndefined();
  });

  it("says an Agent closed while it starts was closed, and has nothing of it", () => {
    const { driver, launch } = launching();
    // Nothing it is doing is cut off, so nothing is asked.
    expect(
      driver.dispatch({ type: "request_close_agent", agentId: AG_A }).kind,
    ).toBe("deferred");
    const stop = driver
      .drainEffects()
      .find((one) => one.kind === "close_agent");
    if (stop === undefined) throw new Error("unexpected");
    driver.answer(stop);
    expect(driver.coordinator.snapshot().workspaces[1].agents).toEqual([]);
    let refusal: unknown;
    try {
      driver.accept({
        type: "agent_launch_completed",
        token: launch.token,
        agentId: AG_A,
        result: { kind: "closed" },
      });
    } catch (error) {
      refusal = error;
    }
    expect(errorWire(refusal)).toMatchObject({
      code: "request_refused",
      reported: true,
    });
  });

  it("keeps an Agent whose asker was answered before it started, when it fails after", () => {
    const { driver, launch, agent } = launching("none");
    const id = launch.token.operationId;
    expect(driver.coordinator.hasOwnTime(id)).toBe(false);
    expect(driver.coordinator.launchAnswered(AG_A)).toMatchObject({
      kind: "updated",
      agentId: AG_A,
    });
    expect(driver.coordinator.hasOwnTime(id)).toBe(true);
    expect(() =>
      driver.accept({
        type: "agent_launch_completed",
        token: launch.token,
        agentId: AG_A,
        result: { kind: "failed", code: "agent_runtime_unavailable" },
      }),
    ).toThrow(NamedFailure);
    expect(agent()?.launch).toEqual({ kind: "failed" });
  });

  it("is the person's own no: told to whoever asked, and for nobody to draw", () => {
    const failure = {
      code: "declined" as const,
      reason: bothRead("/src/api を信頼しなかったため、始めませんでした。"),
    };
    for (const kept of [true, false]) {
      const { driver, launch, agent } = launching("none");
      if (kept) driver.coordinator.launchAnswered(AG_A);
      let refusal: unknown;
      try {
        driver.accept({
          type: "agent_launch_completed",
          token: launch.token,
          agentId: AG_A,
          result: { kind: "failed", ...failure },
        });
      } catch (error) {
        refusal = error;
      }
      expect(errorWire(refusal)).toMatchObject({
        code: "request_refused",
        detail: failure.reason.shown,
        reported: true,
      });
      expect(agent()?.failure).toEqual(kept ? failure : undefined);
    }
  });

  it("leaves no Agent of a launch a program asked for, and ends what there is of it", () => {
    const { driver, launch } = launching("none");
    expect(
      errorCode(() =>
        driver.accept({
          type: "agent_launch_completed",
          token: launch.token,
          agentId: AG_A,
          result: { kind: "failed", code: "agent_runtime_unavailable" },
        }),
      ),
    ).toBe("agent_runtime_unavailable");
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(0);
    expect(driver.drainEffects()).toContainEqual(
      expect.objectContaining({ kind: "close_agent", agentId: AG_A }),
    );
  });
});

const REPORTED = withDetail(
  errorWireAt("workspace_unavailable"),
  "/src/api をワークスペースとして開けませんでした: not a directory",
);

describe("an operation a port could not carry out", () => {
  it("reaches whoever asked in the words it was drawn in at its subject", () => {
    const driver = inProject();
    createsCodex(driver);
    const resolve = driver.drainEffects()[0];
    if (resolve?.kind !== "resolve_agent_profile")
      throw new Error("unexpected");
    let refusal: unknown;
    try {
      driver.accept({
        type: "operation_failed",
        token: resolve.token,
        failure: REPORTED,
      });
    } catch (error) {
      refusal = error;
    }
    // In the words it was drawn in at its subject.
    expect(errorWire(refusal)).toEqual(REPORTED);
  });
});

describe("a refusal the coordinator throws", () => {
  // Whoever catches the throw decides where it is drawn. Emitting it as well
  // was a second route: main drew the event and the catch drew the throw.
  it("is not also emitted as an error event", () => {
    const driver = inProject();
    createsCodex(driver);
    const resolve = driver.drainEffects()[0];
    if (resolve?.kind !== "resolve_agent_profile")
      throw new Error("unexpected");
    expect(() =>
      driver.accept({
        type: "profile_resolution_completed",
        token: resolve.token,
        workspaceId: WS_A,
        result: {
          kind: "failed",
          code: "agent_profile_unavailable",
          reason: bothRead("codex was not found."),
        },
      }),
    ).toThrow(NamedFailure);
    expect(() =>
      driver.dispatch({ type: "request_close_agent", agentId: AG_A }),
    ).toThrow(NamedFailure);
    expect(driver.drainErrors()).toEqual([]);
  });
});

describe("a profile that could not be resolved", () => {
  it("refuses that launch as the profile's failure and leaves the workspace open to the next", () => {
    const driver = inProject();
    createsCodex(driver);
    const resolve = driver.drainEffects()[0];
    if (resolve?.kind !== "resolve_agent_profile")
      throw new Error("unexpected");
    let refusal: unknown;
    try {
      driver.accept({
        type: "profile_resolution_completed",
        token: resolve.token,
        workspaceId: WS_A,
        result: {
          kind: "failed",
          code: "agent_profile_unavailable",
          reason: bothRead("codex was not found in /usr/bin:/bin."),
        },
      });
    } catch (error) {
      refusal = error;
    }
    expect(errorWire(refusal)).toMatchObject({
      code: "agent_profile_unavailable",
      summary: "このプロファイルからエージェントを起動できませんでした。",
      detail: "codex was not found in /usr/bin:/bin.",
    });
    expect(driver.coordinator.model.workspace(WS_A)?.canCreateAgent).toBe(true);
    createsCodex(driver);
    expect(driver.drainEffects()[0]?.kind).toBe("resolve_agent_profile");
    // A model chosen for the launch goes to main with the profile, which
    // puts it in the snapshot's arguments (`agentModel.ts`).
    createsCodex(driver, { model: { name: "haiku", chosen: true } });
    const chosen = driver.drainEffects()[0];
    if (chosen?.kind !== "resolve_agent_profile") throw new Error("unexpected");
    expect(chosen.ask.model).toEqual({ name: "haiku", chosen: true });
  });
});

describe("restarting an Agent's session", () => {
  /** A `presentation` Agent AG_A in WS_A, read as `status`, asked to restart. */
  function restarting(
    status: "idle" | "working" | "background" | "waiting" | "error" | "unknown",
    failure?: AgentFailureCode,
  ): { driver: Driver; asked: () => IntentOutcome } {
    const driver = inProject();
    createsCodex(driver);
    driver.settle();
    driver.coordinator.model.setAgentStatus(
      AG_A,
      status,
      failure === undefined
        ? undefined
        : { code: failure, reason: bothRead("said") },
    );
    return {
      driver,
      asked: () => driver.dispatch({ type: "restart_agent", agentId: AG_A }),
    };
  }

  it("restarts an idle GUI Agent at once, and the Agent stays as it is", () => {
    const { driver, asked } = restarting("idle");
    expect(asked()).toMatchObject({ kind: "deferred" });
    const effects = driver.drainEffects();
    expect(effects.map((effect) => effect.kind)).toEqual(["restart_agent"]);
    const restart = effects[0]!;
    if (restart.kind !== "restart_agent") throw new Error("unexpected");
    expect(restart.agentId).toBe(AG_A);
    expect(
      driver.accept({
        type: "agent_restart_completed",
        token: restart.token,
        agentId: AG_A,
      }),
    ).toMatchObject({ kind: "noop" });
    expect(driver.coordinator.model.agent(AG_A)?.close.kind).toBe("idle");
    expect(driver.drainEffects()).toEqual([]);
  });

  it("refuses a confirmed restart of an Agent that cannot be restarted any more", () => {
    const { driver, asked } = restarting("working");
    expect(asked()).toMatchObject({ kind: "confirmation_required" });
    driver.coordinator.model.setAgentStatus(AG_A, "error", {
      code: "conversation_protocol_mismatch",
      reason: bothRead("said"),
    });
    expect(() =>
      driver.dispatch({
        type: "confirm_restart_agent",
        confirmationId: CONFIRM,
      }),
    ).toThrow(NamedFailure);
    expect(driver.drainEffects()).toEqual([]);
  });

  // A restart stops the CLI where it stands, as a stop does: the turn it is
  // in, the question it is holding, the subagents and background tasks it
  // started all stop with it. So it is asked about exactly when a stop is.
  for (const status of [
    "working",
    "background",
    "waiting",
    "error",
    "unknown",
  ] as const) {
    it(`asks first when a GUI Agent is ${status}, and restarts nothing yet`, () => {
      const { driver, asked } = restarting(status);
      expect(asked()).toMatchObject({
        kind: "confirmation_required",
        confirmationId: CONFIRM,
        purpose: { kind: "agent_restart", agentId: AG_A },
      });
      expect(driver.drainEffects()).toEqual([]);
    });
  }

  it("asks before an idle Agent is closed with a draft, until its CLI names the session that keeps it", () => {
    const { driver } = restarting("idle");
    const { model } = driver.coordinator;
    const close = () =>
      driver.dispatch({ type: "request_close_agent", agentId: AG_A }).kind;
    driver.dispatch({ type: "agents_written", agentIds: new Set([AG_A]) });
    expect(model.agent(AG_A)!.draftEnds).toBe(true);
    expect(close()).toBe("confirmation_required");
    model.setAgentSession(AG_A, sessionId("s1"));
    expect(model.agent(AG_A)!.draftEnds).toBeUndefined();
    expect(close()).not.toBe("confirmation_required");
  });

  it.each([
    ["on a loop", { loop: "CI を見る" }],
    ["with a message not delivered", { undelivered: 1 }],
  ])(
    "asks before an idle Agent %s is closed, and not before its restart, which leaves it",
    (_, ahead) => {
      const { driver, asked } = restarting("idle");
      const agent = driver.coordinator.model.agent(AG_A)!;
      agent.observe({ ...agent.reading, ...ahead });
      expect(
        driver.dispatch({ type: "request_close_agent", agentId: AG_A }),
      ).toMatchObject({
        kind: "confirmation_required",
        purpose: { kind: "agent_close", agentId: AG_A },
      });
      expect(driver.drainEffects()).toEqual([]);
      expect(asked()).toMatchObject({ kind: "deferred" });
    },
  );

  it("goes on once confirmed, and is not answered by a stop's confirmation", () => {
    const { driver, asked } = restarting("working");
    asked();
    expect(
      errorCode(() =>
        driver.dispatch({
          type: "confirm_close_agent",
          confirmationId: CONFIRM,
        }),
      ),
    ).toBe("invalid_intent");
    driver.dispatch({ type: "confirm_restart_agent", confirmationId: CONFIRM });
    expect(driver.drainEffects()).toMatchObject([
      { kind: "restart_agent", agentId: AG_A },
    ]);
  });

  it("lets go of its question when the Agent it is about exits", () => {
    const { driver, asked } = restarting("working");
    asked();
    driver.dispatch({ type: "reconcile_agents", machine: THIS_MACHINE });
    const round = driver
      .drainEffects()
      .find((effect) => effect.kind === "reconcile_agents");
    if (round?.kind !== "reconcile_agents") throw new Error("unexpected");
    driver.accept({
      type: "agents_reconciled",
      token: round.token,
      reconciliation: { observations: [], exited: [AG_A] },
    });
    driver.drainEffects();
    expect(
      errorCode(() =>
        driver.dispatch({
          type: "confirm_restart_agent",
          confirmationId: CONFIRM,
        }),
      ),
    ).toBe("invalid_intent");
  });

  // A switch of profile is the same restart from another profile of the
  // same CLI: the Agent, its pane and its
  // conversation stay; the model holds the profile before the CLI is
  // started again, and writes it down once the CLI runs.
  it("switches an idle Agent's profile as its restart starts, and writes it down once done", () => {
    const { driver } = restarting("idle");
    const work = AgentProfile.create(
      agentProfileId("codex-work"),
      "Codex Work",
      "codex",
      "codex",
    );
    expect(
      driver.dispatch({ type: "restart_agent", agentId: AG_A, profile: work }),
    ).toMatchObject({ kind: "deferred" });
    const agent = driver.coordinator.model.agent(AG_A)!;
    expect(agent.profile.id).toBe("codex-work");
    expect(agent.name).toBe("Codex Work");
    const effects = driver.drainEffects();
    expect(effects.map((effect) => effect.kind)).toEqual(["restart_agent"]);
    const restart = effects[0]!;
    if (restart.kind !== "restart_agent") throw new Error("unexpected");
    expect(
      driver.accept({
        type: "agent_restart_completed",
        token: restart.token,
        agentId: AG_A,
      }),
    ).toMatchObject({ kind: "updated" });
    expect(driver.drainEffects().map((effect) => effect.kind)).toEqual([
      "persist_state",
    ]);
    expect(driver.coordinator.model.agent(AG_A)?.id).toBe(AG_A);
  });

  it("asks first when a busy Agent's profile is switched, and switches nothing until it is answered", () => {
    const { driver } = restarting("working");
    const work = AgentProfile.create(
      agentProfileId("codex-work"),
      "Codex Work",
      "codex",
      "codex",
    );
    expect(
      driver.dispatch({ type: "restart_agent", agentId: AG_A, profile: work }),
    ).toMatchObject({
      kind: "confirmation_required",
      purpose: { kind: "agent_restart", agentId: AG_A },
    });
    expect(driver.coordinator.model.agent(AG_A)?.profile.id).toBe("codex");
    driver.dispatch({ type: "confirm_restart_agent", confirmationId: CONFIRM });
    expect(driver.coordinator.model.agent(AG_A)?.profile.id).toBe("codex-work");
    expect(driver.drainEffects()).toMatchObject([
      { kind: "restart_agent", agentId: AG_A },
    ]);
  });

  it("refuses a profile of another CLI: a session goes on only under its own", () => {
    const { driver } = restarting("idle");
    expect(() =>
      driver.dispatch({
        type: "restart_agent",
        agentId: AG_A,
        profile: claude,
      }),
    ).toThrow();
    expect(driver.coordinator.model.agent(AG_A)?.profile.id).toBe("codex");
  });

  it("asks first for an Agent that runs the person's own command, whose state is never known, and restarts it", () => {
    const driver = inProject();
    const mine = AgentProfile.create(
      agentProfileId("mine"),
      "Mine",
      "custom",
      "/opt/bin/mine",
    );
    addRunningAgent(driver.coordinator.model, WS_A, AG_A, mine);
    driver.coordinator.model.setAgentStatus(AG_A, "unknown", undefined);
    expect(
      driver.dispatch({ type: "restart_agent", agentId: AG_A }),
    ).toMatchObject({
      kind: "confirmation_required",
      purpose: { kind: "agent_restart", agentId: AG_A },
    });
    driver.drainEffects();
    driver.dispatch({ type: "confirm_restart_agent", confirmationId: CONFIRM });
    expect(driver.drainEffects()).toMatchObject([
      { kind: "restart_agent", agentId: AG_A },
    ]);
  });

  // A case seen in use: the CLI said it was signed out, the person signed in
  // in a terminal, and Restart Session (or the pane's Try again) is the way
  // on. The CLI takes no turn and runs nothing, so nothing is asked.
  for (const failure of [
    "conversation_not_signed_in",
    "conversation_refused",
  ] as const) {
    it(`restarts a GUI Agent whose CLI stopped itself (${failure}) at once`, () => {
      const { driver, asked } = restarting("error", failure);
      expect(asked()).toMatchObject({ kind: "deferred" });
      expect(driver.drainEffects()).toMatchObject([
        { kind: "restart_agent", agentId: AG_A },
      ]);
    });
  }

  it("is refused, saying why, for a conversation DevHub stopped reading", () => {
    const { driver, asked } = restarting(
      "error",
      "conversation_protocol_mismatch",
    );
    let refusal: unknown;
    try {
      asked();
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(NamedFailure);
    expect((refusal as NamedFailure).wire.detail).toMatch(
      /再起動しても同じところで止まります/,
    );
    expect(driver.drainEffects()).toEqual([]);
  });
});

describe("a launch the Agent port refused", () => {
  /** Asks for an Agent, answers the profile with `profile`, and returns what follows. */
  function requested(profile: AgentProfile): {
    driver: Driver;
    next: Effect[];
  } {
    const driver = inProject();
    driver.dispatch({
      type: "create_agent",
      workspaceId: WS_A,
      profileId: profile.id,
    });
    const resolve = driver.drainEffects()[0];
    if (resolve?.kind !== "resolve_agent_profile")
      throw new Error("unexpected");
    driver.accept({
      type: "profile_resolution_completed",
      token: resolve.token,
      workspaceId: WS_A,
      result: { kind: "resolved", profile },
    });
    return { driver, next: driver.drainEffects() };
  }

  function launched(next: Effect[]): Effect {
    const launch = next[0];
    if (launch?.kind !== "launch_agent") throw new Error("unexpected");
    return launch;
  }

  it("names one refused for its profile as the profile's, not the runtime's", () => {
    const { driver, next } = requested(codex);
    const launch = launched(next);
    if (launch.kind !== "launch_agent") throw new Error("unexpected");
    let refusal: unknown;
    try {
      driver.accept({
        type: "agent_launch_completed",
        token: launch.token,
        agentId: AG_A,
        result: {
          kind: "failed",
          code: "agent_profile_unavailable",
          reason: bothRead("GUI mode is not available yet."),
        },
      });
    } catch (error) {
      refusal = error;
    }
    const wire = errorWire(refusal);
    expect(wire.code).toBe("agent_profile_unavailable");
    expect(wire.detail).toBe("GUI mode is not available yet.");
    expect(
      driver.coordinator.snapshot().workspaces[1].agents[0]?.failure,
    ).toMatchObject({
      code: "agent_profile_unavailable",
      reason: bothRead("GUI mode is not available yet."),
    });
  });
});

describe("stopping an agent", () => {
  /** A driver with one Agent in one workspace, reported as `status`. */
  function withAgent(
    status: "idle" | "working" | "background" | "unknown",
  ): Driver {
    const driver = inProject();
    createsCodex(driver);
    driver.settle();
    if (status !== "unknown") {
      driver.dispatch({ type: "reconcile_agents", machine: THIS_MACHINE });
      const effect = driver
        .drainEffects()
        .find((candidate) => candidate.kind === "reconcile_agents");
      if (effect?.kind !== "reconcile_agents") {
        throw new Error("the coordinator did not ask for a reconcile");
      }
      driver.accept({
        type: "agents_reconciled",
        token: effect.token,
        reconciliation: {
          observations: [
            {
              agentId: AG_A,
              status,
              activity: undefined,
              injection: NO_INJECTION,
              failure: undefined,
            },
          ],
          exited: [],
        },
      });
      driver.drainEffects();
    }
    return driver;
  }

  it("stops an idle Agent where it stands, with no question", () => {
    const driver = withAgent("idle");
    const outcome = driver.dispatch({
      type: "request_close_agent",
      agentId: AG_A,
    });
    expect(outcome.kind).not.toBe("confirmation_required");
    const effects = driver.drainEffects();
    expect(effects.map((effect) => effect.kind)).toContain("close_agent");
    // A person's close, which main remembers so it can be reopened.
    expect(
      effects.find((effect) => effect.kind === "close_agent"),
    ).not.toHaveProperty("replaced");
    for (const effect of effects) driver.answer(effect);
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(0);
  });

  it("asks before stopping an Agent that is working", () => {
    const driver = withAgent("working");
    const required = driver.dispatch({
      type: "request_close_agent",
      agentId: AG_A,
    });
    expect(required.kind).toBe("confirmation_required");
    expect(driver.drainEffects()).toEqual([]);
    // Cancelling is not answering: the Agent is still there.
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(1);
  });

  // Its turn is over, but stopping it stops the commands and subagents it
  // left working in the background.
  it("asks before stopping an Agent whose background tasks are still working", () => {
    const driver = withAgent("background");
    expect(
      driver.dispatch({ type: "request_close_agent", agentId: AG_A }).kind,
    ).toBe("confirmation_required");
    expect(driver.drainEffects()).toEqual([]);
  });

  it("asks about an Agent nobody has read, because not knowing is not idle", () => {
    const driver = withAgent("unknown");
    expect(
      driver.dispatch({ type: "request_close_agent", agentId: AG_A }).kind,
    ).toBe("confirmation_required");
    expect(driver.drainEffects()).toEqual([]);
  });

  it("confirms, stops, and removes the agent", () => {
    const driver = inProject();
    createsCodex(driver);
    driver.settle();

    const required = driver.dispatch({
      type: "request_close_agent",
      agentId: AG_A,
    });
    expect(required.kind).toBe("confirmation_required");

    driver.dispatch({ type: "confirm_close_agent", confirmationId: CONFIRM });
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(0);
  });

  it("keeps an Agent whose close failed, to be closed again, and refuses it in the port's own words", () => {
    const driver = inProject();
    createsCodex(driver);
    driver.settle();
    driver.dispatch({ type: "request_close_agent", agentId: AG_A });
    driver.dispatch({ type: "confirm_close_agent", confirmationId: CONFIRM });
    const stop = driver
      .drainEffects()
      .find((effect) => effect.kind === "close_agent");
    if (!stop || stop.kind !== "close_agent") throw new Error("unexpected");
    let refusal: unknown;
    try {
      driver.accept({
        type: "agent_close_completed",
        token: stop.token,
        agentId: AG_A,
        result: {
          kind: "failed",
          code: "tmux_command_timed_out",
          reason: bothRead(
            "tmux did not answer kill-session within 5 seconds.",
          ),
        },
      });
    } catch (error) {
      refusal = error;
    }
    expect(errorWire(refusal)).toMatchObject({
      code: "tmux_command_timed_out",
      detail: "tmux did not answer kill-session within 5 seconds.",
    });
    const agent = driver.coordinator.snapshot().workspaces[1].agents[0];
    expect(agent.close).toEqual({
      kind: "failed",
      step: "agents",
      diagnostic: "cleanup_failed",
      detail: "tmux did not answer kill-session within 5 seconds.",
    });
    // The same close, asked for again.
    driver.dispatch({ type: "request_close_agent", agentId: AG_A });
    driver.dispatch({ type: "confirm_close_agent", confirmationId: CONFIRM });
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(0);
  });

  it("refuses a second close while one runs, and keeps the one that runs", () => {
    const driver = withAgent("idle");
    driver.dispatch({ type: "request_close_agent", agentId: AG_A });
    const close = driver.drainEffects();
    let refusal: unknown;
    try {
      driver.dispatch({ type: "request_close_agent", agentId: AG_A });
    } catch (error) {
      refusal = error;
    }
    expect(errorWire(refusal)).toMatchObject({ code: "request_refused" });
    expect(driver.drainEffects()).toEqual([]);
    for (const effect of close) driver.answer(effect);
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(0);
  });
});

describe("an Agent that went while its launch was under way", () => {
  it("is closed once it has started, and a close that fails says why in the port's own words", () => {
    const driver = inProject();
    createsCodex(driver);
    driver.answer(driver.drainEffects()[0]);
    const launch = driver.drainEffects()[0];
    driver.coordinator.model.agentExited(AG_A);
    expect(() => driver.answer(launch)).toThrow(StaleCompletion);
    const terminate = driver
      .drainEffects()
      .find((effect) => effect.kind === "close_agent");
    if (terminate?.kind !== "close_agent") throw new Error("unexpected");
    let refusal: unknown;
    try {
      driver.accept({
        type: "agent_close_completed",
        token: terminate.token,
        agentId: AG_A,
        result: {
          kind: "failed",
          code: "tmux_command_failed",
          reason: bothRead("tmux kill-session exited with status 1."),
        },
      });
    } catch (error) {
      refusal = error;
    }
    expect(errorWire(refusal)).toMatchObject({
      code: "tmux_command_failed",
      detail: "tmux kill-session exited with status 1.",
    });
  });
});

/**
 * A completion for a close this coordinator is not running.
 *
 * There is no separate bookkeeping to go missing any more — the pending
 * operation *is* the record — so this is what a stale or fabricated completion
 * meets. It used to invent "nothing has been closed yet" for a missing cleanup
 * entry, which on the failed path erased the count of Agents already stopped
 * and on the success path restarted the close from the beginning.
 */
describe("a close completion nobody is waiting for", () => {
  it("is a broken invariant, and says so instead of inventing one", () => {
    const { driver, effect } = atTheFirstStep();
    driver.accept({
      type: "workspace_close_completed",
      token: effect.token,
      workspaceId: WS_A,
      result: { kind: "closed" },
    });
    expect(() =>
      driver.accept({
        type: "workspace_close_completed",
        token: effect.token,
        workspaceId: WS_A,
        result: { kind: "closed" },
      }),
    ).toThrow();
  });
});

describe("persistence", () => {
  it("reports a failed save as degraded rather than losing it", () => {
    const driver = new Driver();
    driver.dispatch({ type: "resize_sidebar", width: 300 });
    const persist = driver.drainEffects()[0];
    if (persist.kind !== "persist_state") throw new Error("unexpected");
    const outcome = driver.accept({
      type: "state_persistence_failed",
      token: persist.token,
      reason: "/state.json: permission was denied (EACCES)",
    });
    expect(outcome.kind).toBe("persistence_degraded");
  });

  it("says which file could not be saved and why", () => {
    const driver = new Driver();
    driver.dispatch({ type: "resize_sidebar", width: 300 });
    const persist = driver.drainEffects()[0];
    if (persist.kind !== "persist_state") throw new Error("unexpected");
    driver.accept({
      type: "state_persistence_failed",
      token: persist.token,
      reason: "/state.json: permission was denied (EACCES)",
    });
    const errors = driver.drainErrors();
    expect(errors).toHaveLength(1);
    expect(errors[0].wire.code).toBe("persistence_degraded");
    expect(errors[0].wire.technical).toBe(
      "/state.json: permission was denied (EACCES)",
    );
    expect(errors[0].wire.summary).toContain("権限がありません");
    expect(errors[0].wire.detail).toContain("書き込めるように");
  });
});

describe("what was emitted", () => {
  it("is handed over once, in the order it was emitted", () => {
    const { coordinator } = new Driver();
    // The snapshot a coordinator starts with.
    expect(coordinator.take().map((event) => event.kind)).toEqual(["snapshot"]);
    coordinator.dispatchUser(
      { type: "resize_sidebar", width: 300 },
      operationId("550e8400-e29b-41d4-a716-4466554400f1"),
    );
    expect(coordinator.take().map((event) => event.kind)).toEqual([
      "snapshot",
      "effect",
    ]);
    expect(coordinator.take()).toEqual([]);
  });
});

describe("detaching", () => {
  it("emits one detach effect and answers every later intent as detached", () => {
    const driver = new Driver();
    driver.dispatch({ type: "quit" });
    expect(driver.drainEffects()).toEqual([{ kind: "detach", reason: "quit" }]);
    const outcome = driver.dispatch({ type: "resize_sidebar", width: 300 });
    expect(outcome.kind).toBe("detached");
    expect(driver.drainEffects()).toEqual([]);
  });
});

/**
 * A close that failed is the same close, asked for again.
 *
 * Nothing is resumed: there is no persisted midpoint and no memory of which
 * steps ran, because every step is idempotent and repeating one that finished
 * finds it done. The intent is the one the Sidebar's button sends the first
 * time, word for word.
 */
describe("closing again after a close that failed", () => {
  it("starts from the beginning and finishes", () => {
    const { driver, effect } = atTheFirstStep();
    driver.accept({
      type: "workspace_close_completed",
      token: effect.token,
      workspaceId: WS_A,
      result: {
        kind: "failed",
        step: "editor",
        diagnostic: "close_editor_unresponsive",
      },
    });
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces[1].close.kind).toBe(
      "failed",
    );

    driver.dispatch(closeIntent());
    // The same question first, then the same one act: a second attempt is not
    // a different shape of close.
    const again = driver.drainEffects();
    expect(again.map((one) => one.kind)).toEqual(["inspect_workspace"]);
    for (const effect of again) driver.answer(effect);
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(1);
  });
});

describe("reconciling agents", () => {
  function withAgent(): Driver {
    const driver = inProject();
    createsCodex(driver);
    driver.settle();
    return driver;
  }

  it("asks the provider about every agent at once", () => {
    const driver = withAgent();
    driver.dispatch({ type: "reconcile_agents", machine: THIS_MACHINE });
    expect(driver.drainEffects().map((effect) => effect.kind)).toEqual([
      "reconcile_agents",
    ]);
  });

  function reconcileToken(driver: Driver): OperationToken {
    driver.dispatch({ type: "reconcile_agents", machine: THIS_MACHINE });
    const effect = driver.drainEffects()[0];
    if (effect.kind !== "reconcile_agents") {
      throw new Error("the coordinator did not ask for a reconcile");
    }
    return effect.token;
  }

  it("keeps two machines' rounds apart, so neither is stale on arrival", () => {
    // Two machines reconcile on two cadences over two tmux servers, so their
    // rounds overlap by design. With one slot for "the reconcile in flight",
    // whichever started second invalidated the first, and the first machine's
    // answer came back as a stale completion for ever.
    const driver = withAgent();
    driver.dispatch({ type: "reconcile_agents", machine: THIS_MACHINE });
    const first = driver.drainEffects()[0];
    driver.dispatch({
      type: "reconcile_agents",
      machine: machineOfHost("build.example.com"),
    });
    const second = driver.drainEffects()[0];
    if (
      first.kind !== "reconcile_agents" ||
      second.kind !== "reconcile_agents"
    ) {
      throw new Error("the coordinator did not ask for two reconciles");
    }
    const empty = { observations: [], exited: [] };
    driver.accept({
      type: "agents_reconciled",
      token: second.token,
      reconciliation: empty,
    });
    // The first machine's round is still the live one for *its* machine, and
    // its answer lands rather than being thrown away.
    expect(() =>
      driver.accept({
        type: "agents_reconciled",
        token: first.token,
        reconciliation: empty,
      }),
    ).not.toThrow();
  });

  it("projects what the provider reported onto the rows", () => {
    const driver = withAgent();
    const token = reconcileToken(driver);
    driver.accept({
      type: "agents_reconciled",
      token,
      reconciliation: {
        observations: [
          {
            agentId: AG_A,
            status: "working",
            activity: undefined,
            injection: NO_INJECTION,
            failure: undefined,
          },
        ],
        exited: [],
      },
    });
    const agent = driver.coordinator.snapshot().workspaces[1].agents[0];
    expect(agent.status).toBe("working");
  });

  it("carries what the Agent says it is doing onto its row", () => {
    const driver = withAgent();
    const said = (activity: string | undefined): string | undefined => {
      driver.dispatch({ type: "reconcile_agents", machine: THIS_MACHINE });
      const effect = driver
        .drainEffects()
        .find((candidate) => candidate.kind === "reconcile_agents");
      if (effect?.kind !== "reconcile_agents") {
        throw new Error("the coordinator did not ask for a reconcile");
      }
      const token = effect.token;
      driver.accept({
        type: "agents_reconciled",
        token,
        reconciliation: {
          observations: [
            {
              agentId: AG_A,
              status: "working",
              activity,
              injection: NO_INJECTION,
              failure: undefined,
            },
          ],
          exited: [],
        },
      });
      return driver.coordinator.snapshot().workspaces[1].agents[0].activity;
    };
    expect(said("Reading agentReconciler.ts")).toBe(
      "Reading agentReconciler.ts",
    );
    // And a round that reports nothing takes the word away rather than
    // leaving the row saying something the Agent has stopped saying.
    expect(said(undefined)).toBeUndefined();
  });

  it("takes the row away when the provider says the agent is gone", () => {
    const driver = withAgent();
    const token = reconcileToken(driver);
    driver.accept({
      type: "agents_reconciled",
      token,
      reconciliation: { observations: [], exited: [AG_A] },
    });
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(0);
  });

  it("announces a round it superseded, so nothing waits on the answer", () => {
    const driver = withAgent();
    const superseded = reconcileToken(driver);
    driver.dispatch({ type: "reconcile_agents", machine: THIS_MACHINE });
    expect(driver.coordinator.take()).toContainEqual({
      kind: "operation_completed",
      token: superseded,
    });
  });
});

describe("the window coming and going", () => {
  /**
   * Focus is a fact only main can see, so it arrives as an intent like every
   * other one — and it has to reach the model, because "is anybody looking at
   * this Agent" is half of whether a finished Agent is owed a look.
   */
  it("carries the window's focus into the model", () => {
    const driver = new Driver();
    expect(driver.coordinator.model.windowFocused).toBe(true);

    const away = driver.dispatch({
      type: "window_focus_changed",
      focused: false,
    });
    expect(away.kind).toBe("updated");
    expect(driver.coordinator.model.windowFocused).toBe(false);

    // Saying the same thing twice moves nothing, and must not look like a
    // change: it is raised on every window event there is.
    expect(
      driver.dispatch({ type: "window_focus_changed", focused: false }).kind,
    ).toBe("noop");

    driver.dispatch({ type: "window_focus_changed", focused: true });
    expect(driver.coordinator.model.windowFocused).toBe(true);
  });
});

describe("Scratch, today's daily folder", () => {
  const TOMORROW = "/scratch-test/junk/20260924";
  const WS_DAY = workspaceId("550e8400-e29b-41d4-a716-4466554400d0");

  it("makes the adopted day's folder Scratch and persists it", () => {
    const driver = new Driver();
    const yesterday = driver.coordinator.model.scratchWorkspaceId;
    const outcome = driver.dispatch({
      type: "adopt_scratch_day",
      workspaceId: WS_DAY,
      location: workspaceLocation({ kind: "local", path: TOMORROW }),
    });
    expect(outcome.kind).toBe("updated");
    expect(driver.drainEffects().map((effect) => effect.kind)).toContain(
      "persist_state",
    );
    const snapshot = driver.coordinator.snapshot();
    expect(snapshot.scratchWorkspaceId).toBe(WS_DAY);
    expect(snapshot.workspaces.map((workspace) => workspace.id)).toEqual([
      yesterday,
      WS_DAY,
    ]);
  });

  it("does nothing when the day is the one Scratch already is", () => {
    const driver = new Driver();
    const outcome = driver.dispatch({
      type: "adopt_scratch_day",
      workspaceId: WS_DAY,
      location: workspaceLocation({ kind: "local", path: SCRATCH_PATH }),
    });
    expect(outcome.kind).toBe("noop");
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(1);
  });

  it("refuses to close today's Scratch", () => {
    const driver = new Driver();
    const scratch = driver.coordinator.model.scratchWorkspaceId;
    let caught: unknown;
    try {
      driver.dispatch({
        type: "request_close_workspace",
        workspaceId: scratch,
        worktree: "keep",
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(NamedFailure);
    expect((caught as NamedFailure).wire.code).toBe("request_refused");
    expect(driver.coordinator.model.workspace(scratch)).toBeDefined();
  });

  it("answers a new window with no folder by selecting Scratch", () => {
    const driver = inProject();
    driver.dispatch({ type: "new_window" });
    expect(driver.coordinator.snapshot().selection.context).toEqual({
      kind: "workspace",
      workspaceId: driver.coordinator.model.scratchWorkspaceId,
    });
  });
});

describe("where a close lands", () => {
  // The rows as the Sidebar draws them — Scratch, then the workspaces by name
  // (nobody has arranged anything and none of these is a checkout), each
  // followed by its Agents:
  //
  //   Scratch, s1, s2, alpha, a1, a2, a3, bravo, b1, charlie, c1, c2
  //
  // An Agent's close lands inside its own Workspace; a Workspace's close
  // lands on the rows as drawn.
  //
  // They are opened charlie first on purpose: the order folders were opened
  // in is not the order anybody sees, and a successor read off that order
  // lands somewhere nobody expected.
  const S1 = agentId("00000000-0000-4000-8000-0000000000f1");
  const S2 = agentId("00000000-0000-4000-8000-0000000000f2");
  const A1 = agentId("00000000-0000-4000-8000-0000000000a1");
  const A2 = agentId("00000000-0000-4000-8000-0000000000a2");
  const A3 = agentId("00000000-0000-4000-8000-0000000000a3");
  const B1 = agentId("00000000-0000-4000-8000-0000000000b1");
  const C1 = agentId("00000000-0000-4000-8000-0000000000c1");
  const C2 = agentId("00000000-0000-4000-8000-0000000000c2");
  const ALPHA = workspaceId("00000000-0000-4000-8000-00000000000a");
  const BRAVO = workspaceId("00000000-0000-4000-8000-00000000000b");
  const CHARLIE = workspaceId("00000000-0000-4000-8000-00000000000c");

  function arranged(): Driver {
    const model = scratchModel();
    model.addWorkspace(localWorkspace("/dev/charlie", CHARLIE));
    model.addWorkspace(localWorkspace("/dev/alpha", ALPHA));
    model.addWorkspace(localWorkspace("/dev/bravo", BRAVO));
    const agents: [AgentId, WorkspaceId][] = [
      [S1, model.scratchWorkspaceId],
      [S2, model.scratchWorkspaceId],
      [A1, ALPHA],
      [A2, ALPHA],
      [A3, ALPHA],
      [B1, BRAVO],
      [C1, CHARLIE],
      [C2, CHARLIE],
    ];
    for (const [id, owner] of agents) {
      addRunningAgent(model, owner, id, codex);
      // Idle, so a close is not a question unless a test makes it one.
      model.setAgentStatus(id, "idle");
    }
    return new Driver(model);
  }

  function select(driver: Driver, context: NavigationContext): void {
    driver.dispatch({ type: "select_context", context });
    driver.settle();
  }

  function selected(driver: Driver): NavigationContext {
    return driver.coordinator.snapshot().selection.context;
  }

  const agent = (id: AgentId): NavigationContext => ({
    kind: "agent",
    agentId: id,
  });
  const workspace = (id: WorkspaceId): NavigationContext => ({
    kind: "workspace",
    workspaceId: id,
  });

  function closeAgent(driver: Driver, id: AgentId): void {
    driver.dispatch({ type: "request_close_agent", agentId: id });
    driver.settle();
  }

  function closeWorkspace(driver: Driver, id: WorkspaceId): void {
    driver.dispatch({
      type: "request_close_workspace",
      workspaceId: id,
      worktree: "keep",
    });
    driver.settle();
  }

  it("closing an Agent in the middle lands on the one after it", () => {
    const driver = arranged();
    select(driver, agent(A2));
    closeAgent(driver, A2);
    expect(selected(driver)).toEqual(agent(A3));
  });

  it("closing a workspace's last Agent lands on the Agent above it, not in the next workspace", () => {
    const driver = arranged();
    select(driver, agent(A3));
    closeAgent(driver, A3);
    expect(selected(driver)).toEqual(agent(A2));
  });

  it("closing a workspace's only Agent lands on the workspace's own row", () => {
    const driver = arranged();
    select(driver, agent(B1));
    closeAgent(driver, B1);
    expect(selected(driver)).toEqual(workspace(BRAVO));
  });

  it("closing the last row on screen lands on the Agent above it, then on its workspace", () => {
    const driver = arranged();
    select(driver, agent(C2));
    closeAgent(driver, C2);
    expect(selected(driver)).toEqual(agent(C1));
    closeAgent(driver, C1);
    expect(selected(driver)).toEqual(workspace(CHARLIE));
  });

  it("closes Scratch's Agents by the same rule, and stays in Scratch", () => {
    const driver = arranged();
    const scratch = driver.coordinator.model.scratchWorkspaceId;
    select(driver, agent(S1));
    closeAgent(driver, S1);
    expect(selected(driver)).toEqual(agent(S2));
    closeAgent(driver, S2);
    expect(selected(driver)).toEqual(workspace(scratch));
  });

  it("an Agent that exits on its own is replaced by the same rule", () => {
    const driver = arranged();
    select(driver, agent(A3));
    driver.dispatch({ type: "reconcile_agents", machine: THIS_MACHINE });
    const effect = driver
      .drainEffects()
      .find((candidate) => candidate.kind === "reconcile_agents");
    if (effect?.kind !== "reconcile_agents") throw new Error("unexpected");
    driver.accept({
      type: "agents_reconciled",
      token: effect.token,
      reconciliation: { observations: [], exited: [A3] },
    });
    expect(selected(driver)).toEqual(agent(A2));
  });

  it("closing the last row lands on the one before it", () => {
    const driver = arranged();
    select(driver, workspace(CHARLIE));
    closeWorkspace(driver, CHARLIE);
    expect(selected(driver)).toEqual(agent(B1));
  });

  it("closing a workspace with Agents lands on the row after all of them", () => {
    const driver = arranged();
    select(driver, agent(B1));
    closeWorkspace(driver, BRAVO);
    expect(selected(driver)).toEqual(workspace(CHARLIE));
  });

  it("closing a workspace from inside one of its Agents skips its other Agents", () => {
    const driver = arranged();
    select(driver, agent(A1));
    closeWorkspace(driver, ALPHA);
    expect(selected(driver)).toEqual(workspace(BRAVO));
  });

  it("closing what is not selected leaves the selection where it is", () => {
    const driver = arranged();
    select(driver, agent(A2));
    closeWorkspace(driver, BRAVO);
    closeAgent(driver, A3);
    expect(selected(driver)).toEqual(agent(A2));
  });

  it("an Agent close that asks moves nothing until it is confirmed", () => {
    const driver = arranged();
    driver.coordinator.model.setAgentStatus(A3, "working");
    select(driver, agent(A3));
    const required = driver.dispatch({
      type: "request_close_agent",
      agentId: A3,
    });
    expect(required.kind).toBe("confirmation_required");
    // Cancel is this question never being answered.
    expect(driver.drainEffects()).toHaveLength(0);
    expect(selected(driver)).toEqual(agent(A3));

    driver.dispatch({ type: "confirm_close_agent", confirmationId: CONFIRM });
    driver.settle();
    expect(selected(driver)).toEqual(agent(A2));
  });

  it("a workspace close that asks moves nothing until it is confirmed", () => {
    const driver = arranged();
    select(driver, agent(B1));
    driver.dispatch({
      type: "request_close_workspace",
      workspaceId: BRAVO,
      worktree: "keep",
    });
    const inspect = driver.drainEffects()[0];
    if (inspect.kind !== "inspect_workspace") throw new Error("unexpected");
    const required = driver.answer(inspect, {
      ...CLEAN_INSPECTION,
      unsavedEditors: unsavedEditors(["main.ts"]),
    });
    expect(required?.kind).toBe("confirmation_required");
    expect(driver.drainEffects()).toHaveLength(0);
    expect(selected(driver)).toEqual(agent(B1));

    driver.dispatch({
      type: "confirm_close_workspace",
      confirmationId: CONFIRM,
    });
    driver.settle();
    expect(selected(driver)).toEqual(workspace(CHARLIE));
  });
});

describe("a launch that resumes a session", () => {
  it("asks main for the profile with the session to resume, by id alone", () => {
    const driver = inProject();
    driver.dispatch({
      type: "create_agent",
      workspaceId: WS_A,
      profileId: agentProfileId("claude"),
      resume: sessionId("session-1"),
    });
    const resolve = driver.drainEffects()[0];
    if (resolve?.kind !== "resolve_agent_profile")
      throw new Error("unexpected");
    expect(resolve.ask.extraArgs).toEqual([]);
    expect(resolve.ask.resume).toBe("session-1");
  });

  it("takes the session a past-session row names off the wire", () => {
    const request = (resume: unknown) =>
      pageIntent(
        {
          type: "create_agent",
          workspaceId: WS_A,
          profileId: "codex",
          resume,
        },
        "intent",
      );
    expect(request("0199a1b2-thread")).toMatchObject({
      type: "create_agent",
      resume: "0199a1b2-thread",
    });
    // It goes onto a command line as one argument of its own, so nothing that
    // could read as an option or split into two gets that far.
    expect(() => request("--dangerously-skip-permissions")).toThrow(
      /fault of DevHub's own/u,
    );
    expect(() => request("a b")).toThrow(/fault of DevHub's own/u);
    expect(() => request(7)).toThrow(/fault of DevHub's own/u);
  });
});

/**
 * `devhub --tell` makes things without going there: `focus: "none"` on
 * `open_folder` and `create_agent` leaves the selection — and so what the
 * window shows and where the keyboard is — where the person left it.
 */
describe("making things from the command line, without going there", () => {
  const selected = (driver: Driver) => driver.coordinator.snapshot().selection;

  it("opens a folder into the Sidebar without selecting it", () => {
    const driver = new Driver();
    const before = selected(driver);
    driver.dispatch({
      type: "open_folder",
      location: requestedLocation({ kind: "local", path: "/dev/project" }),
      focus: "none",
    });
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces).toHaveLength(2);
    expect(selected(driver)).toEqual(before);
    // An open one asked for again quietly is not selected either.
    driver.dispatch({
      type: "open_folder",
      location: requestedLocation({ kind: "local", path: "/dev/project" }),
      focus: "none",
    });
    driver.settle();
    expect(selected(driver)).toEqual(before);
    // The window's own open still goes there.
    driver.openFolder("/dev/project");
    expect(selected(driver).context).toEqual({
      kind: "workspace",
      workspaceId: WS_A,
    });
  });

  it("starts an agent without selecting it, while the window's start selects", () => {
    const driver = inProject();
    const before = selected(driver);
    createsCodex(driver, { focus: "none" });
    driver.settle();
    expect(driver.coordinator.snapshot().workspaces[1].agents).toHaveLength(1);
    expect(selected(driver)).toEqual(before);
    // The window's own start goes to the Agent it made.
    const window = inProject();
    createsCodex(window);
    window.settle();
    expect(selected(window).context.kind).toBe("agent");
  });
});
