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
 * - **reads**, from the document's Model (`model/documentModel.ts`), what
 *   each pane draws of it: the running Agents, the selection, each Agent's
 *   `failure` and `injection`, where the Smart Buttons were dragged
 *   (`AgentPane.tsx`), the appearance (the terminal's font and theme), the
 *   repository status and the agent actions (what the Smart Buttons offer),
 *   and the command line.
 * - **asks**: the terminal channels (`ipc/terminal.ts`), `dispatch`,
 *   `runAgentAction`, `openModal` (an injection to review), `writeClipboard` (OSC 52,
 *   which cannot go through `navigator.clipboard` because that is gated on the
 *   document being focused and a PTY writes at a moment nobody chose).
 * - **draws no failure it raised**: what goes wrong here is handed to main and
 *   drawn on the `toasts` view. An Agent's *own* failure is not that — it is a
 *   fact about that Agent, read off the projection, and it is drawn over that
 *   Agent's pane because that is where its subject is.
 */

import type { AgentPresentationWire } from "../../ipc/appShell";
import { AgentsProvider, useAgentsPart } from "./AgentsContext";
import { useModel } from "../model/documentModel";
import { AgentPane } from "./AgentPane";
import { AgentsDevhubLinks } from "./devhubLinks";
import { OrchestratorStart } from "./OrchestratorScreen";
import { HeldBoard } from "./HeldBoard";
import "./orchestrator.css";

export function AgentsApp({ shown }: { readonly shown: boolean }) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <Panes presentation="tui" shown={shown} />
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

/** The GUI Agents' page: their conversations. */
export function ConversationsApp({ shown }: { readonly shown: boolean }) {
  return (
    <AgentsProvider>
      <AgentsDevhubLinks>
        <Panes presentation="gui" shown={shown} />
      </AgentsDevhubLinks>
    </AgentsProvider>
  );
}

const NONE: readonly string[] = [];

/**
 * The panes, once there is a projection to say which Agents there are.
 *
 * Every Agent is held by its pane in its Workspace's tree (`PageApp`), the
 * leader by the second pane of the Orchestrator row's locked tab
 * (`LeaderPage`); this region holds none. What it draws is the Orchestrator
 * row before a Workspace is open at its folder: the board, and Start.
 */
function Panes({
  presentation,
  shown,
}: {
  readonly presentation: AgentPresentationWire;
  /** False while its region is kept but not on screen. */
  readonly shown: boolean;
}) {
  const board = useAgentsPart("board");
  const kind = useModel(["snapshot"], ({ snapshot }) => snapshot?.layout.kind);
  if (kind === undefined) return null;
  const orchestrator = kind === "orchestrator" && presentation === "tui";
  return (
    <div
      className="app-shell agents-page"
      data-orchestrator={orchestrator ? "true" : undefined}
    >
      {orchestrator ? <HeldBoard shown={shown} /> : null}
      <div className="agents-main">
        <AgentPane
          activeKey={undefined}
          presentation={presentation}
          holds={NONE}
        />
        {orchestrator ? <OrchestratorStart board={board} /> : null}
      </div>
    </div>
  );
}
