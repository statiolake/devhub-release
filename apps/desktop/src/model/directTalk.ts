/**
 * The one name of the person talking with a member directly, past the
 * Orchestrator (`TaskAgentWire.directTalk`, `docs/orchestrator.md`): every
 * word for it — the conversation's switch, the task's state on the board,
 * the board's end button, the CLI's help, the charter, the notices to a
 * member and to the leader — is built from `DIRECT_TALK`, so it is said one
 * way everywhere.
 */

/** The name itself. */
export const DIRECT_TALK = "直接会話";

/** The conversation's switch for it (the status bar, the phone's sheet). */
export const DIRECT_TALK_MODE = `${DIRECT_TALK}モード`;

/** A task's state while it holds (`TaskStateKind` `direct`). */
export const DIRECT_TALK_STATE = `${DIRECT_TALK}中`;

/** What it does to the Orchestrator's words meanwhile. */
export const HOLDS_THE_REST = "Orchestrator からの指示を保留中";

/** The board's button that ends it. */
export const DIRECT_TALK_END = `${DIRECT_TALK}を終了`;
