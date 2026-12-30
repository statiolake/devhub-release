/** The Agents DevHub tells apart when one runs a verb: the leader, a member of a task, any other. */
export const AGENT_CALLERS = ["leader", "member", "agent"] as const;

/** Where a verb about the caller itself is run. */
export const FROM_ITS_OWN_PANE = "エージェント自身のペーンから実行してください";
