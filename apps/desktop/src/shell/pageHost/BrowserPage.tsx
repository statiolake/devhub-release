/**
 * A tab of a Workspace's browser at its pane in the layout tree
 * (`main/pane/browserPages.ts`, `docs/browser.md`): the pane's own
 * chrome round the tab's view, which main lays to this pane's page slot
 * (`PageSlot`, `browserPlaces.ts`). Several tabs may be on screen at once,
 * each in a pane of its own; the browser's tab in front is the one the
 * person last acted in (a press, a key in its pane selects it), and what is
 * the browser's whole — an Agent asking, a site asking, a download, the
 * comments — is drawn in that tab's pane.
 *
 * - **The toolbar**: Back, Forward, Reload (Stop while loading), the address
 *   (`Cmd+L`), the pick button, システムブラウザで開く, who drives, new tab
 *   ([+], and a chevron whose menu has New Full Session Tab and New
 *   Incognito Tab: `NewTabSplit`). A tab is closed from its cross in the
 *   tabs or by `Cmd+W`, not from the toolbar. While an
 *   Agent drives, the toolbar takes the accent and names it, with Take over (`Cmd+Q Cmd+T`); while it waits
 *   for the person, the waiting colour, with Hand back and what it asked
 *   under it. No border is drawn round the page.
 * - **A page that shows nothing**: its navigation failed or its renderer
 *   went. Its view is not shown, and the pane says what happened in its
 *   pane, with Reload (`PageProblem`). A tab kept from the last run (or asleep) and
 *   not loaded yet (`unloaded`) says so instead, as it is shown: showing it
 *   is what loads it.
 * - **Comments on the page** (`Comments`): the pick button (`Cmd+Shift+C`)
 *   picks elements of the page in front; each pick is a comment in the
 *   drawer under the toolbar, numbered as its pin over the page, and Send
 *   delivers them all to the Workspace's Agent. Esc stops picking.
 * - **The find bar** (`Cmd+F`) is a row of the chrome, over the page: what
 *   DevHub draws over a page would make it a still.
 * - **A blank tab** (a new one) puts the keys in its address.
 * - **What an Agent may do with the browser** is that Agent's own grants,
 *   on its page's status bar, not this page's (`statusBar/agentAccess.tsx`).
 *   It is about the Agents only: the person opens any container whatever
 *   they say.
 *
 * Closing the pane leaves the tab open (the picker shows it again);
 * closing the tab closes every pane of it.
 */

import { leavesBy } from "../components/shell/leavesBy";
import type { BrowserTabId } from "../../model/browserTabId";
import type { PageId } from "../../model/pageId";
import { CANNOT_DO_LABEL } from "../../model/noticeWords";
import { isBlankTab } from "../../model/browserAddress";
import type { FindHears } from "../find/engine";
import { Empty, Failure } from "../components/shell/SurfaceState";
import { usePageNotices } from "../pageNotices/registry";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { useFloatSlot } from "../window/floats";
import type {
  BrowserChromeWire,
  PageHostAction,
  PageHostWire,
} from "../../ipc/pageHost";
import { pageGoneWords, type PageProblem } from "../../model/browserStates";
import { shellBridge } from "../window/bridge";
import { runCommandLine } from "../window/runCommandLine";
import { useWaitSaid } from "../motion";
import { usePageHost } from "./pageHostBridge";
import { documentModel } from "../model/documentModel";
import {
  findable,
  type BrowserCommandId,
  pageToCome,
  shownTab,
} from "../../model/browserCommands";
import { BrowserTabs } from "./BrowserTabs";
import { Comments } from "./BrowserComments";
import {
  type PaneCommand,
  BrowserToolbar,
  browserState,
  GIVE_WITH_WORDS,
} from "./BrowserToolbar";
import { BrowserQuestion } from "./BrowserQuestion";
import { BrowserFind } from "./browserFind";
import { FindBar } from "../find/FindBar";
import { useFind } from "../find/useFind";
import { commandLabel } from "../../model/commands";
import { downloadPercent } from "../../model/voiceInput";

/**
 * A browser pane: its chrome round the tab it shows. Its region is the
 * pane's (`regionPage`): showing another tab changes `tab`, and the strip
 * and the toolbar stay.
 */
export function BrowserPage({
  tab,
  focused,
  slot,
  pane,
}: {
  readonly tab: BrowserTabId;
  /** The pane this view is in: what its strip switches (`pane switch`). */
  readonly pane: PageId;
  /** Its pane has the keys in the tree on screen. */
  readonly focused: boolean;
  /** Where its page is seen: the slot its view is laid to (`slots.ts`). */
  readonly slot: BrowserPaneProps["slot"];
}) {
  const { bridge } = usePageHost();
  const [side, setSide] = useState<PageHostWire | undefined>(undefined);
  useEffect(() => {
    let live = true;
    // Drawn with the arrangement main said before it (`atFrame`): a tab
    // closed is gone from the chrome only as its pane shows the next one.
    const off = bridge.onPageHost((next) => {
      documentModel().atFrame(() => {
        if (live) setSide(next);
      });
    });
    return () => {
      live = false;
      off();
    };
  }, [bridge]);
  const send = useCallback(
    (action: PageHostAction) => {
      void bridge.act(action).catch(documentModel().raise);
    },
    [bridge],
  );
  const front = side?.browser.activeTab;
  // What is done in this pane is done to its tab: it is the browser's tab
  // in front first.
  const comeForward = useCallback(() => {
    if (front !== tab) send({ kind: "select-tab", id: tab });
  }, [send, front, tab]);
  const act = useCallback(
    (action: PageHostAction) => {
      comeForward();
      send(action);
    },
    [send, comeForward],
  );
  // A browser pane's command (`BrowserCommandId`), as its key runs it: on
  // the tab in front, which this pane's is made first. A refusal is said.
  const run = useCallback(
    (command: PaneCommand) => {
      comeForward();
      runCommandLine(command);
    },
    [comeForward],
  );
  // The keys coming to its pane: its tab in front. Said as the keys come,
  // never kept so: a tab brought to the front elsewhere (a link opened in a
  // new tab, an Agent's) is in front before its pane has the keys, and a
  // pane that put its own back then undid it (`docs/browser.md`).
  const known = side !== undefined && shownTab(side.browser, tab) !== undefined;
  const frontNow = useRef(front);
  frontNow.current = front;
  useEffect(() => {
    if (focused && known && frontNow.current !== tab)
      send({ kind: "select-tab", id: tab });
  }, [focused, known, tab, send]);
  const workspace = side?.workspaceId;
  const show = useCallback(
    (to: number) => {
      if (workspace === undefined) return;
      void shellBridge()
        .paneAct(workspace, ["switch", pane, String(to)])
        .catch(documentModel().raise);
    },
    [workspace, pane],
  );
  if (side === undefined) return null;
  return (
    <BrowserPane
      show={show}
      workspaceId={side.workspaceId}
      browser={side.browser}
      tab={tab}
      focused={focused}
      act={act}
      send={send}
      run={run}
      slot={slot}
    />
  );
}

/** What the pane of one browser tab is handed, and its parts with it. */
export interface BrowserPaneProps extends PageHostWire {
  readonly tab: BrowserTabId;
  readonly focused: boolean;
  readonly act: (action: PageHostAction) => void;
  /** What names its tab itself: the tab in front stays. */
  readonly send: BrowserPaneProps["act"];
  /** Run a browser pane's command on this pane's tab (`BrowserCommandId`). */
  readonly run: (command: PaneCommand) => void;
  /** Show another of the browser's tabs in this view. */
  readonly show: (tab: BrowserTabId) => void;
  /** Where its page is seen (`slots.ts`). */
  readonly slot: (element: HTMLElement | null) => void;
}

/** A tab's pane as drawn, apart from the bridge. */
function BrowserPane({
  workspaceId,
  browser,
  tab,
  focused,
  act,
  send,
  run,
  show,
  slot,
}: BrowserPaneProps) {
  const own = shownTab(browser, tab);
  const pane = useRef<HTMLDivElement>(null);
  const searchable = own !== undefined && findable(own);
  const toPage = useCallback(() => {
    // The field lets go of the keys first: one being typed in keeps them.
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    act({ kind: "focus-page" });
  }, [act]);
  const find = useFind({ element: pane, shown: searchable, focus: toPage });
  const search = useRef<BrowserFind | undefined>(undefined);
  const startFind = useCallback(
    ({ changed }: FindHears) => {
      search.current = new BrowserFind(tab, send, changed);
      return search.current;
    },
    [tab, send],
  );
  const found = own?.found;
  const [writing, setWriting] = useState<WordsAnswer | undefined>(undefined);
  useEffect(() => {
    search.current?.found(found);
  }, [found]);
  // Shown, a tab not loaded yet is loaded: said only if that takes long.
  const unloadedSaid = useWaitSaid(own?.unloaded === true);
  if (own === undefined)
    // Its tab is opening again (kept from the last run), or closing.
    return <div className="browser-pane" data-state="off" />;
  const state = browserState(browser, own);
  const inFront = browser.activeTab === tab;
  // Only while there is what it answers: handed back by the keys, or the
  // ask gone, the field goes too.
  const writes =
    writing === "hand-back" && browser.holder === "person"
      ? writing
      : writing === "decline" && browser.ask !== undefined
        ? writing
        : undefined;
  // Gone, it is not there again with the next one.
  if (writing !== writes) setWriting(writes);
  const problem = own.problem;
  return (
    <div className="browser-pane" data-state={state} ref={pane}>
      <div className="browser-chrome">
        <BrowserTabs
          workspaceId={workspaceId}
          tabs={browser.tabs}
          shown={tab}
          show={show}
          act={act}
        />
        <BrowserToolbar
          browser={browser}
          tab={own}
          act={act}
          toPage={toPage}
          run={run}
          writeWords={() => {
            setWriting("hand-back");
          }}
          state={state}
          inFront={inFront}
          blankWithKeys={focused && isBlankTab(own.url)}
        />
        {searchable && find.finding ? (
          <FindBar
            ref={find.bar}
            start={startFind}
            scope={{ key: String(tab), name: "ページを検索中" }}
            noWord="単語単位では検索できません: ページの検索は Chromium の検索で、単語の区切りを扱いません。"
            onClose={find.close}
          />
        ) : null}
        {inFront ? <Notes browser={browser} write={setWriting} /> : null}
        {writes === undefined ? null : (
          <WordsForm
            key={writes}
            answer={writes}
            act={act}
            close={() => {
              setWriting(undefined);
              toPage();
            }}
          />
        )}
        {inFront && browser.comments !== undefined ? (
          <Comments comments={browser.comments} act={act} run={run} />
        ) : null}
      </div>
      {/* What DevHub draws over a page an Agent operates — the guard, its
          cursor, the pins — is the page's overlay, a view of DevHub's own
          main lays over the page (`pageOverlay/`). */}
      <PageSlot
        slot={slot}
        awaited={pageToCome(own)}
        over={
          inFront && browser.prompt !== undefined ? (
            <BrowserQuestion
              // Each question is one of its own: one that takes another's
              // place has only just come up.
              key={browser.prompt.id}
              prompt={browser.prompt}
              act={act}
              pane={pane}
              focused={focused}
              toPage={toPage}
            />
          ) : null
        }
      >
        {unloadedSaid ? (
          <Empty
            title="このタブはまだ読み込んでいません。"
            message={`${own.url} — 表示すると読み込みます。`}
          />
        ) : problem !== undefined ? (
          <PageProblem problem={problem} run={run} />
        ) : null}
      </PageSlot>
    </div>
  );
}

/**
 * Where the tab's page is seen: the tab's view is laid to this element's
 * rectangle (`browserPlaces.ts`). What it holds instead of a page (a page
 * that shows nothing) is drawn on the pane's ground, the view hidden.
 */
function PageSlot({
  slot,
  awaited,
  over,
  children,
}: {
  readonly slot: BrowserPaneProps["slot"];
  /** Its page has not come yet: no keys go to it until it has (`browserPlaces.ts`). */
  readonly awaited: boolean;
  /**
   * What is drawn over the page (a site's question): a float, drawn in
   * the float layer over the slot (`window/floats.ts`), so the page is a
   * still while it is up.
   */
  readonly over: ReactNode;
  readonly children: ReactNode;
}) {
  const [own, setOwn] = useState<HTMLDivElement | null>(null);
  const ref = useCallback(
    (element: HTMLDivElement | null) => {
      slot(element);
      setOwn(element);
    },
    [slot],
  );
  const floats = useFloatSlot(over === null ? null : own);
  return (
    <div
      className="browser-page-slot"
      data-page-host-page=""
      data-awaited={awaited ? "" : undefined}
      ref={ref}
    >
      {children}
      {over === null || floats === null ? null : createPortal(over, floats)}
    </div>
  );
}

/**
 * What the browser says about the tab in front, as its page notices
 * (`usePageNotices`): an Agent asking the person for something while the page
 * is the person's, and the download under way. What the ask is answered with
 * in words (`WordsForm`) is written under the toolbar.
 */
function Notes({
  browser,
  write,
}: {
  readonly browser: BrowserChromeWire;
  /** Open the field for the words of this answer. */
  readonly write: (answer: WordsAnswer) => void;
}) {
  const { ask } = browser;
  // One waiting for the person's answer is the question itself, not news.
  const download = browser.downloads
    .filter((one) => one.state === "progressing" && one.waiting !== true)
    .at(-1);
  const downloaded =
    download === undefined
      ? undefined
      : downloadPercent(download.received, download.total);
  usePageNotices("browser", [
    ...(ask === undefined
      ? []
      : [
          {
            key: "ask",
            level: "info" as const,
            summary: `${ask.by} からの依頼: ${ask.text}`,
            detail: `ページはあなたが操作中: 返すまで ${ask.by} は待機し、このブラウザでは何もしません。`,
            actions: [
              {
                label: GIVE_WITH_WORDS,
                run: () => {
                  write("hand-back");
                },
              },
              {
                label: CANNOT_DO_LABEL,
                run: () => {
                  write("decline");
                },
              },
            ],
          },
        ]),
    ...(download === undefined
      ? []
      : [
          {
            key: `download:${download.id}`,
            level: "info" as const,
            summary: `${download.name} をダウンロード中${
              downloaded === undefined ? "…" : ` — ${String(downloaded)}%`
            }`,
          },
        ]),
  ]);
  return null;
}

/** What the person answers with words of their own: the browser handed back, or the ask declined. */
type WordsAnswer = Extract<PageHostAction["kind"], "hand-back" | "decline">;

const WORDS_FIELD: Readonly<Record<WordsAnswer, string>> = {
  "hand-back": "エージェントに伝えること（操作の結果、返す理由など）",
  decline: "できない理由（エージェントに伝える）",
};

/** The field those words are written in, under the toolbar. */
function WordsForm({
  answer,
  act,
  close,
}: {
  readonly answer: WordsAnswer;
  readonly act: BrowserPaneProps["act"];
  readonly close: () => void;
}) {
  const [words, setWords] = useState("");
  return (
    <form
      className="browser-note browser-note-form"
      onKeyDown={(event) => {
        // Words are kept nowhere else: with some, it is キャンセル that drops them.
        if (words === "" && leavesBy(event)) close();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        act({ kind: answer, words });
        close();
      }}
    >
      <input
        autoFocus
        className="mac-field"
        placeholder={WORDS_FIELD[answer]}
        aria-label={WORDS_FIELD[answer]}
        value={words}
        onChange={(event) => setWords(event.target.value)}
      />
      <button type="button" className="mac-button" onClick={close}>
        キャンセル
      </button>
      <button type="submit" className="mac-button" data-kind="primary">
        {answer === "hand-back" ? "伝えて返す" : "伝える"}
      </button>
    </form>
  );
}

const NO_ANSWER = "接続先が応答しませんでした。";

/** What a failed load means, in words, by Chromium's name for it; any other has its name only. */
const LOAD_ERROR_WORDS: Readonly<Record<string, string>> = {
  ERR_CONNECTION_REFUSED:
    "この接続先では、何も待ち受けていません。サーバーが動いているか確認してください。",
  ERR_CONNECTION_RESET: "接続先が接続を切りました。",
  ERR_EMPTY_RESPONSE: "接続先が何も返さずに接続を切りました。",
  ERR_CONNECTION_TIMED_OUT: NO_ANSWER,
  ERR_TIMED_OUT: NO_ANSWER,
  ERR_NAME_NOT_RESOLVED:
    "この名前のサーバーが見つかりません。アドレスを確認してください。",
  ERR_INTERNET_DISCONNECTED: "ネットワークにつながっていません。",
  ERR_ADDRESS_UNREACHABLE: "接続先に届きません。",
};

/**
 * The tab in front shows nothing — its navigation failed, or its renderer
 * went — and says so in the page's pane, with the one way back. Electron
 * draws neither case (no error page of Chromium's, no sad tab): left to
 * it, the area was white, or empty, with nothing to say why.
 */
function PageProblem({
  problem,
  run,
}: {
  readonly problem: PageProblem;
  readonly run: (command: BrowserCommandId) => void;
}) {
  // The surface's own failure (`SurfaceState`), in the page's place; its
  // one way back is its primary, under Return.
  const reload = {
    label: commandLabel("browser_reload"),
    run: () => run("browser_reload"),
  };
  // It may answer again, and the person may be typing in it: its reload
  // takes no key.
  if (problem.kind === "hung")
    return (
      <Failure
        summary="このページは応答していません。"
        detail="ページのスクリプトが終わらずに動き続けています。終わればページに戻ります。待たずに再読み込みすることも、別のアドレスを開くこともできます。"
        actions={{ quiet: reload }}
      />
    );
  return problem.kind === "crashed" ? (
    <Failure
      summary="このページはクラッシュしました。"
      detail={`ページのレンダラーが${pageGoneWords(problem.reason)}ため、表示できるものが残っていません。再読み込みすると再び開始します。`}
      actions={{ primary: reload }}
    />
  ) : (
    <Failure
      summary="このページを開けませんでした。"
      detail={`${LOAD_ERROR_WORDS[problem.error] ?? ""}${problem.url} — ${problem.error} (${String(problem.code)})`}
      actions={{ primary: reload }}
    />
  );
}
