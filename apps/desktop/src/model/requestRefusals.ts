/**
 * What a request that was refused is answered with, by who refused it: the
 * settings, the model, an Agent's port, or a file that could not be looked at.
 */

import { terminalAgentRefusal } from "./turns.js";
import {
  errorWireAt,
  NamedFailure,
  namedFailureAt,
  withDetail,
  withReason,
  withSummary,
} from "./failure.js";
import { DomainErrorCode } from "./domainError.js";
import type { AgentFailureCode } from "./agentFailure.js";
import { type AppErrorCode, type AppError } from "./appError.js";
import type { ConfigDiagnostic } from "./configError.js";
import { diagnosticText } from "./diagnosticReason.js";
import type { PortRefusal } from "./intents.js";
import { spelled } from "./tomlPath.js";

/**
 * The Agent port's word for a refusal, as the app-wide alert says it.
 *
 * Total, so a new `AgentFailureCode` is a compile error here rather than a
 * failure that quietly reads as "the agent runtime is unavailable" again.
 * `agent_profile_unavailable` has a sentence of its own because a launch can
 * be refused for it before there is any row to draw it on — a profile asking
 * for a presentation it cannot have yet — and "the agent runtime is
 * unavailable" would send the reader to a runtime that was fine.
 */
function agentRefusalCode(failure: AgentFailureCode): AppErrorCode {
  switch (failure) {
    case "tmux_command_failed":
      return "tmux_command_failed";
    case "tmux_command_timed_out":
      return "tmux_command_timed_out";
    case "tmux_session_conflict":
      return "tmux_session_conflict";
    case "workspace_unavailable":
      return "workspace_unavailable";
    case "request_refused":
    case "declined":
      return "request_refused";
    case "agent_profile_unavailable":
      return "agent_profile_unavailable";
    case "agent_runtime_unavailable":
      return "agent_runtime_unavailable";
    case "conversation_host_lost":
    case "conversation_protocol_mismatch":
    case "conversation_not_signed_in":
    case "conversation_refused":
    case "conversation_failed":
    case "conversation_release_failed":
    case "conversation_not_moved":
    case "machine_sign_in":
    case "not_started":
      // A conversation's failure, its machine's sign-in, or a launch an
      // earlier run left, is what an Agent's row says, never the refusal of a
      // port call.
      throw new Error(
        `${failure} is what an Agent's row says, not a port refusal`,
      );
  }
}

/**
 * `settings.toml` could not be used, said as itself: which file, which key
 * and why — the one thing a person can go and fix, where the failures that
 * follow from it (anything that needs settings) would only say that something
 * is unavailable.
 *
 * `instead` is what DevHub is doing instead, in a sentence of whoever runs
 * on it (`RunningSettings`), because the same refusal means two different
 * things: at launch there is no file's settings to run on, and later the
 * last settings accepted stay in effect.
 */
export function settingsRefused(
  file: string,
  diagnostic: ConfigDiagnostic,
  instead: string,
): AppError {
  // Its code is for a bug report.
  console.error(
    `[devhub] settings refused: ${file}: ${diagnostic.code}${diagnostic.path === undefined ? "" : ` at ${spelled(diagnostic.path)}`}`,
  );
  return withDetail(
    errorWireAt("settings_refused"),
    `${file}: ${diagnosticText(diagnostic)}${instead}`,
  );
}

/**
 * The model's refusal of a request, as the person is told it.
 *
 * `DomainError` is the model's own vocabulary, which parsers branch on (a
 * record that is not valid, a remote that is not a repository). Where one
 * refuses a request, this is the one place it becomes words: the coordinator
 * raises its domain refusals through here, and converts the ones its model
 * threw here too, so the same refusal reads the same way whichever raised it.
 */
export function domainRefusal(
  code: DomainErrorCode,
  detail?: string,
): NamedFailure {
  return namedFailureAt(
    domainRefusalCode(code),
    detail ?? domainRefusalWords(code),
  );
}

/**
 * The words of a domain refusal whose code alone would leave the person
 * guessing; undefined where the code says it.
 */
function domainRefusalWords(code: DomainErrorCode): string | undefined {
  switch (code) {
    case DomainErrorCode.TerminalAgentUnmanageable:
      return terminalAgentRefusal(
        "Orchestrator の管理下に置くことはできません",
      );
    case DomainErrorCode.ScratchCannotClose:
      return "Scratch は今日のフォルダで、閉じられません。";
    case DomainErrorCode.OrchestratorCannotClose:
      return "リーダーのワークスペースは Orchestrator の行そのもので、閉じられません。ふつうのワークスペースにするには、リーダーを止めてから、設定の orchestrator.root を別のフォルダにしてください。";
    case DomainErrorCode.AgentClosing:
      return "このエージェントは、いま閉じているところです。閉じられなかったときは、その行に理由が出ます。";
    default:
      return undefined;
  }
}

function domainRefusalCode(code: DomainErrorCode): AppErrorCode {
  switch (code) {
    case DomainErrorCode.UnknownWorkspace:
    case DomainErrorCode.UnknownAgent:
      return "unknown_context";
    case DomainErrorCode.WorkspaceUnavailable:
      return "workspace_unavailable";
    case DomainErrorCode.WorkspaceClosing:
      return "workspace_closing";
    case DomainErrorCode.WorkspaceClosingFailed:
      return "workspace_close_failed";
    case DomainErrorCode.AgentClosing:
    case DomainErrorCode.ScratchCannotClose:
    case DomainErrorCode.OrchestratorCannotClose:
      return "request_refused";
    // The one domain refusal about a profile is a launch asking for what the
    // profile cannot be, and it reads as the launch-time one does.
    case DomainErrorCode.InvalidProfile:
      return "agent_profile_unavailable";
    default:
      return "invalid_intent";
  }
}

/**
 * The Agent port's refusal, in its own name.
 *
 * Which refusal it was is the whole difference between a sentence a person
 * can act on and a catch-all: a session conflict and a tmux that is not there
 * are two different things to go and do, and both used to arrive as "the
 * agent runtime is unavailable".
 */
export function agentRefusal({
  code,
  reason,
  secret,
}: PortRefusal): NamedFailure {
  return new NamedFailure({
    ...withReason(errorWireAt(agentRefusalCode(code)), reason),
    ...(secret === undefined ? {} : { secret }),
    // They know (`Declined`): whoever asked is told, and it is no notice.
    ...(code === "declined" ? { reported: true } : {}),
  });
}

/**
 * A file a link named that DevHub could not *look at* — the machine, its
 * connection or a probe failed — said as that and never as "not found": it
 * may well be there. `channel` names what failed.
 */
export function fileUncheckable(
  path: string,
  channel: string,
  reason: string,
): NamedFailure {
  return new NamedFailure(
    withDetail(
      withSummary(
        errorWireAt("workspace_unavailable"),
        `${path} を確認できませんでした: ${channel} が応答しませんでした`,
      ),
      `${reason} — ファイルは確認していないので、存在する可能性があります。もう一度リンクを試し、同じように失敗する場合は ${channel} に再接続してください。`,
    ),
  );
}
