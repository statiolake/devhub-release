/**
 * Something asked for that is not there yet, an Agent (`AgentLaunch`) or a
 * Workspace (`WorkspaceState`): it is being made, or it could not be, and
 * stays saying why until it is tried again or closed. It is on its row from
 * the ask, and has what it was asked for with (`AgentAsk`, `WorkspaceAsk`)
 * until it is there. A DevHub that starts is making nothing: what was not
 * there when the last one ended comes back as `failed`.
 */
export type Making<UnderWay extends object, Failed extends object = object> =
  | ({ readonly kind: "under_way" } & UnderWay)
  | ({ readonly kind: "failed" } & Failed);
