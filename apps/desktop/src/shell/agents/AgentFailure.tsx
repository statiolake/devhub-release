import { useId, useState, type ReactNode } from "react";
import type { AgentFailureStateWire, AgentWire } from "../../ipc/appShell";
import { agentRestart } from "../../model/domain";
import {
  agentFailureSummary,
  agentFailureTitle,
} from "../components/shell/diagnosticLabel";
import { useInitialFocus } from "../picker/initialFocus";
import { useAgents } from "./AgentsContext";
import { devhub } from "./client";

/**
 * A failure about the Agent on screen, over the Agent on screen.
 *
 * **One surface for every failure an Agent has**, a GUI Agent's conversation
 * or a terminal Agent's runtime alike: a sheet in the middle of the pane, over
 * the pane dimmed, so what the Agent said up to the failure stays in view
 * behind it — for a CLI that could not sign in, what it said is the reason.
 * It covers this pane and nothing else: the Sidebar, the workbench and every
 * other Agent stay usable.
 *
 * It says what failed (the title), the code's own sentence and the detail the
 * raising site carried — the CLI's words and the fix — and offers:
 *
 * - **Retry**, the primary action, for a conversation DevHub stopped
 *   following because its machine failed it (`retryable`) — one that
 *   reached it other than through the host's link, which is lost instead
 *   and followed again by the round. The failure is cleared and the round
 *   follows the journal again (`AgentConversation.followAgain`). It says it
 *   is retrying, and takes no second press, until the round's reading takes
 *   the sheet away — or brings it back, with the new reason, if following
 *   failed again. A request that was refused is handed to the page's root
 *   and Retry is offered again.
 * - **Retry**, the primary action, for an Agent whose machine is held for a
 *   Tailscale sign-in (`machine_sign_in`) or whose start failed there
 *   (`notStarted`): `retry_agent_start`, main's to answer — it signs in
 *   again where the last sign-in did not finish and starts the Agent again
 *   where its start failed. While the sign-in waits the sheet stays, with
 *   its link shown whole and **Open Sign-In Page**, which main opens in the
 *   Workspace's browser from the machine's own copy (`open_agent_sign_in`).
 * - **Try again**, the primary action, for a GUI Agent where Restart
 *   Session can be taken (`agentRestart`, the one rule the coordinator
 *   refuses by): the same `restart_agent` as the Sidebar's menu. A CLI that
 *   stopped itself has nothing running, so nothing is asked first
 *   (`interruptsNothing`).
 * - The way out the failure has (a terminal to sign in in, or the
 *   conversation carried on in a terminal).
 * - **Dismiss**, which puts the sheet away and leaves a banner at the top of
 *   the pane that says the same thing in a line and offers the same actions.
 *
 * In that order, the primary action (Retry or Try again, never both) at the
 * right end, as the default.
 *
 * How long it stands is one rule, whatever the failure: the sheet is up from
 * the moment a failure appears until the person dismisses it; the failure
 * itself — sheet or banner — is drawn for as long as the Agent's readings say
 * it (the next reading that does not retires it); and a different failure
 * (another code or detail) is a new one, asked about with the sheet again.
 * The caller keys this component by the failure to make that so.
 */
/**
 * Why a Claude Agent on its Agent SDK backend cannot continue in the
 * terminal: Claude Code's terminal runs on the subscription, which is out
 * while the Agent is on the API key (`docs/claude-billing.md`).
 */
export const ON_SDK_TERMINAL =
  "Not while this Agent runs on the API key: Claude Code's terminal runs on the subscription, which is out until it resets.";

export function AgentFailure({
  agent,
  failure,
}: {
  readonly agent: AgentWire;
  readonly failure: AgentFailureStateWire;
}) {
  const { dispatch, reportFailure } = useAgents();
  const [dismissed, setDismissed] = useState(false);
  const [trying, setTrying] = useState(false);
  const [retrying, setRetrying] = useState(false);

  // Once asked, it stays asked: the sheet goes with the round's next reading
  // of the Agent, which has no failure until following fails again.
  const retry =
    failure.retryable === true
      ? () => {
          setRetrying(true);
          devhub()
            .conversation.followAgain(agent.id)
            .catch((error: unknown) => {
              setRetrying(false);
              reportFailure(error);
            });
        }
      : undefined;

  // Its machine held for a Tailscale sign-in, or its start failed there:
  // main signs in again where the last sign-in did not finish, starts it
  // again where its start failed, and the round puts on the pane what
  // stands now — the same sheet, with the current link, while the sign-in
  // still waits.
  const startAgain =
    failure.code === "machine_sign_in" || failure.notStarted === true
      ? () => {
          setRetrying(true);
          dispatch({ type: "retry_agent_start", agentId: agent.id })
            .catch(reportFailure)
            .finally(() => setRetrying(false));
        }
      : undefined;
  const signInUrl =
    failure.signIn?.state === "waiting" ? failure.signIn.url : undefined;
  const openSignIn =
    signInUrl === undefined
      ? undefined
      : () => {
          dispatch({ type: "open_agent_sign_in", agentId: agent.id }).catch(
            reportFailure,
          );
        };

  // A terminal Agent's failures are DevHub's with its tmux pane, not its
  // CLI's: starting the CLI again in the pane is no answer to them.
  const tryAgain =
    startAgain === undefined &&
    agent.presentation === "gui" &&
    agent.controlState.kind === "running" &&
    agentRestart(agent).kind === "available"
      ? () => {
          setTrying(true);
          dispatch({ type: "restart_agent", agentId: agent.id })
            .catch(reportFailure)
            .finally(() => setTrying(false));
        }
      : undefined;
  const continueHere = () => {
    devhub().conversation.continueInTerminal(agent.id).catch(reportFailure);
  };
  const ways = wayOut(failure, {
    openTerminal: () =>
      dispatch({
        type: "request_create_agent",
        workspaceId: agent.workspaceId,
        profileId: agent.profileId,
        presentation: "tui",
      }).catch(reportFailure),
    continueInTerminal: continueHere,
  });

  const title = agentFailureTitle(failure.code);
  // The way out, Dismiss, then the primary action at the right end: Retry
  // or Try again, never both (`agentRestart` refuses a conversation that
  // stopped, the only failure Retry is offered for).
  const actions = (
    <>
      {ways.map((way) => (
        <button
          key={way.label}
          type="button"
          className="mac-button"
          onClick={way.run}
          {...(agent.billingVia === "api_switch" && way.run === continueHere
            ? { disabled: true, title: ON_SDK_TERMINAL }
            : {})}
        >
          {way.label}
        </button>
      ))}
      {openSignIn === undefined ? null : (
        <button type="button" className="mac-button" onClick={openSignIn}>
          Open Sign-In Page
        </button>
      )}
      {dismissed ? null : (
        <button
          type="button"
          className="mac-button"
          onClick={() => setDismissed(true)}
        >
          Dismiss
        </button>
      )}
      {startAgain === undefined ? null : (
        <button
          type="button"
          className="mac-button default"
          disabled={retrying}
          onClick={startAgain}
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
      )}
      {retry === undefined ? null : (
        <button
          type="button"
          className="mac-button default"
          disabled={retrying}
          onClick={retry}
        >
          {retrying ? "Retrying…" : "Retry"}
        </button>
      )}
      {tryAgain === undefined ? null : (
        <button
          type="button"
          className="mac-button default"
          disabled={trying}
          onClick={tryAgain}
        >
          Try again
        </button>
      )}
    </>
  );

  return dismissed ? (
    <div className="mac agent-failure-banner" role="alert">
      <span className="agent-failure-banner-text">
        <strong>{title}</strong> {agentFailureSummary(failure.code)}
      </span>
      <span className="agent-failure-banner-actions">{actions}</span>
    </div>
  ) : (
    <FailureSheet
      title={title}
      summary={agentFailureSummary(failure.code)}
      detail={failure.detail}
      link={signInUrl}
      onDismiss={() => setDismissed(true)}
    >
      {actions}
    </FailureSheet>
  );
}

function FailureSheet({
  title,
  summary,
  detail,
  link,
  onDismiss,
  children,
}: {
  readonly title: string;
  readonly summary: string;
  readonly detail: string | undefined;
  /** The page the person goes to: shown whole, opened by its button. */
  readonly link?: string | undefined;
  readonly onDismiss: () => void;
  readonly children: ReactNode;
}) {
  const headingId = useId();
  const summaryId = useId();
  const sheet = useInitialFocus<HTMLElement>();
  return (
    <div className="mac-scrim mac agent-failure-scrim" role="presentation">
      <section
        ref={sheet}
        tabIndex={-1}
        className="mac-sheet picker agent-failure-sheet"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={headingId}
        aria-describedby={summaryId}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            onDismiss();
          }
        }}
      >
        <header className="picker-header">
          <div className="picker-heading">
            <h2 className="picker-title" id={headingId}>
              {title}
            </h2>
          </div>
          <p className="picker-question mac-caption" id={summaryId}>
            {summary}
          </p>
        </header>
        {detail === undefined || detail.trim().length === 0 ? null : (
          <p className="agent-failure-detail">{withCode(detail)}</p>
        )}
        {link === undefined ? null : (
          <p className="agent-failure-detail">
            <code>{link}</code>
          </p>
        )}
        <footer className="picker-footer">
          <div className="picker-actions">{children}</div>
        </footer>
      </section>
    </div>
  );
}

/** A detail's `code` spans — the commands it names — drawn as code. */
function withCode(detail: string): ReactNode {
  return detail
    .split("`")
    .map((part, index) =>
      index % 2 === 1 ? <code key={index}>{part}</code> : part,
    );
}

interface WayOut {
  readonly label: string;
  readonly run: () => void;
}

/**
 * The way out of a conversation that has stopped (design §6.1): the Agent's
 * own CLI in a terminal. Signed out is a terminal Agent from the same
 * profile, on the same machine, where the CLI's own sign-in runs; a
 * conversation DevHub cannot follow is carried on there, resuming its
 * session. A terminal Agent's failures have none: a terminal is already where
 * it is.
 */
function wayOut(
  failure: AgentFailureStateWire,
  ways: {
    readonly openTerminal: () => void;
    readonly continueInTerminal: () => void;
  },
): readonly WayOut[] {
  switch (failure.code) {
    case "conversation_not_signed_in":
      return [{ label: "Open a terminal to sign in", run: ways.openTerminal }];
    case "conversation_host_lost":
    case "conversation_protocol_mismatch":
    case "conversation_refused":
    case "conversation_failed":
      return [{ label: "Continue in terminal", run: ways.continueInTerminal }];
    default:
      return [];
  }
}
