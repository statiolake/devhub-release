/**
 * The one name of the person talking with a member directly, past the
 * Orchestrator (`docs/orchestrator.md`): every word for it is built from
 * `DIRECT_TALK`, so it is said one way everywhere.
 */

export const DIRECT_TALK = "直接会話";

/** The conversation's switch for it (the status bar, the phone's sheet). */
export const DIRECT_TALK_MODE = `${DIRECT_TALK}モード`;

/** A task's state while it holds (`TaskStateKind` `direct`). */
export const DIRECT_TALK_STATE = `${DIRECT_TALK}中`;

export const HOLDS_THE_REST = "Orchestrator からの指示を保留";
export const HOLDING_THE_REST = `${HOLDS_THE_REST}中`;

export const DIRECT_TALK_END = `${DIRECT_TALK}を終了`;
