/**
 * The Workspace's layout tree for the Editor page under Electron
 * (`editor-under-electron.mjs`, `bench-large.mjs`), kept as main keeps it:
 * the app's own `TreeLayout` and `PaneService`, the Editor's windows the
 * pages of `editorPages` through `EditorPanes`, its reading
 * published to the page as the app says it: the tree on the window's
 * arrangement, what its panes are called on the snapshot (each a state, and
 * answered when asked too, which the page does after a pane command's
 * answer). The
 * page lays its places out of that reading (`page.tsx`).
 */

/** The test's one Workspace (the page's `WORKSPACE`). */
export const WORKSPACE = "w1";

/**
 * Answer the page's tree channels on `ipcMain`, with main's modules from
 * `mainOut` (the test's build of them). Returns what the test reads and
 * steers: the pane commands sent, the questions put up and the answers to
 * give them, the anomalies, and the tree itself.
 */
export async function answerTheTree(ipcMain, mainOut) {
  const load = (path) => import(new URL(path, mainOut).href);
  const { EDITOR_CALLS } = await load("ipc/editor.js");
  const { PROJECTION_CALLS } = await load("ipc/appShell.js");
  const { PANE_CALLS } = await load("ipc/panes.js");
  const { SAID_CALLS } = await load("ipc/said.js");
  const { WINDOW_CALLS } = await load("ipc/window.js");
  const { TreeLayout } = await load("main/pane/treeLayout.js");
  const { PaneService } = await load("main/pane/paneService.js");
  const { PaneOwners } = await load("main/pane/owners.js");
  const { Questions } = await load("main/questions/questions.js");
  const { editorPages } = await load("main/pane/editorPages.js");
  const { EditorPanes } = await load("main/editorHost/panes.js");
  const { PANE_COMMAND } = await load("model/paneCommands.js");
  const { allPanes } = await load("model/layoutShape.js");

  const state = {
    /** Every pane command the page sent, as its words, and whether a key sent it. */
    commands: [],
    /** The questions the tree put up (a key's refused close)… */
    questions: [],
    /**
     * …and the answers to give them, in turn (none: cancel): a row's
     * index, or what finds it in the question put up.
     */
    answers: [],
    /** What the tree said should not happen. */
    anomalies: [],
    /** What it told the person it did by a rule of its own. */
    told: [],
    layout: undefined,
    said: { labels: new Map(), looks: new Map() },
    /** What each pane is called, by its id. */
    get labels() {
      return Object.fromEntries(state.said.labels);
    },
    revision: 0,
    page: undefined,
  };
  const snapshot = () => ({
    revision: state.revision,
    workspaces: [
      {
        id: WORKSPACE,
        terminalLabels: state.labels,
      },
    ],
  });
  /** The window's arrangement, as much of it as an Editor reads: its tree. */
  const arrangement = () => ({
    trees: [
      {
        editorKey: WORKSPACE,
        workspaceId: WORKSPACE,
        ...(state.layout === undefined ? {} : { layout: state.layout }),
      },
    ],
    sides: [],
    editors: [],
  });
  const publish = () => {
    state.revision += 1;
    if (state.page !== undefined && !state.page.isDestroyed()) {
      state.page.send(WINDOW_CALLS.onWindowArrangement.channel, arrangement());
      state.page.send(PROJECTION_CALLS.onSnapshot.channel, snapshot());
    }
  };
  const places = new EditorPanes((_workspaceId, ask) => {
    state.page?.send(EDITOR_CALLS.onEditorPaneAsk.channel, ask);
  });
  const layout = new TreeLayout(
    {
      // No page here is a program: none waits for the login shell.
      started: () => Promise.resolve(),
      layout: () => state.layout,
      opened: () => true,
      setLayout: (_workspaceId, next) => {
        state.layout = next;
        publish();
      },
      ended: () => undefined,
      labels: () => state.said,
      setLabels: (_workspaceId, said) => {
        state.said = said;
        publish();
      },
      notAnew: (failure) => state.anomalies.push(String(failure)),
      tell: (message) => state.told.push(message),
    },
    [
      editorPages({
        windows: (workspaceId) => places.windows(workspaceId) ?? [],
        open: async (workspaceId, request) => {
          const answer = await places.ask(workspaceId, {
            kind: "open",
            ...request,
          });
          if ("error" in answer) throw new Error(answer.error);
          return answer.window;
        },
        save: async (workspaceId, windows) => {
          const answer = await places.ask(workspaceId, {
            kind: "save",
            windows,
          });
          if ("error" in answer) throw new Error(answer.error);
        },
        close: async (workspaceId, windows, force) => {
          const answer = await places.ask(workspaceId, {
            kind: "close",
            windows,
            force,
          });
          if ("error" in answer) throw new Error(answer.error);
        },
      }),
    ],
  );
  // What a pane command asks the person, drawn by a window that answers at
  // once with what the test left for it.
  const questions = new Questions({
    window: () => ({
      // The person's own act each time: nothing is typed past it here.
      act: () => ({ theirs: () => true, answered: () => undefined }),
      ask: (question) => {
        state.questions.push(question);
        const next = state.answers.shift();
        return {
          id: String(state.questions.length),
          answer: Promise.resolve(
            typeof next === "function" ? next(question) : (next ?? -1),
          ),
        };
      },
      withdraw: () => undefined,
      updateModal: () => undefined,
    }),
  });
  const panes = new PaneService({
    layout,
    ptys: () => Promise.reject(new Error("no terminals in this test")),
    // Kept for the run alone: there is no file of them here.
    owners: new PaneOwners({
      value: new Map(),
      changedAtOnce: () => undefined,
    }),
    workspaces: () => [
      {
        id: WORKSPACE,
        name: "work",
        root: "/work",
        machine: "local",
        scratch: false,
      },
    ],
    canonicalPath: (path) => Promise.resolve(path),
    viewedWorkspace: () => WORKSPACE,
    agentName: () => undefined,
    agentIsOf: () => false,
    touched: () => undefined,
    anomaly: (message) => state.anomalies.push(message),
    // No terminal in the tree, so none holds or is given a grant.
    terminalAccess: {
      grants: () => [],
      held: () => ({ on: [], here: [] }),
      defaults: () => [],
      set: () => undefined,
      reset: () => undefined,
    },
    showPage: () => Promise.resolve(),
    // No Agent is started here.
    free: () => Promise.resolve(),
    // ⌘⇧T, which opens a closed page again, is not this test's.
    closed: () => undefined,
    questions,
  });

  /** The Editor on screen, as main shows it: its window's place, or a new one. */
  const showEditor = async () => {
    const now = layout.current(WORKSPACE);
    if (
      now !== undefined &&
      allPanes(now).some((place) => place.of === "editor")
    )
      return;
    const what = { kind: "new", of: "editor", editor: {} };
    await layout.newTab(WORKSPACE, { focus: true, what });
  };

  ipcMain.on(PROJECTION_CALLS.onSnapshot.channel, (event) => {
    state.page = event.sender;
    event.sender.send(PROJECTION_CALLS.onSnapshot.channel, snapshot());
  });
  ipcMain.on(WINDOW_CALLS.onWindowArrangement.channel, (event) => {
    state.page = event.sender;
    event.sender.send(WINDOW_CALLS.onWindowArrangement.channel, arrangement());
  });
  ipcMain.on(SAID_CALLS.askSaid.channel, (event) => {
    event.sender.send(SAID_CALLS.onSaid.channel, null);
  });
  // A press on a place (the page's `.editor-test-place`), as the window's
  // region sends it for a page (`PageApp`).
  ipcMain.handle(
    PANE_CALLS.paneAct.channel,
    async (_event, _workspaceId, words) => {
      await panes.runWords(PANE_COMMAND, [...words, "--workspace", WORKSPACE], {
        actor: { kind: "person" },
      });
    },
  );
  ipcMain.handle(
    EDITOR_CALLS.runEditorPane.channel,
    async (_event, words, byKey) => {
      state.commands.push({ words, byKey });
      await panes.runWords(PANE_COMMAND, [...words, "--workspace", WORKSPACE], {
        actor: { kind: "person" },
        own: true,
      });
    },
  );
  /**
   * The person shows the Editor (as main does when they do): its window's
   * place, or a new one. Once by itself, when the page first says its
   * windows; again by a test that closed every window.
   */
  state.showEditor = () => showEditor();
  /** A `pane` command as the person, for a test's own set-up. */
  state.act = (words) =>
    panes.runWords(PANE_COMMAND, [...words, "--workspace", WORKSPACE], {
      actor: { kind: "person" },
    });
  /**
   * The file tree made as the person makes any page: the new-page picker
   * (`pane split --choose`, `<D-q>v`'s line) answered with its row, left of
   * the tab's first pane (the top left, whatever the layout: `whole` when it
   * is the only one) so it is the leftmost, at a size so it is never stacked
   * instead (`split`, `model/layoutTree.ts`).
   */
  state.openFileTree = async () => {
    state.answers.push((question) =>
      question.rows.findIndex((row) => row.label === "ファイルツリー"),
    );
    await state.act([
      "split",
      "left",
      "--of",
      "first",
      "--size",
      "30",
      "--choose",
      "--focus",
    ]);
  };
  let shown = false;
  // The page said its windows: the tree agrees with them (`list`).
  ipcMain.on(EDITOR_CALLS.tellEditorWindows.channel, (event, windows) => {
    state.page = event.sender;
    places.report(WORKSPACE, windows);
    const first = !shown;
    shown = true;
    void layout
      .list(WORKSPACE)
      .then(() => (first ? showEditor() : undefined))
      .catch((error) => state.anomalies.push(String(error)));
  });
  ipcMain.handle(EDITOR_CALLS.takeEditorPaneAsks.channel, (event) => {
    state.page = event.sender;
    return places.take(WORKSPACE);
  });
  ipcMain.on(EDITOR_CALLS.answerEditorPane.channel, (_event, id, answer) => {
    places.answer(WORKSPACE, id, answer);
  });
  return state;
}
