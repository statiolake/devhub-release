/**
 * Detaching lets go of the client; closing ends the Workspace's terminal PTYs
 * (`main/pane/treeLayout.ts`, held in `treeLayout.test.ts`). There is no route
 * from a detach to a kill.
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
    // The quit path (`shell/lifecycle.ts`, the terminal service's `dispose`): could it
    // reach the runtime, quitting DevHub could end the sessions.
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
 * A wrong name sends the person to look where nothing is wrong: at tmux, when
 * their worktree's folder was removed or one command ran out of its time.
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
   * Removing a worktree deletes the folder before the Workspace it held is
   * closed, so for a moment the Workspace is open and its root is not there.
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
   * Never a conflict: there was no server on the other end to be another
   * DevHub's.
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

  /** Lifecycle code tells an abort apart by it. */
  it("still reports a cancelled operation as a stale target", () => {
    expect(terminalFailureFromPort(portFailure("cancelled")).code).toBe(
      "stale_target",
    );
    expect(terminalFailureFromPort(portFailure("conflict")).code).toBe(
      "session_unavailable",
    );
  });
});
