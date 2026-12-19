/**
 * The phone's page (`web.html`, `docs/web-ui.md`): signs in with the code a
 * QR code carried, puts the bridge where the window's components read it
 * (`window.devhub`), and draws `WebApp`.
 */

import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { installMonoFont, installPalette } from "../shell/appearance";
import { PageBoundary } from "../shell/PageBoundary";
import { reloadPage } from "../shell/pageReload";
import { createWebBridge, eventStream, httpTransport } from "./bridge";
import { installLongPress } from "./longPress";
import { PhoneUiStore } from "./phoneUi";
import { createRouter } from "./router";
import { checkSession, redeemSignInCode, type Standing } from "./pageStart";
import { FailureStore, WebApp } from "./WebApp";
import { CannotStart, Connecting, SignIn } from "./SignIn";
import { takeSignInCode } from "./signInCode";
import { listenPageDrops } from "../shell/pageDrops/router";
import "../shell/styles/tokens.css";
import "../shell/styles/shell.css";
import "../shell/styles/macos.css";
import "../shell/sidebar/sidebarPage.css";
import "../shell/agents/agentsPage.css";
import "./web.css";

const container = document.getElementById("root");
if (!container) throw new Error("the phone's page has no #root element");
const root: Root = createRoot(container);
// A drag of files is the page's to say, as the window's document's is
// (`docs/page-drops.md`), never the browser's own navigation to the file. A
// browser's `File` carries no path, so a drop is said to have none.
listenPageDrops({ pathForFile: () => "" });

function showSignIn(message: string): void {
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
const early: string[] = [];
let raise = (message: string): void => {
  early.push(message);
  showCannotStart(message);
};
window.addEventListener("error", (event) => raise(event.message));
window.addEventListener("unhandledrejection", (event) =>
  raise(
    event.reason instanceof Error ? event.reason.message : String(event.reason),
  ),
);

/** Where the page stands, drawn: true when it may go on to draw DevHub. */
function standing(answer: Standing): boolean {
  if (answer.kind === "signed-in") return true;
  if (answer.kind === "signed-out") showSignIn(answer.message);
  else showCannotStart(answer.message);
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
  if (code !== undefined && !standing(await redeemSignInCode(code))) return;
  if (!standing(await checkSession())) return;
  const failures = new FailureStore();
  const phoneUi = new PhoneUiStore();
  const source = new EventSource("/api/events");
  let ended = false;
  const signedOut = (message: string) => {
    if (ended) return;
    ended = true;
    source.close();
    showSignIn(message);
  };
  // The browser opens a dropped stream again by itself, unless the server
  // refused it (a sign-in ended while the phone slept): then the page says
  // why, rather than going on showing what it last had.
  source.addEventListener("error", () => {
    if (source.readyState !== EventSource.CLOSED || ended) return;
    void checkSession().then((answer) => {
      if (answer.kind === "signed-out") signedOut(answer.message);
      else
        failures.raise(
          answer.kind === "unreachable"
            ? `${answer.message} 接続できるようになったらページを再読み込みしてください。`
            : "ページが DevHub から更新を受け取らなくなりました。最新の状態を見るには再読み込みしてください。",
        );
    });
  });
  const stream = eventStream(source);
  stream.on("signed-out", () =>
    signedOut(
      "このスマートフォンはサインアウトされました。DevHub で新しい QR コードを読み取ってください。",
    ),
  );
  window.devhub = createWebBridge({
    transport: httpTransport(signedOut),
    stream,
    router,
    raiseFailure: (error) => failures.raise(error.summary),
    ui: phoneUi,
  });
  // A long press is a right click: every row's menu, as on the desktop.
  installLongPress(document);
  installPalette(document);
  installMonoFont(document);
  const signOut = () => {
    void fetch("/api/signout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then(() => signedOut("サインアウトしました。"));
  };
  root.render(
    <StrictMode>
      <PageBoundary>
        <WebApp
          router={router}
          failures={failures}
          phoneUi={phoneUi}
          signOut={signOut}
        />
      </PageBoundary>
    </StrictMode>,
  );
  raise = failures.raise;
  for (const message of early.splice(0)) failures.raise(message);
}

start().catch((error: unknown) =>
  raise(error instanceof Error ? error.message : String(error)),
);
