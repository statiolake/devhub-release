/**
 * What a failure is, in every process, and as it crosses between them
 * (`AppError`), and its codes. What is said of each kind of one is
 * `failureCatalogue.ts`'s; it is made and read with `failure.ts`.
 */

import type { Result } from "./result.js";
/**
 * The buttons a failure's code offers wherever it is drawn: `open_settings`
 * opens DevHub's settings, `open_microphone_settings` System Settings at
 * Privacy & Security → Microphone. A retry is not one of them: what trying
 * again means is the caller's, and it offers it as an action of its own
 * (`main/shell/noticeBoard.ts`).
 */
export const APP_ERROR_ACTIONS = [
  "open_settings",
  "open_microphone_settings",
] as const;
export type AppErrorAction = (typeof APP_ERROR_ACTIONS)[number];
export type AppErrorCode =
  | "invalid_intent"
  | "request_refused"
  /** An operation that did not come about, for a reason its raiser worded (`errorWire`). */
  | "operation_failed"
  | "unknown_context"
  | "workspace_unavailable"
  | "workspace_closing"
  | "workspace_close_failed"
  | "operation_pending"
  | "persistence_degraded"
  /**
   * Something DevHub did not expect failed: the catch-all. Its title says
   * what failed where the raiser knows, and its detail is always the cause's
   * own words, which are never drawn (`errorWire`, `drawnFailure`).
   */
  | "unexpected_failure"
  /**
   * `settings.toml` could not be used: it would not read, would not parse,
   * or said something DevHub refuses.
   *
   * Its own code because it is the cause of everything that needs settings
   * failing after it, and a person told only that something failed is told
   * the consequence and not the file, the key or the reason. The detail
   * says all three.
   */
  | "settings_refused"
  /**
   * A file DevHub was asked to open is not there (or is a folder): a link
   * in a conversation to a file that has gone since it was drawn. Its own
   * code so it is said as itself, and not as the catch-all, which would
   * latch every other unexplained failure behind the same identity.
   */
  | "file_not_found"
  /**
   * A theme `[appearance] theme` names is neither built in nor one of the
   * file's `[themes.*]` (`main/shell/shellTheme.ts`), or Theme: Preview… could
   * not wear the one under its cursor.
   */
  | "color_theme_unavailable"
  | "agent_not_connected"
  | "agent_exited"
  | "agent_runtime_unavailable"
  /** The profile cannot start this Agent the way it was asked to. */
  | "agent_profile_unavailable"
  | "agent_attach_timed_out"
  /** `SessionNotResumable`: the detail says which session, and why. */
  | "conversation_not_resumable"
  /**
   * `ConversationRefused`. Nothing is wrong; the person does something else
   * first.
   */
  | "conversation_refused"
  /**
   * `ConversationStopped`: it stopped taking input, or stopped before a rewind
   * or a `/resume` was over.
   */
  | "conversation_stopped"
  /** `SessionsUnreadable`. */
  | "sessions_unreadable"
  /**
   * The machine a Workspace is on did not answer, or answered in a way
   * DevHub cannot use: a host that is not reachable, a Docker that is not
   * running, a container not built or not running, a login environment it
   * could not read (`PortFailure` "unavailable", and the like).
   */
  | "machine_unavailable"
  | "machine_timed_out"
  | "machine_command_failed"
  /**
   * DevHub stopped connecting to the machine until the person signs in
   * again: its Tailscale sign-in did not finish (`signInFailure` in
   * `runtime/ssh.ts`). Not the machine gone: a sign-in that goes through
   * opens it again.
   */
  | "machine_sign_in_failed"
  | "operation_cancelled"
  /** A file or folder DevHub needs could not be read or written (`RuntimeFileError`). */
  | "file_unreadable"
  | "github_unavailable"
  | "agent_action_empty"
  | "operation_timed_out"
  /**
   * A branch was going to start from the remote's default branch, and the
   * fetch that makes that current did not work.
   *
   * Its own code because it has a second answer, the copy of `origin` already
   * on disk (`gitCheckouts.ts` says why it is the person's).
   */
  | "git_fetch_failed"
  /**
   * A workspace was closed while its machine was unreachable, so the sessions
   * on that machine are still running.
   *
   * Its own code because the close *succeeded* — the row is gone, the folder
   * is forgotten — and the one thing that did not happen is invisible from
   * here: processes on a computer this one cannot currently reach.
   */
  | "workspace_sessions_left_running"
  /** Closed by force, with something that could not be cleaned up. */
  | "closed_with_leftovers"
  /** The three of tmux: `AGENT_FAILURE_CODES`. */
  | "tmux_command_failed"
  | "tmux_command_timed_out"
  | "tmux_session_conflict"
  /**
   * tmux's socket path does not fit in a socket address (`sun_path`: 104
   * bytes on macOS, with its NUL), so no tmux client can reach a server.
   *
   * Its own code because it is no conflict: no second DevHub is there to be
   * looked for. The detail names the path, its length and the fix.
   */
  | "terminal_socket_path_too_long"
  /**
   * tmux could not use its socket or the directory it lives in — permission
   * denied, unsafe permissions, something that is not a socket — so no tmux
   * client can reach a server. The detail is tmux's own line naming the path.
   */
  | "terminal_socket_unusable"
  /**
   * The `devhub` command could not be put on a machine, or cannot reach
   * DevHub from there: its panes have no `devhub`. The detail names the
   * machine and why.
   */
  | "terminal_launcher_unavailable"
  /**
   * The state file was from an older DevHub and moving it forward changed
   * something the person did not do — a Workspace merged into another,
   * Agents removed. Nothing failed; it is said because it happened without
   * them.
   */
  | "state_migrated"
  /**
   * A Claude Agent was switched to API billing at the subscription's usage
   * limit, or back once it reset (`[claude] api_switch`). Nothing failed.
   */
  | "api_billing_switched"
  /**
   * A chord could not put an ASCII-capable input source in place
   * (`main/shell/chordInputSource.ts`). What is missing then is in
   * `docs/window-and-pages.md`.
   */
  | "input_source_unavailable"
  /**
   * A CLI's usage limits could not be read in the background
   * (`main/shell/usageReaders.ts`).
   */
  | "usage_unreadable"
  /**
   * `reopen_closed` could not bring back what was closed — its folder is
   * gone, its session cannot be resumed, its machine did not answer. The
   * detail says which and what became of the entry (`model/recentlyClosed.ts`).
   */
  | "closed_not_reopened"
  /**
   * Attach Container… could not list or attach a container on the
   * Workspace's machine: no `docker`, a daemon that does not answer, a
   * container that is gone or mounts nothing of the folder. The detail
   * says which, in Docker's words and naming the machine.
   */
  | "container_unavailable"
  /**
   * A `devhub:` link opened from outside DevHub — Slack, Notes, a browser
   * (`main/shell/openFromUrl.ts`) — leads nowhere: it does not read as a
   * link, or names nothing open, or an Agent that is gone. The detail says
   * which, in one sentence.
   */
  | "link_unavailable"
  /**
   * A file DevHub does not open in a browser
   * (`main/shell/fileInBrowser.ts`): not HTML, outside the Workspace's
   * folder, in a folder not trusted, or on another machine. The detail says
   * which, and what would let it open.
   */
  | "file_not_opened";

export const APP_ERROR_MODULES = [
  "app",
  "config",
  "state",
  "editor",
  "bridge",
  "agent",
  "terminal",
  "settings",
  "diagnostics",
] as const;
export type AppErrorModule = (typeof APP_ERROR_MODULES)[number];
export interface AppError {
  /**
   * The reference no value is registered at, which is why it failed (never
   * a value): main says it as that, with the button that registers it
   * (`SecretDesk`), and the request goes on once it is.
   */
  readonly secret?: string;
  readonly actions: readonly AppErrorAction[];
  readonly code: AppErrorCode;
  /**
   * Why, as its raiser said it. Whether it is drawn is its code's to say
   * (`APP_ERROR_NOTICE`, `raw`): what the person is given of a failure is
   * read with `drawnFailure` (`model/failure.ts`), never from here.
   */
  readonly detail?: string | null;
  /** `detail` for the row of the setting it is about (`Refusal.atRow`). */
  readonly atRow?: string;
  /** What the program itself said beside `detail`: never drawn. */
  readonly technical?: string;
  readonly module: AppErrorModule;
  readonly runtimeVersion: string;
  readonly summary: string;
  /** `summary` is its raiser's own, not its code's title (`withSummary`). */
  readonly titled?: true;
  readonly timestampMs: number;
  /**
   * Main has already drawn this failure where its subject is — the Agent's
   * pane, the Workspace's row, the machine's condition, or the app notice —
   * and hands it to the request that was waiting only so that it is answered
   * in the same words. Whoever receives it reads it and does not raise it
   * again: that would be a second notice for one failure. So with `Declined`
   * (`docs/page-notices.md`, "A person's own no is no notice").
   */
  readonly reported?: true;
}

/**
 * What a state says that main has to read from elsewhere (the settings' file
 * and the programs it names, the store of secrets): what was read last, or
 * why it could not be.
 */
export type Readout<T> = Result<T, AppError>;
