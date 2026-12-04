/**
 * The phone's page (`web.html`, `docs/web-ui.md`): signs in with the code a
 * QR code carried, puts the bridge where the window's components read it
 * (`window.devhub`), and draws `WebApp`.
 */

import { StrictMode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { installMonoFont, installPalette } from "../shell/appearance";
import { PageBoundary } from "../shell/PageBoundary";
import { createWebBridge, eventStream, httpTransport } from "./bridge";
import { installLongPress } from "./longPress";
import { PhoneUiStore } from "./phoneUi";
import { createRouter } from "./router";
import { FailureStore, WebApp } from "./WebApp";
import { SignIn } from "./SignIn";
import { takeSignInCode } from "./signInCode";
import "../shell/styles/tokens.css";
import "../shell/styles/shell.css";
import "../shell/sidebar/sidebarPage.css";
import "../shell/agents/agentsPage.css";
import "./web.css";

const container = document.getElementById("root");
if (!container) throw new Error("the phone's page has no #root element");
const root: Root = createRoot(container);

function showSignIn(message: string): void {
  root.render(
    <StrictMode>
      <SignIn message={message} />
    </StrictMode>,
  );
}

async function signIn(code: string): Promise<string | undefined> {
  const response = await fetch("/api/signin", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  if (response.ok) return undefined;
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  return body.error ?? "This QR code did not sign in.";
}

async function signedIn(): Promise<string | undefined> {
  const response = await fetch("/api/session");
  if (response.ok) return undefined;
  const body = (await response.json().catch(() => ({}))) as { error?: string };
  return body.error ?? "Sign in by scanning the QR code in DevHub.";
}

async function start(): Promise<void> {
  const code = takeSignInCode(window);
  const router = createRouter(window);
  if (code !== undefined) {
    const refused = await signIn(code);
    if (refused !== undefined) {
      showSignIn(refused);
      return;
    }
  }
  const notSignedIn = await signedIn();
  if (notSignedIn !== undefined) {
    showSignIn(notSignedIn);
    return;
  }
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
    void signedIn().then(
      (refused) => {
        if (refused !== undefined) signedOut(refused);
        else
          failures.raise(
            "The page stopped receiving updates from DevHub. Reload it to see the latest.",
          );
      },
      () =>
        failures.raise(
          "DevHub cannot be reached. Reload the page once it can.",
        ),
    );
  });
  const stream = eventStream(source);
  stream.on("signed-out", () =>
    signedOut("This phone was signed out. Scan a new QR code in DevHub."),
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
  // What nothing caught is the page's to show.
  window.addEventListener("error", (event) => failures.raise(event.message));
  window.addEventListener("unhandledrejection", (event) =>
    failures.raise(
      event.reason instanceof Error
        ? event.reason.message
        : String(event.reason),
    ),
  );
  installPalette(document);
  installMonoFont(document);
  const signOut = () => {
    void fetch("/api/signout", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).then(() => signedOut("Signed out."));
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
}

void start();
