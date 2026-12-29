/**
 * What a failure is, in every process, and as it crosses between them
 * (`AppError`), and its codes. What is said of each kind of one is
 * `failureCatalogue.ts`'s; it is made and read with `failure.ts`.
 */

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
   * file's `[themes.*]` (`main/shell/shellTheme.ts`), or Theme: Preview…
   * could not wear the one under its cursor.
   *
   * Its own code because the consequence is a fallback and not a failed
   * action: DevHub wears its own theme for that half instead. Said once per
   * name.
   */
  | "color_theme_unavailable"
  /** The Agent Surface has no live channel to its Agent. */
  | "agent_not_connected"
  /** The Agent is gone: it ended, or something ended it. */
  | "agent_exited"
  /** The Agent runtime is not answering, so no Agent can be started. */
  | "agent_runtime_unavailable"
  /** The profile cannot start this Agent the way it was asked to. */
  | "agent_profile_unavailable"
  /** The Agent Surface asked to attach and got no answer in time. */
  | "agent_attach_timed_out"
  /**
   * A session DevHub was asked to go on with cannot be gone on with: a GUI
   * Agent's CLI has not named one yet, which Claude session a terminal
   * Agent is in cannot be told, the one a `/resume` names is not there.
   * The detail says which (`SessionNotResumable`).
   */
  | "conversation_not_resumable"
  /**
   * A GUI Agent's conversation will not take what it was asked, and says
   * why: a turn is running, it is being taken back, a held message is open
   * to change or already gone, its CLI cannot take turns back
   * (`ConversationRefused`). Nothing is wrong; the person does something
   * else first.
   */
  | "conversation_refused"
  /**
   * A GUI Agent's conversation stopped while, or before, it was asked
   * something: it stopped taking input, or it stopped before a rewind or a
   * `/resume` was over (`ConversationStopped`).
   */
  | "conversation_stopped"
  /**
   * What a CLI keeps of its sessions on the Workspace's machine could not be
   * read: the machine did not answer, the CLI would not list them, or a
   * file is not in the shape the CLI writes it in (`SessionsUnreadable`).
   */
  | "sessions_unreadable"
  /**
   * The machine a Workspace is on did not answer, or answered in a way
   * DevHub cannot use: a host that is not reachable, a Docker that is not
   * running, a container not built or not running, a login environment it
   * could not read (`PortFailure` "unavailable", and the like).
   */
  | "machine_unavailable"
  /** The machine did not answer DevHub's command inside its bound. */
  | "machine_timed_out"
  /** The machine ran DevHub's command and refused it. */
  | "machine_command_failed"
  /**
   * DevHub stopped connecting to the machine until the person signs in
   * again: its Tailscale sign-in did not finish (`signInFailure` in
   * `runtime/ssh.ts`). Not the machine gone: a sign-in that goes through
   * opens it again.
   */
  | "machine_sign_in_failed"
  /** What was asked was cancelled before it finished. */
  | "operation_cancelled"
  /** A file or folder DevHub needs could not be read or written (`RuntimeFileError`). */
  | "file_unreadable"
  /** GitHub did not give DevHub what it asked for (`GitHubUnavailable`). */
  | "github_unavailable"
  /** An agent action's wording is empty, so there is nothing to send. */
  | "agent_action_empty"
  /**
   * An extension's version DevHub will not install or allow, and why, in
   * the person's words (`InstallRefused`): its own code so the refusal is
   * said as itself, never under the catch-all's "request failed".
   */
  /** A request DevHub accepted never reached an answer. */
  | "operation_timed_out"
  /**
   * A branch was going to start from the remote's default branch, and the
   * fetch that makes that current did not work.
   *
   * Its own code because it is the one failure here with a second answer: the
   * copy of `origin` already on disk is usable, and whether to start from
   * something that may be days old is the person's decision, not DevHub's.
   */
  | "git_fetch_failed"
  /**
   * A workspace was closed while its machine was unreachable, so the sessions
   * on that machine are still running.
   *
   * Its own code because the close *succeeded* — the row is gone, the folder
   * is forgotten — and the one thing that did not happen is invisible from
   * here: processes on a computer this one cannot currently reach. A close
   * that stayed stuck instead was the old behaviour and the worse one; a
   * close that completed and said nothing would be worse still.
   */
  | "workspace_sessions_left_running"
  /** tmux ran DevHub's command and refused it. */
  | "tmux_command_failed"
  /** tmux did not answer DevHub's command inside its bound. */
  | "tmux_command_timed_out"
  /** The session DevHub needs is not the session that is there. */
  | "tmux_session_conflict"
  /**
   * tmux's socket path does not fit in a socket address (`sun_path`: 104
   * bytes on macOS, with its NUL), so no tmux client can reach a server.
   *
   * Its own code because it used to be read as a conflict — "another DevHub
   * owns it" — which sent the reader looking for a second DevHub that did not
   * exist. The detail names the path, its length and the fix.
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
   * A chord could not put an ASCII-capable input source in place, so with an
   * input method on, a chord's second key goes to the input method instead
   * (`main/shell/chordInputSource.ts`).
   *
   * Its own code because, like the settings file, the consequence is a
   * missing feature and not a failed action: chords still work while the
   * input source is already ASCII-capable, and only this one thing is gone.
   * Said once; DevHub does not try again until it is started again.
   */
  | "input_source_unavailable"
  /**
   * A CLI's usage limits could not be read in the background
   * (`main/shell/usageReaders.ts`): its process would not start or stopped,
   * it refused the request, or it answered in a shape DevHub does not read.
   *
   * Its own code because, like the input source, the consequence is a
   * missing reading and not a failed action: the Sidebar goes on with what
   * GUI Agents report. Said once per run of failures; the next reading
   * asks again.
   */
  | "usage_unreadable"
  /**
   * `Cmd+Q Shift+T` could not bring back what was closed — its folder is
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
  readonly timestampMs: number;
  /**
   * Main has already drawn this failure where its subject is — the Agent's
   * pane, the Workspace's row, the machine's condition, or the app notice —
   * and hands it to the request that was waiting only so that it is answered
   * in the same words. Whoever receives it reads it and does not raise it
   * again: that would be a second notice for one failure.
   */
  readonly reported?: true;
}

/**
 * What a state says that main has to read from elsewhere (the settings' file
 * and the programs it names, the store of secrets): what was read last, or
 * why it could not be.
 */
export type Readout<T> = { readonly value: T } | { readonly unread: AppError };
