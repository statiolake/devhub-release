/**
 * The difference between putting a terminal down and ending it.
 *
 * DevHub has two ways to stop showing a terminal and they must not be
 * confused, because only one of them destroys work. Detaching lets go of the
 * client: the page went away, the surface was swapped, or DevHub is quitting.
 * Closing ends the Workspace's terminal PTYs: the person closed that
 * particular workspace (`main/pane/treeLayout.ts`, `endWorkspaceTerminals`,
 * held in `treeLayout.test.ts`).
 *
 * The whole of that distinction is whether the runtime is reached at all. A
 * detach touches clients and nothing else; there is no route from it to a
 * kill. That is what makes "quitting DevHub leaves your work
 * running" a property of the code's shape rather than a promise in a comment,
 * and it is what these tests hold in place.
 */

import { describe, expect, it, vi } from "vitest";
import {
  TerminalSurfaces,
  terminalFailureFromPort,
} from "../../src/main/terminal/surfaces";
import type { TmuxTerminalRuntime } from "../../src/main/terminal/tmux";
import type { AttachmentManager } from "../../src/main/terminal/attachments";
import { portFailure } from "../../src/main/terminal/ports";
import { bothRead } from "../../src/model/refusal";
import { APP_ERROR_SUMMARY } from "../../src/model/failureCatalogue";
import { fakeOf } from "../../src/model/fake.testKit";
import type { Answers } from "../../src/model/fake.testKit";

/** The surfaces over `attachments`, and the way they reach a machine's runtime. */
function surfacesWith(attachments: Answers<AttachmentManager>) {
  const runtimeFor = vi.fn<() => Promise<TmuxTerminalRuntime>>();
  const surfaces = new TerminalSurfaces({
    runtimeFor,
    attachments: fakeOf<AttachmentManager>("AttachmentManager", attachments),
  });
  return { surfaces, runtimeFor };
}

describe("letting go of a terminal", () => {
  it("detaches every client and asks the runtime for nothing", () => {
    // This is the quit path. The shutdown's "detach the terminals" step
    // (`shell/lifecycle.ts`, the terminal service's `dispose`) calls exactly this, and
    // if it could reach the runtime, quitting DevHub would end the sessions
    // that are the entire reason the runtime exists.
    const detachAll = vi.fn();
    const { surfaces, runtimeFor } = surfacesWith({ detachAll });

    surfaces.detachAll();

    expect(detachAll).toHaveBeenCalledOnce();
    expect(runtimeFor).not.toHaveBeenCalled();
  });

  it("lets go of one page's surfaces without ending anything", () => {
    const detachView = vi.fn();
    const { surfaces, runtimeFor } = surfacesWith({ detachView });

    surfaces.detachView("overlay");

    expect(detachView).toHaveBeenCalledWith("overlay");
    expect(runtimeFor).not.toHaveBeenCalled();
  });
});

/**
 * What a failure is *called* when it reaches a person.
 *
 * This is the one place a provider-level reason becomes the wire's vocabulary,
 * so it is the one place a condition can be given the wrong name — and a wrong
 * name here is expensive in a way a wrong message usually is not. Somebody told
 * "the terminal runtime is unavailable" goes and looks at tmux. If what
 * actually happened is that their worktree folder was removed, or that a
 * command ran out of its three seconds while the runtime answered every other
 * one, they are looking in a place where nothing is wrong.
 */
describe("naming a runtime failure for the person who reads it", () => {
  it("blames the folder, not the runtime, when the root is gone", () => {
    expect(terminalFailureFromPort(portFailure("root_missing")).code).toBe(
      "workspace_root_missing",
    );
    expect(terminalFailureFromPort(portFailure("root_inaccessible")).code).toBe(
      "workspace_root_inaccessible",
    );
  });

  /**
   * Removing a worktree deletes the folder before the workspace it held is
   * closed, so for a moment the workspace is open and its root is not there.
   * A terminal operation landing in that window is what produced the report:
   * an error, on a close that worked, naming the runtime.
   */
  it("does not call a missing folder an unavailable runtime", () => {
    expect(terminalFailureFromPort(portFailure("root_missing")).code).not.toBe(
      "runtime_unavailable",
    );
  });

  it("keeps a timeout apart from a runtime that is not there", () => {
    expect(terminalFailureFromPort(portFailure("timed_out")).code).toBe(
      "runtime_timed_out",
    );
    expect(terminalFailureFromPort(portFailure("unavailable")).code).toBe(
      "runtime_unavailable",
    );
  });

  it("says a version it cannot work with is a version, not an absence", () => {
    expect(terminalFailureFromPort(portFailure("incompatible")).code).toBe(
      "runtime_incompatible",
    );
  });

  /**
   * A socket tmux cannot use is drawn under its own title, never as a
   * conflict: there was no server on the other end to be another DevHub's.
   */
  it("gives a socket tmux cannot use its own title, and calls it the runtime not being there", () => {
    const tooLong = portFailure("socket_path_too_long", {
      reason: bothRead(
        "/tmp/x/tmux-501/devhub is 120 bytes; macOS allows 103 and Linux 107. Set TMUX_TMPDIR to a shorter directory.",
      ),
    });
    expect(tooLong.wire.code).toBe("terminal_socket_path_too_long");
    expect(APP_ERROR_SUMMARY[tooLong.wire.code]).toBe(
      "DevHub のデータフォルダのパスが長すぎるため、ターミナルを起動できません。",
    );
    expect(tooLong.wire.detail).toBe(tooLong.reason?.shown);
    expect(portFailure("socket_unusable").wire.code).toBe(
      "terminal_socket_unusable",
    );
    for (const code of ["socket_path_too_long", "socket_unusable"] as const) {
      const drawn = terminalFailureFromPort(
        portFailure(code, { reason: bothRead("which socket, and why") }),
      );
      expect(drawn.code).toBe("runtime_unavailable");
      expect(drawn.summary).toBe("which socket, and why");
    }
  });

  /** Unchanged, and the reason lifecycle code can still tell an abort apart. */
  it("still reports a cancelled operation as a stale target", () => {
    expect(terminalFailureFromPort(portFailure("cancelled")).code).toBe(
      "stale_target",
    );
    expect(terminalFailureFromPort(portFailure("conflict")).code).toBe(
      "session_unavailable",
    );
  });
});
