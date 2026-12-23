export enum DomainErrorCode {
  InvalidId = "INVALID_ID",
  InvalidPath = "INVALID_PATH",
  InvalidHost = "INVALID_HOST",
  InvalidRemote = "INVALID_REMOTE",
  InvalidDisplayName = "INVALID_DISPLAY_NAME",
  InvalidOrdinal = "INVALID_ORDINAL",
  InvalidBusyCount = "INVALID_BUSY_COUNT",
  DuplicateWorkspace = "DUPLICATE_WORKSPACE",
  DuplicateWorkspaceRoot = "DUPLICATE_WORKSPACE_ROOT",
  DuplicateAgent = "DUPLICATE_AGENT",
  UnknownWorkspace = "UNKNOWN_WORKSPACE",
  UnknownAgent = "UNKNOWN_AGENT",
  WorkspaceUnavailable = "WORKSPACE_UNAVAILABLE",
  ScratchCannotClose = "SCRATCH_CANNOT_CLOSE",
  OrchestratorCannotClose = "ORCHESTRATOR_CANNOT_CLOSE",
  InvalidProfile = "INVALID_PROFILE",
  AgentWorkspaceMismatch = "AGENT_WORKSPACE_MISMATCH",
  WorkspaceNotUnavailable = "WORKSPACE_NOT_UNAVAILABLE",
  InvalidAgentControlTransition = "INVALID_AGENT_CONTROL_TRANSITION",
  WorkspaceHasLiveAgents = "WORKSPACE_HAS_LIVE_AGENTS",
  WorkspaceClosing = "WORKSPACE_CLOSING",
  WorkspaceClosingFailed = "WORKSPACE_CLOSING_FAILED",
  AgentClosing = "AGENT_CLOSING",
  InvalidSidebarWidth = "INVALID_SIDEBAR_WIDTH",
  InvalidTerminalZoom = "INVALID_TERMINAL_ZOOM",
  InvalidSmartButtonsOffset = "INVALID_SMART_BUTTONS_OFFSET",
  InvalidMetadata = "INVALID_METADATA",
  InvalidContainer = "INVALID_CONTAINER",
  /** A terminal Agent put under the orchestrator's management (`Agent.setManaged`). */
  TerminalAgentUnmanageable = "TERMINAL_AGENT_UNMANAGEABLE",
}

/**
 * A domain operation failure. The code is stable; no provider or user content
 * is ever stored on it.
 */
export class DomainError extends Error {
  constructor(readonly code: DomainErrorCode) {
    super(code);
    this.name = "DomainError";
  }
}

export function invalid(code: DomainErrorCode): DomainError {
  return new DomainError(code);
}
