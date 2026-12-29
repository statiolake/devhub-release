/**
 * What the design book shows (`docs/design/book/`), drawn by the app's own
 * components: `drawings` holds one function for each part `book.js` asks for,
 * from what a figure says of it to its HTML. `designBook.test.tsx` runs the
 * book's pages over them and writes what they asked for beside the pages.
 *
 * What a terminal, the Editor and a web page show is drawn by no component of
 * DevHub's, so the book draws those itself (`book.js`).
 */

import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import type { AgentWire } from "../ipc/appShell";
import {
  agentRow,
  SCRATCH_ID,
  scratchWorkspace,
  workspaceRow,
} from "../ipc/appShell.testKit";
import type { GateWire, OrchestratorBoardWire } from "../ipc/orchestratorBoard";
import {
  aGateWire,
  aPlanNodeWire,
  aTaskAgentWire,
} from "../ipc/orchestratorBoard.testKit";
import type { PageHostBridge } from "../ipc/contract";
import type { AgentStatus } from "../model/agentStatus";
import { type BrowserContainer, FULL_SESSION } from "../model/browserContainer";
import { aShownTab } from "../model/browserStates.testKit";
import type { DevhubLinkKind } from "../model/devhubLink";
import { fakeOf } from "../model/fake.testKit";
import { knownItem, pullState } from "../model/github.testKit";
import {
  aBrowserTabId,
  anAgentId,
  aPageId,
  aWorkspaceId,
} from "../model/ids.testKit";
import { gateId, taskId } from "../model/orchestrationIds";
import type { PageLook } from "../model/pageKinds";
import type { TaskStateKind } from "../model/taskState";
import { IssueItemLink, PullItemLink } from "../shell/agents/ItemRow";
import {
  BOARD,
  mount as mountBoard,
} from "../shell/agents/orchestratorBoard.testKit";
import { questionWire, taskWire } from "../shell/agents/task.fixture";
import { getCodiconFontCharacters } from "monaco-editor/base/common/codiconsUtil.js";
import "monaco-editor/base/common/codicons.js";
import { vi } from "vitest";
import { EMPTY_SESSION } from "../model/conversation";
import { quietBridge } from "../shell/bridge.testKit";
import { ListRow } from "../shell/components/ListRow";
import { PlaceChip } from "../shell/components/PlaceChip";
import { Segmented } from "../shell/components/Segmented";
import { SeverityMark } from "../shell/components/SeverityMark";
import { Dialog, type DialogProps } from "../shell/components/shell/Dialog";
import { Picker, type PickerItem } from "../shell/components/shell/Picker";
import { RowPreview } from "../shell/components/shell/PickerPreview";
import { PickerRowText } from "../shell/components/shell/PickerParts";
import { Empty } from "../shell/components/shell/SurfaceState";
import { TitleBar } from "../shell/components/shell/TitleBar";
import { Glyph } from "../shell/components/sidebar/icons";
import { Sidebar } from "../shell/components/sidebar/Sidebar";
import { type Status, StatusMark } from "../shell/components/StatusMark";
import {
  CHEVRON_SIGN,
  CLOSE_SIGN,
  FILE_SIGN,
  HISTORY_SIGN,
  LineSign,
  PLUS_SIGN,
} from "../shell/components/signs";
import { type StripTab, TabStrip } from "../shell/components/tabStrip/TabStrip";
import {
  draw as drawConversation,
  fakeActions,
} from "../shell/conversation/surface.testKit";
import {
  ALLOW_DENY,
  assistant,
  entryEvent,
  foldedTranscript,
  opened,
  tool,
  toolRequest,
  turnEnd,
  user,
} from "../shell/conversation/transcripts.fixture";
import { BrowserPage } from "../shell/pageHost/BrowserPage";
import { Caret, HistoryChevron, Reload } from "../shell/pageHost/browserIcons";
import { PageHostProvider } from "../shell/pageHost/pageHostBridge";
import {
  BroadcastGlyph,
  PageKindGlyph,
  PaneHandle,
} from "../shell/pane/PaneHandle";
import { registerStatus, resetStatus } from "../shell/statusBar/registry";
import { StatusBar } from "../shell/statusBar/StatusBar";
import {
  SidebarContext,
  type SidebarValue,
} from "../shell/sidebar/SidebarContext";
import { Row, TextField } from "../settings/controls";
import { testClient, testConfig } from "../settings/settings.testKit";
import { SettingsApp } from "../settings/SettingsApp";
import { ConversationActionsProvider } from "../shell/conversation/ConversationContext";
import { Markdown } from "../shell/conversation/Markdown";
import { NotificationHistory } from "../shell/picker/NotificationHistory";
import type { TooltipLine } from "../shell/tooltip/lines";
import { TooltipApp } from "../shell/tooltip/TooltipApp";
import { hideTooltip, showTooltip } from "../shell/tooltip/tooltipState";
import { bareSnapshot } from "../shell/snapshot.fixture";
import { type ToastStackProps, ToastStack } from "../shell/toasts/ToastStack";
import { sshHost } from "../model/location";
import { taskRef, gateRef, nodeText } from "../model/plan";

/** One moment for everything drawn: what says a time says the same one each time. */
export const NOW = Date.UTC(2026, 0, 15, 5, 30);

const nothing = () => undefined;

/** `node` drawn, `then` something done to it, and what `pick` finds of it in the document. */
async function drawn(
  node: ReactNode,
  pick?: string,
  then?: () => void,
): Promise<string> {
  const { container } = render(node);
  await settled();
  then?.();
  return taken(pick, container);
}

/** What the parts asked of their bridges is answered, and drawn. */
const settled = () =>
  act(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );

/** The HTML of what `pick` finds (or of everything in `within`), and the document emptied. */
function taken(pick: string | undefined, within: Element): string {
  const found =
    pick === undefined ? undefined : document.querySelector(pick)?.outerHTML;
  if (pick !== undefined && found === undefined)
    throw new Error(`nothing drawn is ${pick}: ${document.body.innerHTML}`);
  const html = found ?? within.innerHTML;
  cleanup();
  return html;
}

/* The pictures, by the names the pages say them with. */

const kind = (of: PageLook) => <PageKindGlyph of={of} />;

const ICONS: Readonly<Record<string, ReactNode>> = {
  terminal: kind("terminal"),
  code: kind("editor"),
  agent: kind("agent"),
  globe: kind("browser"),
  file: <LineSign>{FILE_SIGN}</LineSign>,
  folder: <Glyph name="folder" />,
  branch: <Glyph name="branch" />,
  orchestrator: <Glyph name="orchestrator" />,
  issue: <Glyph name="openIssue" />,
  plus: <LineSign>{PLUS_SIGN}</LineSign>,
  close: <LineSign>{CLOSE_SIGN}</LineSign>,
  down: <Caret />,
  right: <LineSign>{CHEVRON_SIGN.right}</LineSign>,
  history: <LineSign>{HISTORY_SIGN.back}</LineSign>,
  back: <HistoryChevron back />,
  forward: <HistoryChevron />,
  reload: <Reload />,
  broadcast: <BroadcastGlyph />,
  error: <SeverityMark level="error" />,
  warning: <SeverityMark level="warning" />,
  info: <SeverityMark level="info" />,
  check: <span className="mac-icon mac-icon-check" />,
  spinner: <span className="mac-spinner" aria-hidden="true" />,
};

function iconOf(name: string): ReactNode {
  const icon = ICONS[name];
  if (icon === undefined)
    throw new Error(
      `the book asks for an icon the app does not have: ${name}. The names are ${Object.keys(ICONS).join(", ")} (book.testKit.tsx).`,
    );
  return icon;
}

/* What a page says of each part. */

interface RowSaid {
  readonly glyph?: string;
  readonly label: string;
  readonly detail?: string;
  readonly keys?: readonly string[];
  readonly status?: AgentStatus;
  readonly hint?: string;
  readonly current?: boolean;
  readonly selected?: boolean;
  readonly unavailable?: string;
}

interface TabSaid {
  readonly icon?: string;
  readonly label: string;
  readonly detail?: string;
  readonly current?: boolean;
  readonly busy?: boolean;
  readonly unread?: boolean;
  readonly modified?: boolean;
  readonly locked?: boolean;
  readonly refused?: boolean;
  readonly dragged?: boolean;
  readonly drop?: "before" | "after" | "onto";
}

interface StatusSaid {
  /** A connection's disc, by its health. */
  readonly dot?: string;
  readonly icon?: string;
  readonly mark?: Status;
  readonly text?: string;
  readonly count?: number;
  readonly tone?: "error" | "warning";
  readonly mode?: true;
  readonly on?: boolean;
  readonly plain?: boolean;
}

interface NoticeSaid {
  readonly level?: "error" | "info";
  readonly summary: string;
  readonly detail?: string;
  readonly actions?: readonly string[];
}

interface WebTabs {
  readonly kind: "full" | "secret" | "agent";
  readonly name?: string;
  readonly owner?: string;
  readonly tabs: readonly string[];
  /** Its chip has been pressed. */
  readonly folded?: true;
}

const Keys = ({ keys }: { readonly keys: readonly string[] }) =>
  keys.map((key) => (
    <kbd key={key} className="mac-keycap">
      {key}
    </kbd>
  ));

const item = (said: RowSaid, index: number): PickerItem => ({
  id: String(index),
  label: said.label,
  ...(said.glyph === undefined ? {} : { glyph: iconOf(said.glyph) }),
  ...(said.detail === undefined
    ? {}
    : { detail: said.detail, names: [said.detail, said.label] }),
  ...(said.unavailable === undefined ? {} : { unavailable: said.unavailable }),
  ...accessoryOf(said),
});

function accessoryOf(said: RowSaid): Pick<PickerItem, "accessory"> {
  if (said.keys !== undefined) {
    const keys = said.keys;
    return { accessory: () => <Keys keys={keys} /> };
  }
  if (said.status !== undefined) {
    const status = said.status;
    return { accessory: () => <StatusMark {...agentMark(status)} /> };
  }
  if (said.hint !== undefined) return { accessory: () => said.hint };
  return {};
}

const MARKS: Partial<Record<AgentStatus, { status: Status; word: string }>> = {
  working: { status: "working", word: "進行中" },
  waiting: { status: "asking", word: "回答待ち" },
  idle: { status: "idle", word: "待機" },
  error: { status: "failed", word: "失敗" },
};
const agentMark = (status: AgentStatus) =>
  MARKS[status] ?? { status: "unknown" as const, word: "不明" };

function stripTab(said: TabSaid, index: number): StripTab {
  return {
    key: String(index),
    icon: iconOf(said.icon ?? "terminal"),
    label: said.label,
    current: said.current === true,
    title: said.label,
    ...(said.detail === undefined ? {} : { details: [{ text: said.detail }] }),
    ...(said.modified === true ? { modified: true } : {}),
    ...(said.locked === true
      ? { locked: "このタブは閉じられません" }
      : { close: { label: `${said.label} を閉じる`, title: "閉じる" } }),
    ...(said.busy === true
      ? { state: { status: "working", word: "進行中", whose: said.label } }
      : said.unread === true
        ? { state: { status: "unread", word: "未読", whose: said.label } }
        : {}),
  };
}

const STRIP = {
  label: "タブ",
  onSelect: nothing,
  onClose: nothing,
  onNew: nothing,
} as const;

/** A drag's marks, which the strip puts on its tabs while the pointer moves. */
function dragMarks(html: string, tabs: readonly TabSaid[]): string {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const drawnTabs = holder.querySelectorAll<HTMLElement>(".devhub-tab");
  tabs.forEach((said, index) => {
    const tab = drawnTabs[index];
    if (tab === undefined) return;
    if (said.dragged === true) tab.dataset["dragged"] = "";
    if (said.drop === "onto") tab.dataset["paneDrop"] = "";
    else if (said.drop !== undefined) tab.dataset["drop"] = said.drop;
  });
  return holder.innerHTML;
}

/* The Sidebar's people and places. */

const HOME = aWorkspaceId("devhub");
const agent = (
  id: string,
  workspace: string,
  name: string,
  status: AgentStatus,
  unread = false,
  more: Partial<AgentWire> = {},
) =>
  agentRow(id, aWorkspaceId(workspace), {
    name,
    named: true,
    drawn: { status, unread: unread ? "unread" : undefined },
    ...more,
  });

/** Scratch with an Agent in it, and one Workspace. */
const SMALL = [
  scratchWorkspace({
    agents: [agent("s-1", SCRATCH_ID, "Fix flaky pty test", "working")],
  }),
  workspaceRow("alpha", "alpha"),
];

function sidebarOf(o: {
  readonly selected?: string;
  readonly lanes?: boolean;
  readonly collapsed?: boolean;
  readonly small?: boolean;
}): Promise<string> {
  const managed = (id: string, status: AgentStatus, unread = false) =>
    workspaceRow(`ws-${id}`, id, {
      managed: true,
      pinned: undefined,
      agents: [
        agent(`a-${id}`, `ws-${id}`, id, status, unread, { managed: true }),
      ],
    });
  const lanes =
    o.lanes === true
      ? [
          managed("strip-rewrite", "working"),
          managed("border-audit", "waiting", true),
        ]
      : [];
  const chosen = o.selected ?? "devhub";
  const context =
    chosen === "orch"
      ? { kind: "orchestrator" }
      : chosen === "scratch"
        ? { kind: "scratch", workspaceId: SCRATCH_ID }
        : { kind: "workspace", workspaceId: aWorkspaceId(chosen) };
  const snapshot = bareSnapshot({
    selection: { context },
    sidebar: { width: 248, collapsed: o.collapsed === true },
    workspaces:
      o.small === true
        ? SMALL
        : [
            scratchWorkspace(),
            ...lanes,
            workspaceRow("devhub", "devhub", {
              agents: [
                agent("a-1", "devhub", "Rewrite the tab strip", "working"),
                agent(
                  "a-2",
                  "devhub",
                  "Audit borders in shell.css",
                  "waiting",
                  true,
                ),
                agent("a-3", "devhub", "Fix flaky pty test", "idle"),
              ],
            }),
            workspaceRow("dotfiles", "dotfiles"),
            workspaceRow("api", "api-gateway", {
              location: { kind: "ssh", host: sshHost("build-01") },
            }),
          ],
  });
  const branch = (workspaceId: string, name: string) => ({
    workspaceId: aWorkspaceId(workspaceId),
    branch: name,
  });
  return drawn(
    <SidebarContext.Provider
      value={fakeOf<SidebarValue>("SidebarValue", {
        dispatch: () => Promise.resolve(undefined),
        openLink: nothing,
        closeWorkspace: nothing,
        reportFailure: nothing,
        agentProfiles: { availability: "available", profiles: [] },
        usageLimits: {
          clis: [
            { cli: "claude", windows: usage(62) },
            { cli: "codex", windows: usage(18) },
          ],
        },
        repositoryStatus: {
          workspaces: [
            branch("devhub", "design-spec"),
            branch("dotfiles", "main"),
            branch("api", "release/2.4"),
          ],
        },
        appearance: undefined,
        board: undefined,
      })}
    >
      <Sidebar snapshot={snapshot} />
    </SidebarContext.Provider>,
    ".sidebar",
  );
}
const usage = (usedPercent: number) => [
  { window: "5-hour", durationMinutes: 300, usedPercent },
];

/* A conversation, at work or done. */

const LINE_ASKED =
  "The tab strip has a line under it that cuts the current tab off from its terminal. Find where it comes from and remove it.";

async function conversationOf(o: {
  readonly done?: boolean;
  readonly question?: boolean;
}): Promise<string> {
  const done = o.done === true;
  const said = foldedTranscript([
    {
      type: "session",
      session: {
        ...EMPTY_SESSION,
        model: { current: "large", choices: [{ id: "large", label: "Large" }] },
        effort: { current: "high", choices: [{ id: "high", label: "High" }] },
        mode: { current: "ask", choices: [{ id: "ask", label: "Ask" }] },
      },
    },
    entryEvent(user("u1", LINE_ASKED)),
    entryEvent(
      assistant(
        "a1",
        "The line is drawn twice: once by the strip (`.devhub-tabs`, an inset shadow) and once by each tab. Only the current tab drops its own, so the strip’s still runs under it.",
      ),
    ),
    entryEvent(
      tool("t1", "Grep: box-shadow: inset 0 -1px", {
        input: { pattern: "box-shadow: inset 0 -1px" },
      }),
    ),
    entryEvent(
      tool("t2", "Edit: src/shell/components/tabStrip/tabStrip.css", {
        input: { file_path: "src/shell/components/tabStrip/tabStrip.css" },
      }),
    ),
    entryEvent(
      tool("t3", "Bash: scripts/test-local.sh vitest", {
        input: { command: "scripts/test-local.sh vitest" },
        status: done ? "failed" : "running",
      }),
    ),
    ...(done
      ? [
          entryEvent(
            assistant(
              "a2",
              "One guard still expects the old line. It should assert the opposite now: no line anywhere in the strip.",
            ),
          ),
        ]
      : []),
    ...(o.question === true
      ? [opened(toolRequest("r1", undefined, ALLOW_DENY))]
      : done
        ? [entryEvent(turnEnd("e1"))]
        : []),
  ]);
  const { container } = drawConversation(said, fakeActions());
  await settled();
  return taken(undefined, container);
}

/* A browser page. */

function browserOf(o: {
  readonly groups?: readonly WebTabs[];
  readonly current?: readonly [number, number];
  readonly address?: string;
}): Promise<string> {
  const groups = o.groups ?? [
    {
      kind: "full",
      tabs: [
        "Settings — localhost",
        "Electron — WebContentsView",
        "vitest.dev",
      ],
    },
  ];
  const [atGroup, atTab] = o.current ?? [0, 0];
  let id = 0;
  let current = 0;
  const tabs = groups.flatMap((group, groupAt) => {
    const container: BrowserContainer =
      group.kind === "full"
        ? FULL_SESSION
        : {
            kind: "secret",
            number: groupAt,
            ...(group.kind === "agent"
              ? {
                  of: {
                    agent: anAgentId(group.owner ?? "agent"),
                    name: group.name ?? "default",
                  },
                }
              : {}),
          };
    return group.tabs.map((title, tabAt) => {
      id += 1;
      if (groupAt === atGroup && tabAt === atTab) current = id;
      return aShownTab({
        id: aBrowserTabId(id),
        title,
        url: `http://${o.address ?? "localhost:5173/settings.html"}`,
        container,
        canGoBack: true,
        ...(group.owner === undefined ? {} : { owner: group.owner }),
      });
    });
  });
  const host = {
    workspaceId: HOME,
    browser: {
      holder: "agent",
      connections: 0,
      tabs,
      activeTab: aBrowserTabId(current),
      downloads: [],
    },
  };
  const bridge = quietBridge<PageHostBridge>({
    getKnownAddresses: () => Promise.resolve([]),
    onPageHost: (listener: (next: unknown) => void) => {
      listener(host);
      return nothing;
    },
    act: () => Promise.resolve(),
  });
  return drawn(
    <PageHostProvider instance={1} bridge={bridge}>
      <BrowserPage
        tab={aBrowserTabId(current)}
        pane={aPageId("p1")}
        focused={false}
        slot={nothing}
      />
    </PageHostProvider>,
    undefined,
    () => {
      groups.forEach((group, at) => {
        if (group.folded === true)
          act(() => {
            fireEvent.click(
              document.querySelector(
                `[data-group="${String(at)}"] > .mac-inner-tabs-chip`,
              )!,
            );
          });
      });
    },
  );
}

/* The plan. */

const node = (id: number) =>
  aPlanNodeWire({
    ref: nodeText(taskRef(taskId(id))),
    kind: "task",
    short: `%${String(id)} の後`,
    words: `%${String(id)}`,
  });
const gate = (id: number) =>
  aPlanNodeWire({ ref: nodeText(gateRef(gateId(id))), short: "", words: "" });

interface TaskSaid {
  readonly agent?: string;
  readonly at?: AgentStatus;
  readonly queued?: true;
  readonly after?: readonly (number | string)[];
}

const task = (
  id: number,
  state: TaskStateKind,
  title: string,
  { agent: name, at, queued, after = [] }: TaskSaid = {},
) =>
  taskWire({
    id: taskId(id),
    title,
    state,
    ...(queued === true ? { queued } : {}),
    plan: {
      after: after.map((one) =>
        typeof one === "number" ? node(one) : gate(Number(one.slice(1))),
      ),
    },
    ...(name === undefined
      ? {}
      : {
          agents: [
            aTaskAgentWire({
              agentId: anAgentId(name),
              name,
              status: at ?? "idle",
              workspaceId: HOME,
              workspaceLabel: "devhub-strip",
            }),
          ],
          memberAgentId: anAgentId(name),
        }),
    ...(state === "answer"
      ? {
          escalations: [
            questionWire({
              taskId: taskId(id),
              title: "Which mark ties two bound panes?",
              question: {
                markdown:
                  "The tie between two bound panes can be the new yellow or the secondary ink. Which one should the strip rewrite build against?",
                at: NOW,
                options: ["Yellow", "Ink"],
              },
            }),
          ],
        }
      : {}),
    issue: knownItem(`https://github.com/acme/app/issues/${String(id + 357)}`, {
      title,
    }),
  });

function boardOf(pinned: number | undefined): OrchestratorBoardWire {
  const tasks = [
    task(
      41,
      "answer",
      "Decide the bound-pane mark before the strip rewrite lands",
      { agent: "strip-rewrite", at: "waiting" },
    ),
    task(38, "processing", "Rewrite the tab strip on the one binding table", {
      agent: "strip-rewrite",
      at: "working",
    }),
    task(
      44,
      "processing",
      "Move the pane handle to the inset and align it with the inner-tab row of every resident",
      { agent: "handle-inset", at: "working" },
    ),
    task(45, "checking", "Audit borders in shell.css", {
      agent: "border-audit",
      at: "working",
    }),
    task(47, "processing", "Fix flaky pty test under Electron", {
      agent: "pty-flake",
      at: "working",
    }),
    task(52, "processing", "Browser containers: wipe an Agent’s on end", {
      agent: "containers",
      at: "working",
    }),
    task(53, "processing", "Settings resolver: typed keys for the Editor", {
      queued: true,
    }),
    task(
      54,
      "processing",
      "Completion menu: one widget for command line and Editor",
      { queued: true },
    ),
    task(56, "direct", "Notice history: keep the head on the float’s inset", {
      agent: "notices",
      at: "waiting",
    }),
    task(57, "answer", "Which Project does the release checklist belong to?", {
      agent: "release",
      at: "waiting",
    }),
    task(
      58,
      "processing",
      "devhub CLI: open a file in the Workspace’s editor",
      { queued: true },
    ),
    task(60, "unread", "Extension API: sidebar view contribution"),
    task(61, "neglected", "Sim launcher leaves tmux sockets behind"),
    task(39, "waiting", "Locked tab: refuse close, split and move", {
      after: [38],
    }),
    task(40, "waiting", "Bound panes: one drag ghost for both members", {
      after: [41, 38],
    }),
    task(46, "waiting", "Guard: no line anywhere in the strip", {
      after: [45],
    }),
    task(48, "waiting", "Run test:pty on the packaged layout", { after: [47] }),
    task(55, "waiting", "Web tabs: headings for containers", { after: [52] }),
    task(
      59,
      "waiting",
      "Field primitive: apply the chosen form everywhere a field is drawn",
      { after: ["g5"] },
    ),
    task(62, "waiting", "Merge strip rewrite", { after: ["g3"] }),
    task(49, "waiting", "Simulated use of the new shell", {
      after: [39, 40, 46],
    }),
    task(63, "waiting", "Release notes for 2.4", { after: [62, 48] }),
    task(64, "waiting", "Tag release/2.4 and publish the packaged builds", {
      after: [49, 63],
    }),
  ];
  const external = (over: Pick<GateWire, "id"> & Partial<GateWire>) =>
    aGateWire({ stalled: undefined, ...over });
  return {
    ...BOARD,
    tasks: tasks.map((one) =>
      String(one.id) === String(pinned) ? { ...one, pinned: true } : one,
    ),
    plan: {
      gates: [
        external({
          id: gateId(3),
          ref: "g3",
          conditions: [
            {
              words: "PR #412",
              short: "PR #412 merged",
              full: "PR #412 merged",
            },
          ],
          before: ["t62"],
        }),
        external({
          id: gateId(5),
          ref: "g5",
          conditions: [
            {
              words: "Field form",
              short: "Design owner chooses the field form",
              full: "Design owner chooses the field form",
            },
          ],
          before: ["t59"],
        }),
      ],
    },
  } as OrchestratorBoardWire;
}

async function graphOf(o: {
  readonly pinned?: number;
  readonly pop?: number;
}): Promise<string> {
  mountBoard(boardOf(o.pinned), [workspaceRow("devhub", "devhub-strip")]);
  if (o.pop !== undefined) {
    const button = document.querySelector(
      `.orchestrator-node[data-ref="t${String(o.pop)}"]`,
    );
    if (button === null)
      throw new Error(
        `the plan draws no %${String(o.pop)}: ${document.body.innerHTML.slice(0, 4000)}`,
      );
    act(() => {
      fireEvent.click(button);
    });
  }
  await settled();
  // The popover is as wide as the pane's room and beside its node, which
  // jsdom lays out as none: here it is under its node.
  const popover = document.querySelector<HTMLElement>(
    ".orchestrator-graph-popover",
  );
  if (popover !== null) {
    const slot = document
      .querySelector(`.orchestrator-node[data-ref="t${String(o.pop)}"]`)!
      .closest<HTMLElement>(".orchestrator-node-slot")!;
    const under = parseFloat(slot.style.top) + parseFloat(slot.style.height);
    popover.removeAttribute("data-full");
    popover.removeAttribute("data-covers");
    popover.style.cssText = `left: ${slot.style.left}; top: ${String(under + 8)}px; width: 560px`;
  }
  return taken(".orchestrator-board", document.body);
}

/* A status bar. */

async function statusBarOf(o: {
  readonly left?: readonly StatusSaid[];
  readonly right?: readonly StatusSaid[];
}): Promise<string> {
  const side = (at: "left" | "right", items: readonly StatusSaid[] = []) =>
    items.map((said, index) => ({
      id: `${at}${String(index)}`,
      side: at,
      // The right side is counted from the bar's end.
      order: at === "left" ? index : items.length - index,
      tooltip: said.text ?? String(said.count),
      ...(said.icon === undefined ? {} : { icon: iconOf(said.icon) }),
      ...(said.mark === undefined
        ? {}
        : { icon: <StatusMark status={said.mark} word={said.text ?? ""} /> }),
      ...(said.dot === undefined
        ? {}
        : {
            icon: (
              <span
                className="mac-dot orchestrator-github-dot"
                data-health={said.dot}
              />
            ),
          }),
      ...(said.text === undefined ? {} : { text: said.text }),
      ...(said.count === undefined ? {} : { count: said.count }),
      ...(said.tone === undefined ? {} : { tone: said.tone }),
      ...(said.on === undefined ? {} : { on: said.on }),
      ...(said.mode === true || said.plain === true
        ? said.mode === true
          ? { mode: true as const }
          : {}
        : { press: nothing }),
    }));
  registerStatus("book", [...side("left", o.left), ...side("right", o.right)]);
  const html = await drawn(
    <StatusBar
      rect={{ x: 0, y: 0, width: 0, height: 24 }}
      page="book"
      back={nothing}
    />,
    ".status-bar",
  );
  resetStatus();
  // Its place is the window's to give, and here the page's.
  return html.replace(/ style="left: 0px;[^"]*"/u, "");
}

const toastProps = (
  notices: readonly NoticeSaid[],
): Pick<ToastStackProps, "toasts"> => ({
  toasts: notices.map((said, index) => ({
    id: index + 1,
    level: said.level ?? "error",
    summary: said.summary,
    ...(said.detail === undefined ? {} : { detail: said.detail }),
    actions: (said.actions ?? []).map((label) => ({ label })),
    bound: false,
  })),
});

/** A row of the Settings window (`settings/controls.tsx`). */
const settingRow = (o: {
  readonly label: string;
  readonly help?: string;
  readonly on?: boolean;
  readonly field?: string;
  /** What is wrong with the field's value. */
  readonly problem?: string;
  readonly select?: string;
  readonly button?: string;
}) => (
  <Row label={o.label} help={o.help}>
    {o.on === undefined ? null : (
      <input
        type="checkbox"
        className="mac-switch"
        role="switch"
        defaultChecked={o.on}
      />
    )}
    {o.field === undefined ? null : (
      <TextField
        label={o.label}
        value={o.problem === undefined ? o.field : ""}
        validate={() => o.problem}
        onCommit={nothing}
      />
    )}
    {o.select === undefined ? null : (
      <select className="mac-popup">
        <option>{o.select}</option>
      </select>
    )}
    {o.button === undefined ? null : (
      <button type="button" className="mac-button">
        {o.button}
      </button>
    )}
  </Row>
);

const WINDOW = { width: 1440, height: 900 };

/** Each part the book asks for by name (`book.js` `DH`). */
export const drawings = {
  icon: (name: string) => drawn(iconOf(name)),
  status: (status: Status, word: string, worded = false) =>
    drawn(<StatusMark status={status} word={word} worded={worded} />),
  placeChip: (
    of: DevhubLinkKind,
    name: string,
    status?: AgentStatus,
    small = false,
  ) =>
    drawn(
      <PlaceChip
        kind={of}
        status={status}
        onPress={nothing}
        {...(small ? { size: "small" } : {})}
      >
        {name}
      </PlaceChip>,
    ),
  itemLink: (
    of: "issue" | "pull",
    state: "open" | "done",
    number: number,
    title: string,
  ) => {
    const url = `https://github.com/acme/app/${of === "issue" ? "issues" : "pull"}/${String(number)}`;
    const known = knownItem(url, {
      title,
      state: state === "open" ? "open" : of === "pull" ? "merged" : "closed",
      ...(of === "pull" ? { pull: pullState() } : {}),
    });
    return drawn(
      of === "issue" ? (
        <IssueItemLink issue={known} menu={{}} />
      ) : (
        <PullItemLink pull={known} menu={{}} />
      ),
    );
  },
  row: async (said: RowSaid) => {
    const html = await drawn(
      <ListRow
        current={said.current === true}
        disabled={said.unavailable !== undefined}
        lines={
          said.detail === undefined && said.unavailable === undefined ? 1 : 2
        }
        onTake={nothing}
      >
        <PickerRowText
          glyph={said.glyph === undefined ? undefined : iconOf(said.glyph)}
          label={<span className="picker-label">{said.label}</span>}
          detail={said.detail}
          {...(said.unavailable === undefined
            ? {}
            : { unavailable: said.unavailable })}
        />
        {Object.keys(accessoryOf(said)).length === 0 ? null : (
          <span className="mac-list-accessory mac-caption">
            {accessoryOf(said).accessory?.(false)}
          </span>
        )}
      </ListRow>,
    );
    return said.selected === true
      ? html.replace('aria-selected="false"', 'aria-selected="true"')
      : html;
  },
  segmented: (options: readonly string[], chosen: string) =>
    drawn(
      <Segmented
        label="表示"
        options={options.map((label) => ({ id: label, label }))}
        chosen={chosen}
        onChoose={nothing}
      />,
    ),
  titlebar: (o: {
    readonly title?: string;
    readonly unread?: number;
    readonly awake?: boolean;
  }) => {
    window.devhub = quietBridge({
      onWindowTitle: (listener: (title: string) => void) => {
        listener(o.title ?? "devhub — DevHub");
        return nothing;
      },
    });
    return drawn(
      <TitleBar
        sidebarCollapsed={false}
        canGoBack
        canGoForward={false}
        keepAwake={o.awake === true}
        unreadNotifications={o.unread ?? 2}
      />,
    );
  },
  sidebar: sidebarOf,
  strip: async (
    tabs: readonly TabSaid[],
    o: { readonly refused?: boolean } = {},
  ) =>
    dragMarks(
      await drawn(
        <TabStrip
          {...STRIP}
          tabs={tabs.map(stripTab)}
          {...(o.refused === true ? { lockRefused: 1 } : {})}
        />,
      ),
      tabs,
    ),
  /** One tab, out of its strip. */
  tab: async (said: TabSaid) => {
    const holder = document.createElement("div");
    holder.innerHTML = dragMarks(
      await drawn(<TabStrip {...STRIP} tabs={[stripTab(said, 0)]} />),
      [said],
    );
    return holder.querySelector(".devhub-tab")!.outerHTML;
  },
  markdown: (source: string) =>
    drawn(
      <ConversationActionsProvider value={fakeActions()}>
        <Markdown source={source} streaming={false} />
      </ConversationActionsProvider>,
    ),
  tooltip: async (lines: readonly TooltipLine[]) => {
    // Its box is placed by its size, which jsdom lays out as none.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 220, 34),
    );
    showTooltip({ lines, anchor: { x: 8, y: 120, width: 232, height: 28 } });
    const html = await drawn(
      <TooltipApp windowSize={WINDOW} column={248} />,
      ".tooltip-box",
    );
    act(hideTooltip);
    vi.restoreAllMocks();
    return html;
  },
  /**
   * The command line. Its field and its completion are Monaco's, which draws
   * nothing without a browser: what is Monaco's is laid out here as Monaco
   * lays it out, and dressed by the Editor's sheets.
   */
  commandLine: (o: {
    readonly typed: string;
    readonly rows: readonly string[];
    readonly current?: number;
  }) =>
    drawn(
      <div
        className="mac-float devhub-editor-page devhub-editor-cmdline"
        data-height="modal"
        data-kind="command"
      >
        <div className="devhub-editor-cmdline-field">
          <code className="devhub-editor-cmdline-kind">:</code>
          <code className="devhub-editor-cmdline-line">
            {o.typed}
            <span className="book-caret" />
          </code>
        </div>
        {o.rows.length === 0 ? null : (
          <div className="devhub-editor-cmdline-body">
            <ul className="devhub-editor-cmdline-history" role="listbox">
              {o.rows.map((line, at) => (
                <li key={line} role="presentation">
                  <ListRow
                    current={at === o.current}
                    className="devhub-editor-cmdline-row"
                    onTake={nothing}
                  >
                    <code className="devhub-editor-cmdline-row-line">
                      {line}
                    </code>
                  </ListRow>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>,
    ),
  /** Monaco's completion menu and the details beside it. */
  completion: (
    rows: readonly (readonly [string, string])[],
    typed: string,
    type: string,
    docs: string,
  ) =>
    drawn(
      <div className="devhub-editor-page book-completion">
        <div className="monaco-editor">
          <div className="suggest-widget visible">
            <div className="tree">
              <div className="monaco-list">
                {rows.map(([name, of], at) => (
                  <div
                    key={name}
                    className={`monaco-list-row show-file-icons${at === 0 ? " focused" : ""}`}
                  >
                    <div
                      className={`suggest-icon codicon codicon-symbol-${of}`}
                    >
                      {String.fromCharCode(
                        getCodiconFontCharacters()[`symbol-${of}`]!,
                      )}
                    </div>
                    <div className="contents">
                      <div className="main">
                        <div className="left">
                          <div className="monaco-icon-label">
                            <span className="monaco-highlighted-label">
                              <span className="highlight">{typed}</span>
                              {name.slice(typed.length)}
                            </span>
                          </div>
                        </div>
                        <div className="right">
                          <span className="details-label">{of}</span>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>
          <div className="suggest-details detail-and-doc">
            <div className="monaco-scrollable-element">
              <div className="body">
                <div className="header">
                  <p className="type">{type}</p>
                </div>
                <div className="docs">{docs}</div>
              </div>
            </div>
          </div>
        </div>
      </div>,
    ),
  settings: () =>
    drawn(<SettingsApp client={testClient(testConfig()).client} />),
  setting: (o: Parameters<typeof settingRow>[0]) =>
    drawn(settingRow(o), undefined, () => {
      if (o.problem !== undefined)
        fireEvent.change(document.querySelector("input.mac-field")!, {
          target: { value: o.field },
        });
    }),
  history: (
    rows: readonly (NoticeSaid & {
      readonly minutes: number;
      readonly unread?: boolean;
    })[],
  ) =>
    drawn(
      <NotificationHistory
        onDismiss={nothing}
        rows={rows.map((said, index) => ({
          ...toastProps([said]).toasts[0]!,
          id: index + 1,
          at: NOW - said.minutes * 60_000,
          unread: said.unread === true,
        }))}
      />,
      ".mac-float",
    ),
  handle: (o: {
    readonly open?: boolean;
    readonly under?: PageLook;
    readonly shared?: boolean;
    readonly zoomed?: boolean;
    readonly broadcast?: boolean;
    readonly locked?: boolean;
    readonly bound?: boolean;
  }) =>
    drawn(
      <PaneHandle
        pane={aPageId("p1")}
        style={{}}
        near={o.open === true}
        beneath={o.under}
        shared={o.shared === true}
        zoomed={o.zoomed === true}
        broadcast={o.broadcast === true}
        locked={o.locked === true}
        bound={o.bound === true}
        dragged={false}
        act={nothing}
        menu={[]}
        onGrip={nothing}
      />,
    ),
  conversation: conversationOf,
  browser: browserOf,
  graph: graphOf,
  statusbar: statusBarOf,
  notice: (said: NoticeSaid) =>
    drawn(
      <ToastStack
        {...toastProps([said])}
        hideAfterSeconds={0}
        onDismiss={nothing}
        onHide={nothing}
        onSeen={nothing}
        onAct={nothing}
        onCopy={() => Promise.resolve()}
      />,
      ".toast",
    ),
  empty: (o: {
    readonly glyph?: string;
    readonly title: string;
    readonly message: string;
    readonly action?: string;
  }) =>
    drawn(
      <Empty
        {...(o.glyph === undefined ? {} : { glyph: iconOf(o.glyph) })}
        title={o.title}
        message={o.message}
        {...(o.action === undefined
          ? {}
          : {
              actions: { quiet: { label: o.action, run: nothing } },
            })}
      />,
    ),
  dialog: (
    o: Pick<
      DialogProps,
      "title" | "question" | "note" | "problem" | "answers"
    > &
      Partial<Pick<DialogProps, "cancel" | "field">>,
    /** Its answers do not fit side by side, which the app measures. */
    column = false,
  ) =>
    drawn(
      <Dialog {...o} onChoose={nothing} onCancel={nothing} />,
      ".mac-dialog",
    ).then((html) =>
      column
        ? html.replace(/(class="mac-answers[^"]*")/u, '$1 data-column=""')
        : html,
    ),
  picker: async (o: {
    readonly title?: string;
    readonly question?: string;
    readonly placeholder?: string;
    readonly query?: string;
    readonly items: readonly RowSaid[];
    /** The first row is a conversation, and is shown beside the list. */
    readonly preview?: boolean;
    readonly note?: string;
  }) => {
    const still =
      o.preview === true ? await conversationOf({ done: true }) : undefined;
    render(
      <Picker
        title={o.title ?? "コマンド"}
        question={o.question}
        placeholder={o.placeholder ?? ""}
        initialQuery={o.query ?? ""}
        items={o.items.map(item)}
        preview={
          still === undefined
            ? "none"
            : {
                aside: (
                  <RowPreview
                    of="0"
                    preview={{
                      kind: "still",
                      node: <div dangerouslySetInnerHTML={{ __html: still }} />,
                    }}
                  />
                ),
              }
        }
        {...(o.note === undefined ? {} : { note: o.note })}
        onChoose={nothing}
        onCancel={nothing}
      />,
    );
    // What is typed is the field's value, which HTML says as an attribute.
    for (const field of document.querySelectorAll("input"))
      field.setAttribute("value", field.value);
    return taken(".mac-float", document.body);
  },
} satisfies Record<string, (...args: never[]) => string | Promise<string>>;
