/**
 * The Workspace's layout tree for the Editor page under Electron
 * (`editor-under-electron.mjs`, `bench-large.mjs`), kept as main keeps it:
 * the app's own `TreeLayout` and `PaneService`, the Editor's windows the
 * pages of `editorPages` through `EditorPanes`, its reading
 * published to the page as the app says it: the tree on the window's
 * arrangement, what its panes are called on the snapshot (each answered
 * when asked too, which the page does after a pane command's answer). The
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
  const { CHANNELS } = await load("ipc/contract.js");
  const { TreeLayout } = await load("main/pane/treeLayout.js");
  const { PaneService } = await load("main/pane/paneService.js");
  const { PaneOwners } = await load("main/pane/owners.js");
  const { editorPages } = await load("main/pane/editorPages.js");
  const { EditorPanes } = await load("main/editorHost/panes.js");
  const { PANE_COMMAND } = await load("model/paneCommands.js");
  const { leaves } = await load("model/layoutTree.js");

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
    layout: undefined,
    labels: {},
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
    revision: state.revision,
    trees: [
      {
        editorKey: WORKSPACE,
        workspaceId: WORKSPACE,
        ...(state.layout === undefined ? {} : { layout: state.layout }),
      },
    ],
    others: [],
    sides: [],
    editors: [],
  });
  const publish = () => {
    state.revision += 1;
    if (state.page !== undefined && !state.page.isDestroyed()) {
      state.page.send(CHANNELS.windowArrangementChanged, arrangement());
      state.page.send(CHANNELS.snapshotChanged, snapshot());
    }
  };
  const places = new EditorPanes((_workspaceId, ask) => {
    state.page?.send(CHANNELS.editorPaneAsk, ask);
  });
  const layout = new TreeLayout(
    {
      layout: () => state.layout,
      setLayout: (_workspaceId, next) => {
        state.layout = next;
        publish();
      },
      ended: () => undefined,
      setLabels: (_workspaceId, labels) => {
        state.labels = Object.fromEntries(labels);
        publish();
      },
      anomaly: (message) => state.anomalies.push(message),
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
  const panes = new PaneService({
    layout,
    ptys: () => Promise.reject(new Error("no terminals in this test")),
    owners: new PaneOwners(),
    workspaces: () => [
      {
        id: WORKSPACE,
        name: "work",
        root: "/work",
        machine: "local",
        scratch: false,
      },
    ],
    viewedWorkspace: () => WORKSPACE,
    agentName: () => undefined,
    touched: () => undefined,
    anomaly: (message) => state.anomalies.push(message),
    showPage: () => Promise.resolve(),
    ask: (question) => {
      state.questions.push(question);
      const next = state.answers.shift();
      return {
        answer: Promise.resolve(
          typeof next === "function" ? next(question) : (next ?? -1),
        ),
        close: () => undefined,
      };
    },
  });

  /** The Editor on screen, as main shows it: its window's place, or a new one. */
  const showEditor = async () => {
    const now = layout.current(WORKSPACE);
    if (now !== undefined && leaves(now).some((place) => place.of === "editor"))
      return;
    const what = { kind: "new", of: "editor", editor: {} };
    await layout.newTab(WORKSPACE, { focus: true, what });
  };

  ipcMain.handle(CHANNELS.getSnapshot, (event) => {
    state.page = event.sender;
    return snapshot();
  });
  ipcMain.handle(CHANNELS.getWindowArrangement, (event) => {
    state.page = event.sender;
    return arrangement();
  });
  // A press on a place (the page's `.editor-test-place`), as the window's
  // region sends it for a page (`PageApp`).
  ipcMain.handle(CHANNELS.paneAct, async (_event, _workspaceId, words) => {
    await panes.runWords(PANE_COMMAND, [...words, "--workspace", WORKSPACE], {
      actor: { kind: "person" },
    });
  });
  ipcMain.handle(CHANNELS.runEditorPane, async (_event, words, byKey) => {
    state.commands.push({ words, byKey });
    await panes.runWords(PANE_COMMAND, [...words, "--workspace", WORKSPACE], {
      actor: { kind: "person" },
      byKey,
    });
  });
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
   * instead (`splitPlace`).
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
  ipcMain.on(CHANNELS.editorWindows, (event, windows) => {
    state.page = event.sender;
    places.report(WORKSPACE, windows);
    const first = !shown;
    shown = true;
    void layout
      .list(WORKSPACE)
      .then(() => (first ? showEditor() : undefined))
      .catch((error) => state.anomalies.push(String(error)));
  });
  ipcMain.handle(CHANNELS.takeEditorPaneAsks, (event) => {
    state.page = event.sender;
    return places.take(WORKSPACE);
  });
  ipcMain.on(CHANNELS.answerEditorPane, (_event, id, answer) => {
    places.answer(WORKSPACE, id, answer);
  });
  return state;
}
