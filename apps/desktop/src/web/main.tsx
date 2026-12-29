/**
 * The phone's page (`web.html`, `docs/web-ui.md`): signs in with the code a
 * QR code carried, puts the bridge where the window's components read it
 * (`window.devhub`), and draws `WebApp`.
 */

import { SETTINGS_HEADINGS } from "../model/settingsSections";
import { RETRY_LABEL } from "../model/noticeWords";
import { pageRoot } from "../shell/pageRoot";
import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { installMonoFont, installPalette, DARK } from "../shell/appearance";
import { PageBoundary } from "../shell/PageBoundary";
import type { AppError } from "../model/appError";
import {
  failureWords,
  installRootFailureHandler,
  operationFailed,
  reportUnhandled,
  subscribeToUnhandled,
} from "../shell/failure";
import { reloadPage } from "../shell/pageReload";
import {
  STREAM_FAILED,
  STREAM_SIGNED_OUT,
  PAGE_OF_ANOTHER_BUILD,
  SCAN_ANOTHER_CODE,
} from "../ipc/webWire";
import { createWebBridge } from "./bridge";
import { loadedAgain } from "./build";
import { Calls } from "./calls";
import { openEventStream } from "./eventStream";
import { Link } from "./link";
import { installLongPress } from "./longPress";
import { PhoneModals } from "./phoneModals";
import { PhoneUiStore } from "./phoneUi";
import { documentModel } from "../shell/model/documentModel";
import { followAddress } from "./here";
import { createRouter } from "./router";
import {
  askStream,
  beginSignedIn,
  checkSession,
  signOut,
  type StartStanding,
} from "./pageStart";
import { reach } from "./reach";
import { holdsUnsentWords } from "./unsent";
import { FailureStore, WebApp } from "./WebApp";
import { CannotStart, Connecting, SignIn } from "./SignIn";
import { takeSignInCode } from "./signInCode";
import { installRoleKeys } from "../shell/accessibility/roleKeys";
import { installFindKeys } from "../shell/find/finds";
import { listenPageDrops } from "../shell/pageDrops/router";
import "../shell/styles/tokens.css";
import "../shell/styles/shell.css";
import "../shell/styles/macos.css";
import "../shell/styles/overControl.css";
import "../shell/sidebar/sidebarPage.css";
import "../shell/agents/agentsPage.css";
import "../shell/picker/picker.css";
import "./web.css";
import { settingsPath } from "../model/menuPath";

const container = pageRoot();
const root: Root = createRoot(container);
// A drag of files is the page's to say, as the window's document's is
// (`docs/page-drops.md`), never the browser's own navigation to the file. A
// browser's `File` carries no path, so a drop is said to have none.
listenPageDrops({ pathForFile: () => "" });
// A browser's find key searches the conversation, all of it: the browser's
// own finds only what is laid out.
installFindKeys(document);
installRoleKeys(document);

/**
 * Signed out, the page has nothing that tells it DevHub's theme, only the one
 * it was served in: it is served again when light or dark changes, which in
 * DevHub's own browser is DevHub changing it.
 */
const appearance = window.matchMedia(DARK);

function showSignIn(message: string): void {
  appearance.addEventListener("change", reloadPage);
  root.render(
    <StrictMode>
      <SignIn message={message} />
    </StrictMode>,
  );
}

function showCannotStart(message: string): void {
  root.render(
    <StrictMode>
      <CannotStart message={message} retry={reloadPage} />
    </StrictMode>,
  );
}

/**
 * What nothing caught is the page's to show. Until DevHub is drawn, that is
 * the whole page (`CannotStart`), never an empty one; once it is drawn, the
 * failure area's — with what was raised before it, which a page that went on
 * to start would otherwise drop.
 */
const early: AppError[] = [];
let raise = (failure: AppError): void => {
  early.push(failure);
  showCannotStart(failureWords(failure));
};
subscribeToUnhandled((failure) => {
  raise(failure);
});
installRootFailureHandler();

/**
 * A page the browser kept whole while it was elsewhere, and shows again (its
 * back/forward cache), may be of a sign-in that has ended since: it begins
 * again, by asking.
 */
window.addEventListener("pageshow", (event) => {
  if (event.persisted) reloadPage();
});

/** Where the page stands, drawn: true when it may go on to draw DevHub. */
function standing(answer: StartStanding): boolean {
  if (answer.kind === "signed-in") return true;
  if (answer.kind === "signed-out") showSignIn(answer.message);
  else if (answer.kind === "unreachable") showCannotStart(answer.message);
  // A page the browser kept from before may be another build's than DevHub's:
  // loaded again, once, it is not. One that still is stays so for as long as
  // this DevHub runs, whose page on disk is another than it started with.
  else if (!loadedAgain()) reloadPage();
  else
    showCannotStart(
      `${PAGE_OF_ANOTHER_BUILD}「${RETRY_LABEL}」で読み込み直しても変わらないときは、DevHub の新しい版が置かれたあと、まだ再起動していません。デスクトップで DevHub を終了して開き直してから、もう一度「${RETRY_LABEL}」を押してください。`,
    );
  return false;
}

async function start(): Promise<void> {
  root.render(
    <StrictMode>
      <Connecting />
    </StrictMode>,
  );
  const code = takeSignInCode(window);
  const router = createRouter(window);
  if (!standing(await beginSignedIn(code))) return;
  const failures = new FailureStore();
  const phoneUi = new PhoneUiStore();
  const modals = new PhoneModals();
  let ended = false;
  const signedOut = (message: string) => {
    if (ended) return;
    ended = true;
    link.end();
    showSignIn(message);
  };
  const link = new Link({
    open: (has) => openEventStream(has),
    check: async (signal) => (await reach(checkSession, signal)).answer,
    // Not one of the page's calls: they wait for the link, which this asks.
    ask: (id, question, signal) =>
      reach((options) => askStream(id, question, options), signal),
    onSignedOut: signedOut,
    visible: () => document.visibilityState === "visible",
  });
  link.on(STREAM_SIGNED_OUT, () =>
    signedOut(
      `このスマートフォンはサインアウトされました。${SCAN_ANOTHER_CODE}`,
    ),
  );
  link.on(STREAM_FAILED, (said) =>
    failures.raise((said as { readonly error: AppError }).error),
  );
  const calls = new Calls({
    link,
    onSignedOut: signedOut,
    onAsked: modals.open,
  });
  window.devhub = createWebBridge({
    transport: calls,
    stream: link,
    router,
    raiseFailure: failures.raise,
    ui: phoneUi,
    modals,
  });
  followAddress(router, documentModel());
  // A phone unlocked or back on a network finds out at once whether what it
  // shows still stands, not when a silence has lasted long enough.
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    link.shown();
    renew();
  });
  window.addEventListener("online", link.shown);
  window.addEventListener("offline", link.doubt);
  // DevHub was started again, of the same build or another: the page is begun
  // again with it, unless that would lose something of the person's; then a
  // notice asks (`OutOfTouch`).
  const renew = () => {
    if (
      link.state().kind === "replaced" &&
      !calls.pending &&
      failures.current().length === 0 &&
      !holdsUnsentWords(document)
    )
      reloadPage();
  };
  link.subscribe(renew);
  // Once whoever asked has the answer: a draft DevHub took is held up no more.
  calls.subscribe(() => setTimeout(renew));
  link.begin();
  // The marks of the notices. The page has most to say when it cannot reach
  // DevHub, and then the font could not be fetched any more.
  void document.fonts.load("1em codicon");
  // A long press is a right click: every row's menu, as on the desktop.
  installLongPress(document);
  installPalette(document);
  installMonoFont(document);
  const leave = () => {
    void signOut().then((answer) => {
      if (answer.kind === "signed-out") signedOut(answer.message);
      else if (answer.kind === "unreachable") {
        link.doubt();
        failures.raise(
          operationFailed(
            "サインアウトできたかどうかを確認できませんでした。",
            `${answer.message}接続が戻ってからもう一度サインアウトするか、デスクトップの DevHub の ${settingsPath("General", SETTINGS_HEADINGS.phone)} で、このスマートフォンをサインアウトさせてください。`,
          ),
        );
      } else if (answer.kind === "another-build") {
        failures.raise(
          operationFailed("サインアウトできませんでした。", answer.message),
        );
        link.anotherBuild();
      }
    });
  };
  root.render(
    <StrictMode>
      <PageBoundary>
        <WebApp
          router={router}
          failures={failures}
          phoneUi={phoneUi}
          touch={{ link, calls, reload: reloadPage }}
          signOut={leave}
        />
      </PageBoundary>
    </StrictMode>,
  );
  raise = failures.raise;
  for (const failure of early.splice(0)) failures.raise(failure);
}

start().catch(reportUnhandled);
