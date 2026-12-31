/**
 * The Workspace's layout tree for the Editor page under Electron
 * (`editor-under-electron.mjs`, `bench-large.mjs`), kept by the app's own
 * `TreeLayout` and `PaneService` and published to the page as main publishes
 * it: the tree on the window's arrangement, what its panes are called on the
 * snapshot. `page.tsx` lays its places out of it.
 */

/** The page's `WORKSPACE`. */
export const WORKSPACE = "00000000-0000-4000-8000-0000000000a1";

/**
 * Answer the page's tree channels on `ipcMain`, with main's modules from
 * `mainOut` (the test's build of them).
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
  const { NO_PAGES, pagesOfKind } = await load("model/workspacePages.js");

  const state = {
    /** As its words, and whether a key sent it. */
    commands: [],
    questions: [],
    /**
     * The answers to `questions`, in turn (none: cancel): a row's index, or
     * what finds it in the question put up.
     */
    answers: [],
    anomalies: [],
    /** What it told the person it did by a rule of its own. */
    told: [],
    pages: NO_PAGES,
    faces: {},
    revision: 0,
    page: undefined,
  };
  const snapshot = () => ({
    revision: state.revision,
    workspaces: [
      {
        id: WORKSPACE,
        faces: state.faces,
      },
    ],
  });
  const arrangement = () => ({
    trees: [
      {
        workspaceId: WORKSPACE,
        ...state.pages,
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
      pages: () => state.pages,
      opened: () => true,
      setPages: (_workspaceId, next) => {
        state.pages = next;
        publish();
      },
      takenIn: () => undefined,
      faces: () => state.faces,
      setFaces: (_workspaceId, faces) => {
        state.faces = faces;
        publish();
      },
      notAnew: (failure) => state.anomalies.push(String(failure)),
      tell: (message) => state.told.push(message),
    },
    [
      editorPages({
        windows: (workspaceId) => places.windows(workspaceId) ?? [],
        open: async (workspaceId, window, request) => {
          const answer = await places.ask(workspaceId, {
            kind: "open",
            windowId: window,
            ...request,
          });
          if (answer.kind === "refused") throw new Error(answer.message);
        },
        save: async (workspaceId, windows) => {
          const answer = await places.ask(workspaceId, {
            kind: "save",
            windowIds: windows,
          });
          if (answer.kind === "refused") throw new Error(answer.message);
        },
        close: async (workspaceId, windows, force) => {
          const answer = await places.ask(workspaceId, {
            kind: "close",
            windowIds: windows,
            force,
          });
          if (answer.kind === "refused") throw new Error(answer.message);
        },
      }),
    ],
  );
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
            next === undefined
              ? { kind: "cancelled" }
              : { kind: "row", index: next(question) },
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
    terminalAccess: {
      grants: () => [],
      held: () => ({ on: [], here: [] }),
      defaults: () => [],
      set: () => undefined,
      reset: () => undefined,
    },
    showPage: () => Promise.resolve(),
    free: () => Promise.resolve(),
    closed: () => undefined,
    questions,
  });

  const showEditor = async () => {
    if (pagesOfKind(state.pages, "editor").length > 0) return;
    const what = { kind: "new", start: { kind: "editor", editor: {} } };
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
      await state.act(words);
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
   * Its window's place, or a new one: by itself when the page first says its
   * windows, and again by a test that closed every window.
   */
  state.showEditor = showEditor;
  /** A `pane` command as the person, for a test's own set-up. */
  state.act = (words) =>
    panes.runWords(PANE_COMMAND, [...words, "--workspace", WORKSPACE], {
      actor: { kind: "person" },
    });
  /**
   * The file tree through the new-page picker (`--choose`), left of the tab's
   * first pane so it is the leftmost, at a size so it is never stacked instead
   * (`split`, `model/layoutTree.ts`).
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
