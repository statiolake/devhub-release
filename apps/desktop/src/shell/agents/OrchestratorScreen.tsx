/**
 * The Orchestrator screen's left half: three tabs — 質問 (the open questions
 * to the person, and a task opened from one, a navigation stack:
 * `navStack.ts`), ターミナル (the Orchestrator row's Workspace's terminal —
 * its editor, where `devhub <file>` in its folder opens — laid over the
 * tab's body by main, `TerminalPage`) and グラフ (the plan drawn as a
 * diagram, `planGraph.ts`, a task opened from a node the same stack).
 *
 * The right half is the orchestrator agent's own pane — an ordinary Agent
 * pane from the pool (`AgentPane`), so its conversation is exactly the one
 * every GUI Agent has. This is drawn beside it, in the same view: the
 * Orchestrator row lays the Agents view over the whole content area, and the
 * page divides it (`AgentsApp`).
 *
 * The pages read `OrchestratorBoardWire` — the tasks and the plan — and
 * writes one thing: the person's answer to a task's open question
 * (`answerEscalation`), the only door an answer has. A question is drawn with
 * the conversation's own Markdown renderer — code, math, Mermaid, SVG — so
 * what the orchestrator wrote looks the way it would in a chat answer. See
 * `docs/orchestrator.md`.
 */

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from "react";
import type {
  EscalationWire,
  OrchestratorBoardWire,
  OrchestratorFocusHalfWire,
  TaskWire,
} from "../../ipc/contract";
import type { AgentStatus, AppSnapshot } from "../../ipc/appShell";
import { pressFocusesField } from "../conversation/fieldClick";
import { useMessageKeys, SEND_KEY } from "../conversation/messageKeys";
import { SendIcon } from "../conversation/icons";
import { DictationWaveform } from "../conversation/DictationWaveform";
import {
  DictationControls,
  DictationTentative,
  useFieldDictation,
} from "../conversation/FieldDictation";
import type { VoiceApi } from "../../ipc/voice";
import { StatusMark } from "../components/sidebar/StatusMark";
import { useAgents } from "./AgentsContext";
import { devhub } from "./client";
import { useGlide } from "../glide";
import { focusIsOurs, useNavStack } from "./navStack";
import { linkMenuHandlers, urlMenu } from "../conversation/linkMenu";
import { RichText, type ThreadPlaces } from "./orchestratorRichText";
import { splitAttachments } from "../../model/escalationAttachments";
import { listenForLightboxes } from "../conversation/lightboxLayer";
import { ModeControl } from "./OrchestratorDelivery";
import { RequestButton } from "./OrchestratorRequest";
import { GitHubPill } from "./OrchestratorGitHub";
import { decisionOf } from "../../model/escalationBrief";
import {
  initialTab,
  modelView,
  paneViewOn,
  tabOfView,
  taskView,
  useEntryState,
  useFollowModelView,
  useStackHistory,
} from "./orchestratorHistory";
import { DevhubLink } from "../conversation/DevhubLink";
import { base64Of } from "../conversation/FileEmbed";
import { isDevhubLink } from "../../model/devhubLink";
import { YES_REPLY } from "../../model/escalations";
import { planGraph, type GraphNodeState } from "./planGraph";
import {
  focusAgentPane,
  focusBoard,
  useOrchestratorFocus,
} from "./orchestratorFocus";
import {
  memory,
  rememberTab,
  reportOrchestratorView,
  type BoardTab,
} from "./orchestratorMemory";

/** `45s`, `12m`, `3h`, `2d`. */
export function span(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${String(seconds)}s`;
  if (seconds < 3600) return `${String(Math.floor(seconds / 60))}m`;
  if (seconds < 172800) return `${String(Math.floor(seconds / 3600))}h`;
  return `${String(Math.floor(seconds / 86400))}d`;
}

/** The clock the ages are drawn against, ticking every half minute. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 30_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/** The first line of prose in a Markdown body, for a card's preview. */
export function preview(markdown: string): string {
  const prose = markdown
    .replace(/```[\s\S]*?```/gu, " ")
    .replace(/\$\$[\s\S]*?\$\$/gu, " ")
    .split("\n")
    // A heading names a section; the preview is what the section says.
    .filter((line) => !/^\s*#/u.test(line) && !/^\s*\|/u.test(line))
    .map((line) => line.replace(/^\s*(?:[-*>]|\d+\.)\s+/u, "").trim())
    .filter((line) => line.length > 0);
  return (prose[0] ?? "").replace(/[*_`]/gu, "");
}

// --- the board ----------------------------------------------------------------

export { NAV_MS } from "./navStack";

/** The left pane's three tabs; the questions are the default. */
export type { BoardTab } from "./orchestratorMemory";

/** The tabs, in their order on screen. */
const TABS: readonly { readonly tab: BoardTab; readonly label: string }[] = [
  { tab: "board", label: "質問" },
  { tab: "terminal", label: "ターミナル" },
  { tab: "graph", label: "グラフ" },
];

export function OrchestratorBoard({
  snapshot,
}: {
  readonly snapshot: AppSnapshot;
}) {
  const { board, reportFailure, dispatch } = useAgents();
  const [tab, setTab] = useState<BoardTab>(() => initialTab(snapshot));
  const section = useRef<HTMLElement>(null);
  const tabButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const show = useCallback((next: BoardTab) => {
    setTab(next);
    rememberTab(next);
    reportOrchestratorView();
  }, []);
  // A tab chosen is the same place, showing another page: the entry on
  // screen is written over (`orchestratorHistory.ts`). Main reads the
  // model's view, so the Terminal tab's view is laid over its body and the
  // keys go into it (`LayoutState.boardTerminal`).
  const choose = useCallback(
    (next: BoardTab) => {
      show(next);
      void dispatch({
        type: "show_orchestrator_view",
        view: paneViewOn(next),
        drawn: true,
      }).catch(() => undefined);
    },
    [show, dispatch],
  );
  // One tab stop; the arrows, Home and End move the choice and the focus,
  // as the mode control's segments do (`OrchestratorDelivery.tsx`).
  const onTabKey = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const index = TABS.findIndex((one) => one.tab === tab);
    const to =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? TABS.length - 1
          : event.key === "ArrowRight"
            ? (index + 1) % TABS.length
            : event.key === "ArrowLeft"
              ? (index - 1 + TABS.length) % TABS.length
              : undefined;
    if (to === undefined) return;
    event.preventDefault();
    tabButtons.current[to]?.focus();
    if (to !== index) choose(TABS[to]!.tab);
  };
  // `Cmd+Q O` (`orchestratorFocus.ts`): the keys onto the board, back where
  // they were on it; or, asked for the other half, to the orchestrator's
  // pane from the board and from the pane to the board — the Terminal tab's
  // terminal while that is shown, chosen as its tab is, which is the keys
  // put in it (main's `BoardTerminalKeys`).
  const lastOnBoard = useRef<HTMLElement | null>(null);
  const shown = useRef({ tab, choose });
  shown.current = { tab, choose };
  const focusHalf = useCallback((half: OrchestratorFocusHalfWire) => {
    const board = section.current;
    if (board === null) return;
    const onBoard = board.contains(document.activeElement);
    const to = half === "toggle" ? (onBoard ? "conversation" : "board") : half;
    if (to === "conversation") {
      focusAgentPane();
      return;
    }
    if (half === "toggle" && shown.current.tab === "terminal") {
      shown.current.choose("terminal");
      return;
    }
    focusBoard(board, lastOnBoard.current);
  }, []);
  useOrchestratorFocus(focusHalf);
  // Back, Forward, a link or a file sent to the Terminal tab: that tab,
  // which mounts on the model's view.
  useFollowModelView(snapshot, ({ view }) => {
    if (tabOfView(view) !== tab) show(tabOfView(view));
  });
  // Back on the screen: the title says what it came back to.
  useEffect(() => {
    reportOrchestratorView(true);
  }, []);
  // A picture opened large from the board goes over the conversation beside
  // it, which is a view of its own above this page's (`lightboxLayer.ts`).
  const failed = useRef(reportFailure);
  failed.current = reportFailure;
  useEffect(
    () =>
      listenForLightboxes((open) => {
        void devhub()
          .previewLayout({ agentsOverlay: open })
          .catch((error: unknown) => failed.current(error));
      }),
    [],
  );
  // The mouse's side buttons over the pane are the window's Back and
  // Forward (`historyButtons.ts`), which walk the pane's views too.
  return (
    <section
      ref={section}
      className="orchestrator-board"
      aria-label="Orchestrator board"
      // Focusable from script only, so `Cmd+Q O` can put the keys on the
      // board itself when nothing on it had them.
      tabIndex={-1}
      onFocus={(event) => {
        lastOnBoard.current = event.target;
      }}
    >
      <header className="orchestrator-board-header">
        <div className="orchestrator-board-title">
          <div
            className="orchestrator-tabs"
            role="tablist"
            aria-label="Orchestrator"
            onKeyDown={onTabKey}
          >
            {TABS.map((one, index) => (
              <button
                key={one.tab}
                ref={(element) => {
                  tabButtons.current[index] = element;
                }}
                type="button"
                role="tab"
                id={`orchestrator-tab-${one.tab}`}
                className="orchestrator-tab"
                aria-selected={tab === one.tab}
                aria-controls={`orchestrator-panel-${one.tab}`}
                tabIndex={tab === one.tab ? 0 : -1}
                onClick={() => {
                  // The Terminal tab, even when it is the one shown: choosing
                  // it is the keys put in it, and the press on it (in the
                  // header) has just taken them out (main's `paneFocused`).
                  if (tab !== one.tab || one.tab === "terminal")
                    choose(one.tab);
                }}
              >
                {one.label}
              </button>
            ))}
          </div>
        </div>
        <div className="orchestrator-board-tools">
          <RequestButton
            onSend={(text) => devhub().sendOrchestratorRequest(text)}
          />
          {/* Always choosable: the mode is DevHub's, not the agent's, and
              Start turns an off one on. */}
          <ModeControl
            board={board}
            onChoose={(mode) => {
              void devhub().setOrchestratorMode(mode).catch(reportFailure);
            }}
          />
          <GitHubPill
            github={board.github}
            orchestratorAgentId={board.orchestratorAgentId}
          />
        </div>
      </header>
      {tab === "terminal" ? (
        <TerminalPage snapshot={snapshot} />
      ) : (
        <StackPage
          key={tab}
          page={tab}
          pane={section}
          snapshot={snapshot}
          workspaces={snapshot.workspaces}
        />
      )}
    </section>
  );
}

/**
 * The Terminal tab's body: the hole main lays the Orchestrator row's
 * Workspace's terminal page into (`boardTerminalRect` in
 * `main/shell/windowLayout.ts`) — the same page, attached to the same `ws-`
 * tmux session, as that Workspace's editor area, so tmux control mode, the
 * Neovim GUI over its panes, `devhub <file>`, copy and links are all its
 * own. What is drawn here is only seen until that view is over it.
 */
function TerminalPage({ snapshot }: { readonly snapshot: AppSnapshot }) {
  const id = snapshot.orchestratorWorkspaceId;
  const workspace =
    id === undefined
      ? undefined
      : snapshot.workspaces.find((one) => one.id === id);
  return (
    <div
      className="orchestrator-stage orchestrator-terminal"
      role="tabpanel"
      id="orchestrator-panel-terminal"
      aria-labelledby="orchestrator-tab-terminal"
      data-workspace-id={workspace?.id}
    >
      <p className="orchestrator-lane-empty">
        {workspace === undefined
          ? "オーケストレータのフォルダを開いています…"
          : `${workspace.root} に接続しています…`}
      </p>
    </div>
  );
}

/** What on the questions page glides: each question. */
const QUESTION_PARTS = "[data-escalation-id], .orchestrator-lane-empty";

function questionPartKey(element: HTMLElement): string | undefined {
  const id = element.dataset["escalationId"];
  return id === undefined ? "empty" : `esc:${id}`;
}

/**
 * What a task's relative paths are relative to: its latest open agent's
 * workspace, else the orchestrator's folder — as main takes an escalation's
 * pictures in (`main/orchestrator/escalationFiles.ts`).
 */
export function taskBase(
  task: TaskWire,
  workspaces: AppSnapshot["workspaces"],
  orchestratorRoot: string | undefined,
): string | undefined {
  for (const agent of [...task.agents].reverse()) {
    const workspace = workspaces.find((one) =>
      one.agents.some((it) => it.id === agent.agentId),
    );
    if (workspace !== undefined) return workspace.root;
  }
  return orchestratorRoot;
}

/**
 * Where a task's file paths are looked for, on this Mac: each bound agent's
 * own folder and its Workspace's, the latest agent first, then `base` (the
 * orchestrator's folder when no agent has one); and the open Workspaces a
 * file found there opens in.
 */
export function taskPlaces(
  task: TaskWire,
  workspaces: AppSnapshot["workspaces"],
  base: string | undefined,
): ThreadPlaces {
  const local = workspaces.filter(
    (workspace) => workspace.location.kind === "local",
  );
  const bases: string[] = [];
  const add = (folder: string | undefined) => {
    if (folder !== undefined && folder !== "" && !bases.includes(folder))
      bases.push(folder);
  };
  for (const agent of [...task.agents].reverse()) {
    if (agent.machine === undefined || agent.machine === "local")
      add(agent.folder);
    add(
      local.find((one) => one.agents.some((it) => it.id === agent.agentId))
        ?.root,
    );
  }
  add(base);
  return {
    bases,
    workspaces: local.map((one) => ({ id: one.id, root: one.root })),
  };
}

/** The page under a task, as a view. */
const UNDER = {
  board: { kind: "board" },
  graph: { kind: "graph" },
} as const;

/**
 * The task the pane was left on, if it is still there to show: the model's
 * view when the snapshot has one (Back may have put the pane back on
 * another), else the pane's own memory. One done since it was left lands on
 * the board.
 */
function restoredTask(
  all: readonly TaskWire[],
  snapshot: AppSnapshot,
  page: "board" | "graph",
): TaskWire | undefined {
  const state = modelView(snapshot);
  if (state !== undefined) {
    if (state.view.kind !== "task" || tabOfView(state.view) !== page)
      return undefined;
    const id = state.view.id;
    const found = all.find((one) => one.id === id);
    if (found?.status === "done" && memory.task?.id === id && !memory.task.done)
      return undefined;
    return found;
  }
  const left = memory.task;
  if (left === undefined || left.from !== page) return undefined;
  const now = all.find((one) => one.id === left.id);
  if (now === undefined || (now.status === "done" && !left.done)) {
    memory.task = undefined;
    return undefined;
  }
  return now;
}

/** A Workspace the reading view offers to go to. */
export interface WorkspaceJump {
  readonly id: string;
  readonly label: string;
  /** The agent chip it is drawn after. */
  readonly afterAgent: string;
}

/**
 * The Workspaces a task's reading view offers to go to: each bound agent's,
 * open now or (for a stopped one) the open Workspace at its folder, once
 * each, after that agent's chip.
 */
export function taskWorkspaces(
  task: TaskWire,
  workspaces: AppSnapshot["workspaces"],
): readonly WorkspaceJump[] {
  const out: WorkspaceJump[] = [];
  const seen = new Set<string>();
  for (const agent of task.agents) {
    const workspace =
      workspaces.find((one) =>
        one.agents.some((it) => it.id === agent.agentId),
      ) ?? workspaces.find((one) => one.id === agent.workspaceId);
    if (workspace === undefined || seen.has(workspace.id)) continue;
    seen.add(workspace.id);
    out.push({
      id: workspace.id,
      label: workspace.label,
      afterAgent: agent.agentId,
    });
  }
  return out;
}

/** A task's open questions, oldest first. */
function openQuestions(task: TaskWire): readonly EscalationWire[] {
  return task.escalations.filter((one) => one.state === "open");
}

/**
 * A page with a task pushed over it: the questions (`board`) or the plan's
 * diagram (`graph`). Opening a question or a node pushes its task's view
 * (`TaskView`) — its question and composer, its agents to go to — as a
 * place in Back and Forward; its ‹, Esc or an answer sent goes back up to
 * the page it was opened from.
 */
function StackPage({
  page,
  pane,
  snapshot,
  workspaces,
}: {
  readonly page: "board" | "graph";
  readonly pane: RefObject<HTMLElement | null>;
  readonly snapshot: AppSnapshot;
  readonly workspaces: AppSnapshot["workspaces"];
}) {
  const { board, dispatch } = useAgents();
  const now = useNow();
  const under = useRef<HTMLDivElement>(null);
  const all = useMemo(
    () => [
      ...board.answer,
      ...board.inProgress,
      ...board.waiting,
      ...board.done,
    ],
    [board],
  );
  // Where the pane was left: that task, again — unless it has gone, or was
  // done since, and then the page.
  const [initial] = useState(() => restoredTask(all, snapshot, page));
  const stack = useNavStack<TaskWire>(
    pane,
    (task) =>
      under.current?.querySelector<HTMLElement>(
        `[data-task-id="${String(task.id)}"]`,
      ),
    initial,
  );
  const { nav, shown, restored, arrived } = stack;
  // Opened, closed and followed as places in Back and Forward.
  const {
    open: openTask,
    close,
    drop,
  } = useStackHistory<TaskWire>({
    stack,
    snapshot,
    dispatch,
    viewOf: (task) => taskView(task.id, page),
    under: UNDER[page],
    find: (view) =>
      view.kind === "task" && tabOfView(view) === page
        ? all.find((one) => one.id === view.id)
        : undefined,
  });
  // The model put the pane on a task that is not there to show: the page,
  // written over that entry.
  useEffect(() => {
    const said = modelView(snapshot)?.view;
    if (said?.kind === "task" && initial === undefined)
      void dispatch({
        type: "show_orchestrator_view",
        view: UNDER[page],
        drawn: true,
      }).catch(() => undefined);
    // Once, on mount, against the view it mounted on.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // The page's scroll, as each entry left it.
  useEntryState(snapshot.historyEntry, under);
  // The task on the page over, as it was when it was opened; the board's
  // own copy of it is read live. It stays through a pop, so the view
  // slides out with what it showed.
  const live =
    shown === undefined ? undefined : all.find((one) => one.id === shown.id);
  const open = live ?? shown;
  // A task that leaves the board while it is read closes; the entry it was
  // is written over with the page.
  useEffect(() => {
    if (nav === "push" && shown !== undefined && live === undefined) drop();
  }, [nav, shown, live, drop]);
  // What is open is what the pane comes back to.
  const openId = nav === "push" ? open?.id : undefined;
  const openDone = open?.status === "done";
  useEffect(() => {
    memory.task =
      openId === undefined
        ? undefined
        : { id: openId, done: openDone, from: page };
    reportOrchestratorView();
  }, [openId, openDone, page]);
  // Jumping to an agent is a deliberate move: a place in Back and Forward
  // at once, so prefix+h comes back here (`NavigationReason`).
  const focusAgent = useCallback(
    (agentId: string) => {
      void dispatch({
        type: "select_context",
        context: { kind: "agent", agentId },
        reason: "explicit",
      });
    },
    [dispatch],
  );
  // So is going to a Workspace's editor: prefix+h comes back here, to the
  // task that was open.
  const focusWorkspace = useCallback(
    (workspaceId: string) => {
      void dispatch({
        type: "select_context",
        context: { kind: "workspace", workspaceId },
        reason: "explicit",
      });
    },
    [dispatch],
  );
  // Enter on the questions, with nothing focused, opens the oldest. A
  // focused question (a button) opens itself, and a field or a link keeps
  // its own Enter.
  const reading = nav === "push";
  useEffect(() => {
    if (reading || page !== "board") return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.defaultPrevented ||
        !focusIsOurs(pane.current) ||
        ownsEnter(document.activeElement)
      )
        return;
      const top = board.answer[0];
      if (top === undefined) return;
      event.preventDefault();
      openTask(top);
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
  }, [reading, page, board.answer, pane, openTask]);
  // Answered, and the task asks nothing more: back to the page, as Esc
  // goes, with focus on the next question — the one after this, else the
  // first left — or, with none left, where this one was. A task with
  // another open question stays, on that question.
  const answered = useCallback(
    (taskId: number) => {
      const task = all.find((one) => one.id === taskId);
      if (task !== undefined && openQuestions(task).length > 1) return;
      if (page !== "board") {
        close(task);
        return;
      }
      const rest = board.answer.filter((one) => one.id !== taskId);
      const at = board.answer.findIndex((one) => one.id === taskId);
      const next =
        rest.length === 0 ? task : (rest[Math.max(0, at)] ?? rest[0]);
      close(next);
    },
    [board.answer, all, close, page],
  );
  return (
    <div
      className="orchestrator-stage"
      data-nav={nav}
      data-arrived={arrived}
      data-restored={restored ? "true" : undefined}
      role="tabpanel"
      id={`orchestrator-panel-${page}`}
      aria-labelledby={`orchestrator-tab-${page}`}
    >
      <div
        ref={under}
        className={`orchestrator-layer ${page === "board" ? "orchestrator-questions" : "orchestrator-graph"}`}
        data-layer="under"
        inert={reading}
        aria-hidden={reading ? true : undefined}
      >
        {page === "board" ? (
          <QuestionList
            board={board}
            now={now}
            under={under}
            onOpen={openTask}
          />
        ) : (
          <PlanGraphView board={board} now={now} onOpen={openTask} />
        )}
      </div>
      {open === undefined ? null : (
        <TaskView
          key={open.id}
          task={open}
          now={now}
          leaving={!reading}
          base={taskBase(open, workspaces, board.start.root)}
          workspaces={workspaces}
          onBack={() => {
            close();
          }}
          onAnswered={answered}
          onFocusAgent={focusAgent}
          onFocusWorkspace={focusWorkspace}
        />
      )}
    </div>
  );
}

/** An element whose Enter is its own: a control, a field, a link. */
function ownsEnter(element: Element | null): boolean {
  return (
    element instanceof HTMLElement &&
    element.closest(
      'button, a[href], input, textarea, select, [contenteditable="true"], [role="button"], [role="tab"], [role="link"]',
    ) !== null
  );
}

/**
 * The 質問 page: every open question to the person, the oldest first, each
 * a button that opens its task's view — the question in full, its
 * composer. Nothing else: the work in progress is the orchestrator's, and
 * the diagram (グラフ) shows it.
 */
function QuestionList({
  board,
  now,
  under,
  onOpen,
}: {
  readonly board: OrchestratorBoardWire;
  readonly now: number;
  readonly under: RefObject<HTMLDivElement | null>;
  readonly onOpen: (task: TaskWire) => void;
}) {
  const questions = useMemo(
    () =>
      board.answer
        .flatMap((task) => openQuestions(task).map((one) => ({ task, one })))
        .sort((a, b) => a.one.question.at - b.one.question.at),
    [board.answer],
  );
  // A question answered goes, the rest close up; a new one rises in.
  useGlide(under, QUESTION_PARTS, questionPartKey, questions);
  if (questions.length === 0)
    return (
      <p className="orchestrator-lane-empty">
        あなたへの質問はありません。オーケストレーターが聞くことがあると、ここに出ます。
      </p>
    );
  return (
    <ul className="orchestrator-cards" aria-label="あなたへの質問">
      {questions.map(({ task, one }) => {
        const picture = firstPicture(one);
        const irreversible = one.recommendation?.reversible === false;
        return (
          <li key={one.id}>
            <button
              type="button"
              className={`orchestrator-card orchestrator-question${picture === undefined ? "" : " has-picture"}`}
              data-task-id={task.id}
              data-escalation-id={one.id}
              data-irreversible={irreversible || undefined}
              onClick={() => {
                onOpen(task);
              }}
            >
              {picture === undefined ? null : <CardPicture path={picture} />}
              <span className="orchestrator-card-head">
                <span className="orchestrator-card-id">#{task.id}</span>
                <span className="orchestrator-card-title">{task.title}</span>
                <span className="orchestrator-card-age">
                  {span(now - one.question.at)}
                </span>
              </span>
              <span className="orchestrator-card-question">
                <span
                  className="orchestrator-card-question-mark"
                  aria-hidden="true"
                >
                  ?
                </span>
                <span className="orchestrator-card-question-text">
                  {decisionText(one.question.markdown) || one.title}
                </span>
              </span>
              <span className="orchestrator-card-meta">
                {irreversible ? (
                  <span className="orchestrator-chip is-irreversible">
                    元に戻せない
                  </span>
                ) : null}
                {one.recommendation === undefined ? null : (
                  <span
                    className="orchestrator-chip"
                    title={`「はい」で: ${one.recommendation.text}`}
                  >
                    推奨: {one.recommendation.option ?? one.recommendation.text}
                  </span>
                )}
                {one.question.options === undefined ? null : (
                  <span className="orchestrator-chip">
                    選択肢 {one.question.options.length}
                  </span>
                )}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The smallest the diagram is drawn to fit the pane; below it, it scrolls. */
const MIN_GRAPH_SCALE = 0.55;

const NODE_STATE_WORDS: Readonly<Record<GraphNodeState, string>> = {
  escalation: "回答待ち",
  working: "作業中",
  waiting: "待機",
  runnable: "実行可",
  gate: "ゲート",
};

/**
 * The グラフ page: the plan as a layered diagram (`planGraph.ts`) — the
 * roots on top, what depends on each below it, lines between. A task node
 * is a button that opens its task, as a question does; a gate is not a
 * place, and says who satisfies it.
 */
function PlanGraphView({
  board,
  now,
  onOpen,
}: {
  readonly board: OrchestratorBoardWire;
  readonly now: number;
  readonly onOpen: (task: TaskWire) => void;
}) {
  const graph = useMemo(() => planGraph(board), [board]);
  // Fitted to the pane's width, down to `MIN_GRAPH_SCALE`; wider than that,
  // the page scrolls.
  const frame = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const element = frame.current?.parentElement;
    if (!element) return undefined;
    const measure = () => {
      setRoom(element.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);
  const scale =
    room === undefined || room <= 0
      ? 1
      : Math.min(1, Math.max(MIN_GRAPH_SCALE, room / graph.width));
  const tasks = useMemo(
    () =>
      new Map(
        [...board.answer, ...board.inProgress, ...board.waiting].map((one) => [
          one.id,
          one,
        ]),
      ),
    [board],
  );
  if (graph.nodes.length === 0)
    return (
      <p className="orchestrator-lane-empty">
        開いているタスクはありません。計画はここに図で出ます。
      </p>
    );
  return (
    <div
      ref={frame}
      className="orchestrator-graph-frame"
      style={{ width: graph.width * scale, height: graph.height * scale }}
    >
      <div
        className="orchestrator-graph-canvas"
        style={{
          width: graph.width,
          height: graph.height,
          ...(scale === 1 ? {} : { transform: `scale(${String(scale)})` }),
        }}
      >
        <svg
          className="orchestrator-graph-edges"
          width={graph.width}
          height={graph.height}
          aria-hidden="true"
        >
          {graph.edges.map((edge) => (
            <path key={`${edge.from}>${edge.to}`} d={edge.path} />
          ))}
        </svg>
        {graph.nodes.map((node) => {
          // Stalled and late are the danger's; behind and unplaced a warning.
          const flags = [
            ...(node.stalled ? [{ word: "停滞", tone: "danger" }] : []),
            ...(node.risk === undefined
              ? []
              : [
                  {
                    word: RISK_WORDS[node.risk],
                    tone: node.risk === "behind" ? "warning" : "danger",
                  },
                ]),
            ...(node.unplaced ? [{ word: "未配置", tone: "warning" }] : []),
          ];
          const body = (
            <>
              <span className="orchestrator-node-head">
                <span className="orchestrator-node-id">{node.label}</span>
                <span className="orchestrator-node-state">
                  {NODE_STATE_WORDS[node.state]}
                </span>
                {flags.map((one) => (
                  <span
                    key={one.word}
                    className="orchestrator-node-flag"
                    data-tone={one.tone}
                  >
                    {one.word}
                  </span>
                ))}
              </span>
              <span className="orchestrator-node-title">{node.title}</span>
              <span className="orchestrator-node-meta">
                {node.by === undefined ? "" : `by ${node.by}`}
                {node.by !== undefined && node.due !== undefined ? " · " : ""}
                {node.due === undefined
                  ? ""
                  : `${node.kind === "gate" ? "予定 " : ""}${clockText(node.due)} · ${dueWords(node.due, now)}`}
              </span>
            </>
          );
          const style = { left: node.x, top: node.y };
          const label = `${node.label} ${node.title}: ${[NODE_STATE_WORDS[node.state], ...flags.map((one) => one.word)].join("、")}`;
          const task =
            node.taskId === undefined ? undefined : tasks.get(node.taskId);
          return task === undefined ? (
            <div
              key={node.ref}
              className="orchestrator-node"
              data-state={node.state}
              data-stalled={node.stalled || undefined}
              data-risk={node.risk}
              style={style}
              role="group"
              aria-label={label}
            >
              {body}
            </div>
          ) : (
            <button
              key={node.ref}
              type="button"
              className="orchestrator-node"
              data-task-id={task.id}
              data-state={node.state}
              data-stalled={node.stalled || undefined}
              data-risk={node.risk}
              data-unplaced={node.unplaced || undefined}
              style={style}
              aria-label={label}
              onClick={() => {
                onOpen(task);
              }}
            >
              {body}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** `11/12 15:00`, in this Mac's time zone. */
function clockText(at: number): string {
  const date = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${String(date.getMonth() + 1)}/${String(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** How far off a time is: `あと 3日`, `あと 5h`, `あと 20m`, `時刻を過ぎました`. */
export function dueWords(dueAt: number, now: number): string {
  const ms = dueAt - now;
  if (ms <= 0) return "時刻を過ぎました";
  const minutes = Math.ceil(ms / 60_000);
  if (minutes < 60) return `あと ${String(minutes)}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `あと ${String(hours)}h`;
  return `あと ${String(Math.round(hours / 24))}日`;
}

// --- one task -------------------------------------------------------------------

const STATUS_LABEL: Record<TaskWire["status"], string> = {
  answer: "回答待ち",
  in_progress: "処理中",
  waiting: "待機",
  done: "完了",
};

function TaskView({
  task,
  now,
  leaving,
  onBack,
  base,
  workspaces,
  onAnswered,
  onFocusAgent,
  onFocusWorkspace,
}: {
  readonly task: TaskWire;
  readonly now: number;
  /** Going back to the board: drawn while it slides out, and not used. */
  readonly leaving: boolean;
  readonly onBack: () => void;
  /** What its relative paths are relative to (`taskBase`). */
  readonly base: string | undefined;
  readonly workspaces: AppSnapshot["workspaces"];
  /** The person's answer went out. */
  readonly onAnswered: (taskId: number) => void;
  readonly onFocusAgent: (agentId: string) => void;
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  // The same places across the board's revisions, so the thread's links are
  // not asked about again each time the snapshot or the task changes.
  const placesKey = JSON.stringify(taskPlaces(task, workspaces, base));
  const places = useMemo(
    () => JSON.parse(placesKey) as ThreadPlaces,
    [placesKey],
  );
  const root = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const jumps = taskWorkspaces(task, workspaces);
  const questions = openQuestions(task);
  const scrollKey = `task:${String(task.id)}`;
  const count = task.escalations.length;
  // Coming back to the same task, it is where it was left; a new question
  // since is read from the top, where the open questions are.
  const placed = useRef(false);
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const left = placed.current ? undefined : memory.scroll.get(scrollKey);
    placed.current = true;
    element.scrollTop =
      left !== undefined && left.entries === count ? left.top : 0;
  }, [scrollKey, count]);
  // Opened: focus goes to the answer when one is asked for, else to the
  // view — and only from inside the board, never from elsewhere.
  useEffect(() => {
    const element = root.current;
    if (
      !focusIsOurs(element?.closest<HTMLElement>(".orchestrator-board") ?? null)
    )
      return;
    const target =
      questions.length > 0
        ? (element?.querySelector("textarea") ?? scroller.current)
        : scroller.current;
    target?.focus({ preventScroll: true });
    // Once, when the view opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      ref={root}
      className="orchestrator-reading orchestrator-layer"
      data-layer="over"
      inert={leaving}
      aria-hidden={leaving ? true : undefined}
      onKeyDown={(event) => {
        // Esc goes back; in a composer, only while nothing is written.
        if (
          event.key === "Escape" &&
          !(
            event.target instanceof HTMLTextAreaElement &&
            event.target.value !== ""
          )
        ) {
          event.preventDefault();
          onBack();
        }
      }}
    >
      <div className="orchestrator-reading-head">
        <button
          type="button"
          className="orchestrator-back"
          onClick={onBack}
          aria-label="Back to the board"
          title="Back to the board (⎋)"
        >
          <span aria-hidden="true">←</span> ボード
        </button>
        <div className="orchestrator-reading-title">
          <span className="orchestrator-card-id">#{task.id}</span>
          <h2>{task.title}</h2>
          {task.needsAction === undefined ? null : (
            <span
              className="orchestrator-needs-mark"
              title={`要対応: ${task.needsAction}`}
            >
              △ {task.needsAction}
            </span>
          )}
          <span className="orchestrator-state" data-state={task.status}>
            {STATUS_LABEL[task.status]}
          </span>
        </div>
        {task.status !== "done" && task.mayBeStale !== undefined ? (
          <p className="orchestrator-reading-stale">
            <span className="orchestrator-chip is-stale">古いかも</span>
            {task.mayBeStale.reasons.join("; ")}
            <span className="orchestrator-reading-stale-note">
              {" "}
              — DevHub が見たところ。オーケストレーターには task.obsolete
              で一度伝えます
            </span>
          </p>
        ) : null}
        {task.agents.length > 0 || task.links.length > 0 ? (
          <div className="orchestrator-reading-refs">
            {task.agents.flatMap((agent) => [
              <button
                key={agent.agentId}
                type="button"
                className="orchestrator-chip is-agent is-link"
                disabled={!agent.live}
                title={
                  agent.live
                    ? `Show ${agent.name} — talk to it directly`
                    : agent.resumable
                      ? `${agent.name} is stopped; the orchestrator can resume it (agent resume task=${String(task.id)})`
                      : `${agent.name} is stopped`
                }
                onClick={() => {
                  onFocusAgent(agent.agentId);
                }}
              >
                {agent.status === undefined ? null : (
                  <StatusMark
                    status={agent.status as AgentStatus}
                    unread={undefined}
                  />
                )}
                {agent.name}
                {agent.model === undefined ? null : (
                  <span
                    className="orchestrator-chip-sub"
                    title="The model it was given over its profile's own"
                  >
                    {agent.model}
                  </span>
                )}
                {agent.live ? null : (
                  <span className="orchestrator-chip-sub">
                    {agent.resumable ? "停止 · 再開できる" : "停止"}
                  </span>
                )}
              </button>,
              ...jumps
                .filter((jump) => jump.afterAgent === agent.agentId)
                .map((jump) => (
                  <WorkspaceButton
                    key={`ws-${jump.id}`}
                    jump={jump}
                    onFocusWorkspace={onFocusWorkspace}
                  />
                )),
            ])}
            {task.links.map((link) => (
              <LinkChip
                key={link}
                link={link}
                label={task.linkLabels?.[link]}
              />
            ))}
          </div>
        ) : null}
      </div>
      <div
        className="orchestrator-thread conversation-selectable conversation-typeset"
        ref={scroller}
        tabIndex={-1}
        onScroll={(event) => {
          memory.scroll.set(scrollKey, {
            top: event.currentTarget.scrollTop,
            entries: count,
          });
        }}
        aria-label={`#${String(task.id)} ${task.title}`}
      >
        {task.plan.state === "waiting" ? (
          <div className="orchestrator-task-wait">
            <span className="orchestrator-task-label">待機</span>
            {waitsOn(task)
              .map(
                (one) =>
                  `${one.short}${one.by === undefined ? "" : ` (${one.by})`}`,
              )
              .join(" / ")}
          </div>
        ) : null}
        {deadlineOf(task) === undefined || task.status === "done" ? null : (
          <div className="orchestrator-task-wait">
            <span className="orchestrator-task-label">期限</span>
            {clockText(deadlineOf(task)!)} · {dueWords(deadlineOf(task)!, now)}
            {task.plan.deadline === undefined
              ? " (後ろのタスクの期限から)"
              : ""}
            {task.plan.risk === undefined
              ? ""
              : ` · ${RISK_WORDS[task.plan.risk]}`}
          </div>
        )}
        {task.memo === undefined ? null : (
          <div className="orchestrator-memo" aria-label="Memo">
            <span className="orchestrator-task-label">メモ</span>
            <span className="orchestrator-entry-time">
              {span(now - task.memo.at)} ago
            </span>
            <div className="orchestrator-memo-text">
              <RichText
                source={task.memo.text}
                cwd={places.bases[0]}
                places={places}
              />
            </div>
          </div>
        )}
        {task.request === undefined ? null : (
          <article className="orchestrator-entry" data-role="human">
            <div className="orchestrator-entry-byline">
              You · 依頼
              <span className="orchestrator-entry-time">
                {span(now - task.request.at)} ago
                {task.request.sentAt === undefined ? " · 送信待ち" : ""}
              </span>
            </div>
            <div className="orchestrator-entry-body">
              <RichText
                source={task.request.text}
                cwd={places.bases[0]}
                places={places}
              />
            </div>
          </article>
        )}
        {questions.map((one) => (
          <article
            key={one.id}
            className="orchestrator-entry orchestrator-question"
            data-role="orchestrator"
            data-escalation-id={one.id}
          >
            <div className="orchestrator-entry-byline">
              <span className="orchestrator-card-id">質問 #{one.id}</span>{" "}
              {one.title}
              <span className="orchestrator-entry-time">
                {span(now - one.question.at)} ago
              </span>
            </div>
            {one.links.length === 0 ? null : (
              <div className="orchestrator-reading-refs">
                {one.links.map((link) => (
                  <LinkChip
                    key={link}
                    link={link}
                    label={one.linkLabels?.[link]}
                  />
                ))}
              </div>
            )}
            <div className="orchestrator-entry-body">
              <QuestionBody markdown={one.question.markdown} places={places} />
            </div>
            <AnswerComposer escalation={one} onAnswered={onAnswered} />
          </article>
        ))}
        {task.done === undefined ? null : (
          <div className="orchestrator-closed-note">
            完了 {span(now - task.done.at)} ago
            {task.done.note === undefined ? "" : ` — ${task.done.note}`}
          </div>
        )}
        {questions.length === 0 && task.status !== "done" ? (
          <div className="orchestrator-closed-note">
            {task.status === "waiting"
              ? "前のタスクやゲートを待っています。それが済むと実行できるようになります。"
              : "処理中のタスクです。あなたに決めてほしいことがあれば、ここに質問が出ます。"}
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * A question's body: its Markdown by the conversation's renderer, and its
 * `## 添付` pictures as the conversation draws a message's attachments.
 */
function QuestionBody({
  markdown,
  places,
}: {
  readonly markdown: string;
  readonly places: ThreadPlaces;
}) {
  const { body, attachments } = useMemo(
    () => splitAttachments(markdown),
    [markdown],
  );
  return (
    <RichText
      source={body}
      cwd={places.bases[0]}
      places={places}
      attachments={attachments}
    />
  );
}

/** A link of a task or a question: a `devhub:` chip, or a URL with its label. */
function LinkChip({
  link,
  label,
}: {
  readonly link: string;
  readonly label: string | undefined;
}) {
  const { reportFailure } = useAgents();
  if (isDevhubLink(link)) return <DevhubLink href={link} />;
  const bridge = devhub();
  // The conversation's link menu: Open in Browser, Copy Link (`linkMenu.ts`).
  const menu = linkMenuHandlers(
    () =>
      urlMenu(link, {
        openExternalUrl: (url) => bridge.openExternalUrl(url),
        copyText: (text) => bridge.copyText(text),
      }),
    (request) => bridge.showContextMenu(request),
    reportFailure,
  );
  return (
    <button
      type="button"
      className="orchestrator-chip is-link"
      title={link}
      onClick={() => {
        void bridge.openExternalUrl(link);
      }}
      onContextMenu={menu.onContextMenu}
      onKeyDown={menu.onKeyDown}
    >
      {label === undefined ? (
        linkLabel(link)
      ) : (
        <>
          {label}
          <span className="orchestrator-chip-sub">{linkLabel(link)}</span>
        </>
      )}
    </button>
  );
}

/** A folder, as the Workspace picker draws one. */
function FolderGlyph() {
  return (
    <svg
      className="orchestrator-folder-glyph"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M1.8 4.2a1 1 0 0 1 1-1h3l1.4 1.6h5a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-9.4a1 1 0 0 1-1-1z" />
    </svg>
  );
}

/** Go to a Workspace's editor: the glyph and its name, nothing on hover. */
function WorkspaceButton({
  jump,
  onFocusWorkspace,
}: {
  readonly jump: WorkspaceJump;
  readonly onFocusWorkspace: (workspaceId: string) => void;
}) {
  return (
    <button
      type="button"
      className="orchestrator-chip is-link is-workspace"
      aria-label={`Workspace ${jump.label}`}
      onClick={() => {
        onFocusWorkspace(jump.id);
      }}
    >
      <FolderGlyph />
      {jump.label}
    </button>
  );
}

/**
 * What the card says of the question: the decision it asks for
 * (`## 決めてほしいこと`, `model/escalationBrief.ts`), else its first line.
 */
function decisionText(markdown: string): string {
  return decisionOf(markdown) ?? preview(markdown);
}

/**
 * The first picture kept with the question — an `--attach`, or an image its
 * body named, both copied into its own folder when it was asked: the card's
 * thumbnail.
 */
export function firstPicture(escalation: EscalationWire): string | undefined {
  for (const match of escalation.question.markdown.matchAll(
    /!\[[^\]\n]*\]\(\s*<([^>\n]+)>/gu,
  )) {
    const path = match[1]!;
    if (/\/devhub\/escalations\/\d+\/[^/]+$/u.test(path)) return path;
  }
  return undefined;
}

/** A picture's bytes, read on this Mac, as a URL an <img> takes. */
function CardPicture({ path }: { readonly path: string }) {
  const [url, setUrl] = useState<string | undefined>(undefined);
  useEffect(() => {
    let gone = false;
    void devhub()
      .readEscalationEmbed(path)
      .then((file) => {
        if (gone || file === null) return;
        const type = file.mediaType.startsWith("image/")
          ? file.mediaType
          : path.toLowerCase().endsWith(".svg")
            ? "image/svg+xml"
            : "image/png";
        setUrl(`data:${type};base64,${base64Of(file.bytes)}`);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [path]);
  return (
    <span className="orchestrator-card-picture" aria-hidden="true">
      {url === undefined ? null : <img src={url} alt="" />}
    </span>
  );
}

function linkLabel(link: string): string {
  const github =
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(pull|issues)\/(\d+)/u.exec(
      link,
    );
  if (github !== null)
    return `${github[3] === "pull" ? "PR" : "Issue"} ${github[2]}#${github[4]}`;
  try {
    return new URL(link).hostname;
  } catch {
    return link;
  }
}

/**
 * The person's answer: free Markdown, with the question's options as quick
 * replies. ⌘Return sends, as in the conversation's composer. The field is
 * the box: Send sits beside it, and a press anywhere else in the composer
 * lands in it. The conversation's microphone sits beside Send
 * (`FieldDictation.tsx`): what is said goes in at the caret, to be read and
 * sent like anything typed.
 */
function AnswerComposer({
  escalation,
  onAnswered,
}: {
  readonly escalation: EscalationWire;
  /** The answer went out: its task's id. */
  readonly onAnswered: (taskId: number) => void;
}) {
  const { reportFailure } = useAgents();
  // The unsent answer is kept for the pane's return (`orchestratorMemory`).
  const [text, setTextState] = useState(
    () => memory.drafts.get(escalation.id) ?? "",
  );
  const setText = useCallback(
    (value: string | ((current: string) => string)) => {
      setTextState((current) => {
        const next = typeof value === "string" ? value : value(current);
        if (next === "") memory.drafts.delete(escalation.id);
        else memory.drafts.set(escalation.id, next);
        return next;
      });
    },
    [escalation.id],
  );
  const [sending, setSending] = useState(false);
  // Why the last send did not go; the draft stays, and so does the view.
  const [failed, setFailed] = useState<string | undefined>(undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  // The Agents page's dictation, as every conversation's composer has it.
  const voice = useMemo(() => devhub().voice as VoiceApi | undefined, []);
  const { dictation, language, cycleLanguage, onKey, onFieldFocus } =
    useFieldDictation({
      voice,
      reportFailure,
      field: input,
      text,
      setText,
    });
  // "Yes" takes the recommendation: its option, or a quick reply of its own.
  const recommended = escalation.recommendation;
  const options =
    escalation.state !== "open"
      ? []
      : recommended !== undefined && recommended.option === undefined
        ? [YES_REPLY, ...(escalation.question.options ?? [])]
        : (escalation.question.options ?? []);
  const send = useCallback(
    (words: string) => {
      if (words.trim() === "" || sending) return;
      setSending(true);
      setFailed(undefined);
      void devhub()
        .answerEscalation(escalation.id, words)
        .then(
          () => {
            setText("");
            onAnswered(escalation.taskId);
          },
          (error: unknown) => {
            setFailed(error instanceof Error ? error.message : String(error));
            reportFailure(error);
          },
        )
        .finally(() => {
          setSending(false);
        });
    },
    [
      escalation.id,
      escalation.taskId,
      reportFailure,
      sending,
      onAnswered,
      setText,
    ],
  );
  const keys = useMessageKeys(
    () => {
      send(text);
    },
    (event) => {
      // Esc that throws a recording away does not leave the view as well.
      onKey(event);
    },
  );
  // Grow with what is written, up to a third of the pane.
  useEffect(() => {
    const field = input.current;
    if (!field) return;
    field.style.height = "auto";
    field.style.height = `${String(Math.min(field.scrollHeight, 220))}px`;
  }, [text]);
  return (
    <div
      className="orchestrator-composer conversation-composer"
      // The frame's padding and the gaps around the quick replies are the
      // field's: a press there writes, one on a quick reply or Send does not.
      onMouseDown={(event) => {
        pressFocusesField(event, input.current);
      }}
    >
      {/* The quick replies' row keeps its room while there are none, so a
          question with options arriving fills it instead of lifting the
          composer's top edge (docs/motion.md). */}
      <div
        className="orchestrator-options"
        aria-label={options.length > 0 ? "Quick replies" : undefined}
        data-empty={options.length === 0 || undefined}
      >
        {options.map((option) => (
          <button
            key={option}
            type="button"
            className="orchestrator-option"
            data-recommended={
              option === YES_REPLY ||
              option === recommended?.option ||
              undefined
            }
            title={
              option === YES_REPLY || option === recommended?.option
                ? `推奨: ${recommended?.text ?? ""}${recommended?.reversible === false ? " (元に戻せない)" : ""}`
                : undefined
            }
            disabled={sending}
            onClick={() => {
              send(option);
            }}
          >
            {option}
          </button>
        ))}
      </div>
      {failed === undefined ? null : (
        <p className="orchestrator-composer-error" role="alert">
          The answer did not go out: {failed}
        </p>
      )}
      <div
        className="conversation-composer-box"
        data-dictating={dictation.analyser !== undefined || undefined}
      >
        {dictation.analyser !== undefined ? (
          <DictationWaveform analyser={dictation.analyser} />
        ) : null}
        <div className="conversation-composer-field">
          <textarea
            ref={input}
            className="conversation-composer-input"
            aria-label={`Your answer to #${String(escalation.id)}`}
            rows={2}
            value={text}
            placeholder={
              options.length > 0
                ? "Choose above, or write your answer…"
                : "Write your answer…"
            }
            onChange={(event) => {
              setText(event.target.value);
            }}
            onFocus={onFieldFocus}
            {...keys}
          />
          <DictationTentative dictation={dictation} />
        </div>
        <div className="conversation-composer-actions">
          {voice !== undefined ? (
            <DictationControls
              dictation={dictation}
              language={language}
              disabled={false}
              cycleLanguage={cycleLanguage}
            />
          ) : null}
          <button
            type="button"
            className="conversation-send"
            aria-label="Send answer"
            title={`Send (${SEND_KEY})`}
            disabled={text.trim() === "" || sending}
            onClick={() => {
              send(text);
            }}
          >
            <SendIcon />
          </button>
        </div>
      </div>
    </div>
  );
}

// --- no orchestrator yet --------------------------------------------------------

/** Where the orchestrator's pane goes while none is assigned. */
export function OrchestratorStart({
  board,
}: {
  readonly board: OrchestratorBoardWire;
}) {
  const { reportFailure } = useAgents();
  const [starting, setStarting] = useState(false);
  const { root, profile, presentation, problem } = board.start;
  return (
    <div className="orchestrator-start">
      <div className="orchestrator-start-card">
        <h2>No orchestrator is running</h2>
        <p>
          The orchestrator is an agent that coordinates the others with{" "}
          <code>devhub --tell</code> and raises escalations on the board for
          you. What it does is up to the skills in its folder.
        </p>
        <dl>
          <dt>Folder</dt>
          <dd>{root === undefined ? "not set" : <code>{root}</code>}</dd>
          <dt>Profile</dt>
          <dd>{profile ?? "the window's default"}</dd>
          <dt>Shown as</dt>
          <dd>
            {presentation === undefined
              ? "the profile's default"
              : presentation.toUpperCase()}
          </dd>
        </dl>
        {problem === undefined ? null : (
          <p className="orchestrator-start-problem">{problem}</p>
        )}
        <button
          type="button"
          className="mac-button default"
          disabled={problem !== undefined || starting}
          onClick={() => {
            setStarting(true);
            void devhub()
              .startOrchestrator()
              .catch(reportFailure)
              .finally(() => {
                setStarting(false);
              });
          }}
        >
          {starting ? "Starting…" : "Start Orchestrator"}
        </button>
      </div>
    </div>
  );
}

/** What a waiting task waits on: its predecessors not satisfied yet. */
function waitsOn(task: TaskWire): TaskWire["plan"]["after"] {
  return task.plan.after.filter((one) => !one.satisfied);
}

/** Its own deadline, else the latest finish derived from after it. */
function deadlineOf(task: TaskWire): number | undefined {
  if (task.status === "done") return undefined;
  return task.plan.deadline?.at ?? task.plan.latestFinish?.at;
}

const RISK_WORDS: Readonly<
  Record<NonNullable<TaskWire["plan"]["risk"]>, string>
> = {
  overdue: "期限超過",
  late: "間に合わない",
  behind: "遅れ気味",
  stalled: "停滞",
  scope_conflict: "範囲衝突",
};
