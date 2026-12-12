/**
 * Every terminal Agent, in one region of the window's document; every GUI
 * Agent in another (`ConversationsApp`, laid exactly where this one is). The
 * region with the Agent on screen is shown and has the keys; an Agent's pane
 * is in one or the other by its presentation, its failure and its buttons
 * with it.
 *
 * A streaming conversation once took this thread from the terminal Agents
 * (over ten seconds for a key to echo), which is why they were two pages.
 * In one document they share a thread, and what made a conversation heavy —
 * its Markdown, colouring and diagrams — is drawn off it (`conversation/render`,
 * `docs/process-model.md`).
 *
 * # Why one region and not one per Agent
 *
 * An Agent's pane is a terminal surface attached to a tmux session that
 * lives on its machine. The terminal is cheap and the session is not drawn at
 * all while it is hidden, so every running Agent is mounted here, all the
 * time, and the selection decides which of them is not `hidden`. Coming back
 * to an Agent is unhiding a pane, with its scrollback.
 *
 * The frames already arrive per surface — `channelId` is the routing key in
 * `preload/terminal.ts` — so hosting every Agent here costs the transport
 * nothing.
 *
 * # Where this region is
 *
 * Over the whole content area when an Agent is what is selected, and the
 * trailing share of it when one is open beside its editor: a rectangle the
 * layout computes (`model/windowLayout.ts`, `agentsRect`). This region does
 * not lay out a split and has no idea it is in one. Nothing here reads
 * `window.innerWidth`: the window is the document's, and the region's own
 * box is its element's.
 *
 * # Its contract with main
 *
 * - **reads**: the snapshot (the running Agents, the selection, each Agent's
 *   `failure` and `injection`, where the Smart Buttons were dragged), the
 *   appearance (the terminal's font and theme), the repository status and the
 *   agent actions (what the Smart Buttons offer), and the command line.
 * - **is pushed**: `snapshotChanged`, `appearanceChanged`, `themeChanged`,
 *   `repositoryStatusChanged`, `agentActionsChanged`.
 * - **asks**: the terminal channels (`ipc/terminal.ts`), `dispatch`,
 *   `runAgentAction`, `openModal` (an injection to review), `writeClipboard` (OSC 52,
 *   which cannot go through `navigator.clipboard` because that is gated on the
 *   document being focused and a PTY writes at a moment nobody chose).
 * - **draws no failure it raised**: what goes wrong here is handed to main and
 *   drawn on the `toasts` view. An Agent's *own* failure is not that — it is a
 *   fact about that Agent, read off the projection, and it is drawn over that
 *   Agent's pane because that is where its subject is.
 */

import { useCallback, useEffect, useState } from "react";
import type { AgentPresentationWire } from "../../ipc/appShell";
import { AgentsProvider } from "./AgentsContext";
import { useAgents } from "./AgentsContext";
import { AgentPane } from "./AgentPane";
import { AgentsDevhubLinks } from "./devhubLinks";
import { OrchestratorBoard, OrchestratorStart } from "./OrchestratorScreen";
import { onConversationsPage, useOrchestratorFocus } from "./orchestratorFocus";
import { ForkGroup, ForkPaneHeader } from "./OrchestratorForks";
import { shellBridge } from "../window/bridge";
import "./orchestrator.css";

export function AgentsApp() {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <Panes presentation="tui" />
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

/** The GUI Agents' page: their conversations, and nothing of the Orchestrator's board. */
export function ConversationsApp() {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <Panes presentation="gui" />
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

/**
 * The panes, once there is a projection to say which Agents there are.
 *
 * Nothing is drawn before that — not a spinner. This view is only ever on
 * screen when an Agent is selected, and an Agent cannot be selected before the
 * projection that names it has arrived, so "loading" here is a state nobody
 * can see.
 */
function Panes({
  presentation,
}: {
  readonly presentation: AgentPresentationWire;
}) {
  const { state, appearance, board, reportFailure } = useAgents();
  /**
   * The fork of the orchestrator whose transcript fills the Orchestrator's
   * pane (`OrchestratorForks`): this page's own, as a maximized subagent is
   * its pane's. Undefined: the orchestrator's conversation.
   */
  const [openFork, setOpenFork] = useState<string | undefined>(undefined);
  const back = useCallback(() => setOpenFork(undefined), []);
  const layoutKind =
    state.status === "ready" ? state.snapshot.layout.kind : undefined;
  // Away from the Orchestrator row and back is its conversation again.
  useEffect(() => {
    if (layoutKind !== "orchestrator") setOpenFork(undefined);
  }, [layoutKind]);
  // `Cmd+Q O` to a GUI orchestrator's conversation, which is this page's
  // when it is the Conversations page; the Agents page's board answers it
  // there (`OrchestratorBoard`).
  useOrchestratorFocus(
    presentation === "gui" ? onConversationsPage : undefined,
  );
  if (state.status !== "ready") return null;
  const layout = state.snapshot.layout;
  // Which Agent is on screen is the projection's answer, read the one way it
  // is read everywhere: off `layout`, which is already the single answer to
  // "what is in the content area". Asking the selection separately would be a
  // second reading of the same fact, free to disagree with the first.
  const activeKey =
    layout.kind === "agent" ||
    layout.kind === "split" ||
    layout.kind === "orchestrator"
      ? layout.agentKey
      : undefined;
  // The Orchestrator row: the board on the left, the orchestrator agent's own
  // pane (from the same pool) on the right. The pane stays the second child
  // either way, so selecting the row moves no pane out of the pool. The board
  // is this region's; a GUI orchestrator agent's pane is the Conversations
  // region's, laid right of the board.
  const orchestrator = layout.kind === "orchestrator" && presentation === "tui";
  // The Conversations page's half of the Orchestrator row: the orchestrator's
  // conversation, and its forks under its composer.
  const forkPane =
    layout.kind === "orchestrator" &&
    presentation === "gui" &&
    openFork !== undefined &&
    state.snapshot.workspaces.some((workspace) =>
      workspace.agents.some((agent) => agent.id === openFork),
    )
      ? openFork
      : undefined;
  const forks = board.forks ?? [];
  return (
    <div
      className="app-shell agents-page"
      data-orchestrator={orchestrator ? "true" : undefined}
    >
      {orchestrator ? <OrchestratorBoard snapshot={state.snapshot} /> : null}
      <div className="agents-main">
        {forkPane === undefined ? null : (
          <ForkPaneHeader
            fork={forks.find((one) => one.agentId === forkPane)}
            back={back}
          />
        )}
        <AgentPane
          snapshot={state.snapshot}
          appearance={appearance}
          activeKey={forkPane === undefined ? activeKey : `agent:${forkPane}`}
          presentation={presentation}
          footerExtra={(agentId) =>
            presentation === "gui" &&
            agentId === board.orchestratorAgentId &&
            forks.length > 0 ? (
              <ForkGroup
                forks={forks}
                openFork={setOpenFork}
                routeFork={(key) => {
                  void shellBridge()
                    .routeOrchestratorFork(key)
                    .catch(reportFailure);
                }}
                dropFork={(key) => {
                  void shellBridge()
                    .dropOrchestratorFork(key)
                    .catch(reportFailure);
                }}
              />
            ) : undefined
          }
        />
        {orchestrator && activeKey === undefined ? (
          <OrchestratorStart board={board} />
        ) : null}
      </div>
    </div>
  );
}
