/** What a tmux socket looks like before DevHub is allowed to adopt it. */
export interface SocketPreflight {
  readonly requestedSocketName: string;
  /**
   * `target_absent`: no server there. `target_devhub_empty`: a DevHub server
   * with no sessions. `marked_sessions`: DevHub sessions from another run.
   * `wrong_marker`: somebody else's tmux server.
   */
  readonly state:
    | "not_checked"
    | "target_absent"
    | "target_devhub_empty"
    | "wrong_marker"
    | "marked_sessions";
  /** What the person is deciding about, so it travels with the state. */
  readonly ownedSessionCount: number;
  readonly unknownSessionCount: number;
}

/** Said where the new socket holds none of DevHub's sessions. */
export const SOCKET_MOVES_SESSIONS = "現在のセッションは閉じてそこに作り直す";
