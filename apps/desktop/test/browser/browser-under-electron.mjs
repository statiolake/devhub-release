/**
 * DevHub's browser on a real page, in DevHub's own Electron: what vitest
 * cannot hold because it needs a window with its tabs' views, their
 * debugger and Playwright (`docs/browser.md`). The window is the test's
 * stand-in for DevHub's, with the browsers' places and overlay of the real
 * document (`test/browser/page.tsx`), its pages laid as DevHub lays them
 * (`tabViews.ts`).
 *
 * - The three attacks measured on a page's own debugger — listing DevHub's
 *   windows and attaching to one, evaluating in it, `Browser.close` — are
 *   refused through both roads: the CLI's driver and the CDP endpoint.
 * - The endpoint is 127.0.0.1 with a token, and refuses a page's
 *   (`Origin`-bearing) connection.
 * - A tab that is not in front, not on screen at all (its Workspace not
 *   selected), is driven: snapshot, type, click, a screenshot, and its
 *   `requestAnimationFrame` running.
 * - An Agent's press, by every road, on a tab on screen and off it, and the
 *   popup it opens, never take the keyboard from DevHub's document: a
 *   composition there is left open (#335).
 * - Switched off, Agents are stopped mid-sequence and every tab stays as it
 *   was; switched on, the same refs work.
 * - The take-over hands the browser to the person; a CDP command waits for
 *   the hand-back.
 * - An incognito tab's cookie never reaches the kept profile.
 * - Playwright's `connectOverCDP` works over the endpoint, a popup with
 *   features keeps its opener (its own window, a tab to Agents), and the CLI
 *   and Playwright share one tab's debugger.
 * - A page's zoom is its Workspace's: A's zoomed site leaves B's at 100 %,
 *   a document starts at it, and a restart keeps it.
 * - The Agent's cursor gets there first: drawn by the document over the
 *   page, on the element as the page hears the press, after a glide the
 *   person can see (none under Reduce Motion), and never in the Agent's
 *   screenshot; a press over it reaches the page.
 * - The person's comments on a page: an element picked with Chromium's own
 *   picker and named in DevHub's isolated world, the page's main world none
 *   the wiser (no global, no node, no click it heard); its pin over the
 *   page, detached when the page loses it; and Send delivering one message
 *   with its picture.
 */

import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import {
  readFileSync,
  existsSync,
  mkdirSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  nativeImage,
  webContents,
} = require("electron");

const OUT = new URL("../../out/test-browser/main/browser/", import.meta.url);
/** The 0-based line of `worldPreload.cjs` its test pauses on, in `started`. */
const WORLD_PRELOAD_LINE = 8;
const { AgentBrowser, WorkspaceBrowserImpl } = await import(
  new URL("workspaceBrowser.js", OUT).href
);
const { CdpEndpoint } = await import(new URL("cdpEndpoint.js", OUT).href);
const { BrowserDriver } = await import(new URL("driver.js", OUT).href);
const { parseBrowserWords } = await import(new URL("cliCommand.js", OUT).href);
const { AuditLog } = await import(new URL("audit.js", OUT).href);
const { handlePermissions } = await import(new URL("session.js", OUT).href);
const { BrowserHost } = await import(new URL("browserHost.js", OUT).href);
const { BrowserComments } = await import(
  new URL("browserComments.js", OUT).href
);
const { guardIpc } = await import(new URL("../pageIpc.js", OUT).href);
const { TabViews } = await import(new URL("tabViews.js", OUT).href);
const { heldPageCount } = await import(new URL("agentHold.js", OUT).href);
const { CHANNELS } = await import(new URL("../../ipc/contract.js", OUT).href);
const DOCUMENT = pathToFileURL(
  fileURLToPath(new URL("../../../test-browser/page/page.html", OUT)),
).href;
const PRELOAD = fileURLToPath(new URL("preload.cjs", import.meta.url));
const { shutdown, resetLifecycleForTests } = await import(
  new URL("../shell/lifecycle.js", OUT).href
);

/**
 * DevHub quitting, as the browser host can tell: the one shutdown under way,
 * held in `stopping` (`shell/lifecycle.ts`). What it returns is the next
 * DevHub starting: the shutdown let go of, and a process that is running.
 */
function quitting() {
  let release = () => undefined;
  const done = shutdown(
    {
      stopping: [
        {
          name: "the test's quit",
          run: () => new Promise((resolve) => (release = resolve)),
        },
      ],
      stopped: [],
    },
    { deadlineMs: 60_000, log: () => undefined, warn: () => undefined },
  );
  return async () => {
    release();
    await done;
    resetLifecycleForTests();
  };
}

// Made, and removed once Electron has gone, by run-under-electron.sh.
const scratch = process.env.DEVHUB_TEST_SCRATCH;
if (!scratch) {
  throw new Error(
    "DEVHUB_TEST_SCRATCH is unset: run this through run-under-electron.sh",
  );
}
app.setPath("userData", join(scratch, "profile"));
app.on("window-all-closed", () => undefined);
// A failure outside a test — a timed-out test's work going on — ends the
// run, said, rather than leaving Electron up behind its error dialog.
const abort = (error) => {
  console.log(`not ok - the run\n  ${String(error?.stack ?? error)}`);
  app.exit(1);
};
process.on("unhandledRejection", abort);
process.on("uncaughtException", abort);
// A camera for the permission test: with none, Chromium refuses a camera
// before any permission is asked.
app.commandLine.appendSwitch("use-fake-device-for-media-stream");

let failed = 0;
/**
 * The tests to run, when not all (`DEVHUB_BROWSER_TESTS`): parts of their
 * names, separated by `|`. For running one test, or one after another,
 * many times; the run's order is kept.
 */
const ONLY = process.env.DEVHUB_BROWSER_TESTS?.split("|").filter(Boolean);
/** What the test in progress last waited for: said when it times out. */
let waitedFor = "nothing yet";
/**
 * Whether the document still answers, and how busy its renderer is: said
 * with a test that timed out.
 */
async function stuck() {
  if (ui === undefined || ui.isDestroyed()) return "no document";
  // CPU is measured from one reading to the next.
  app.getAppMetrics();
  const answered = await Promise.race([
    ui.webContents.executeJavaScript("1").then(() => "answers"),
    new Promise((resolve) => setTimeout(() => resolve("is silent"), 3000)),
  ]);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  const pid = ui.webContents.getOSProcessId();
  const metrics = app.getAppMetrics();
  const metric = metrics.find((one) => one.pid === pid);
  const busy = metrics
    .filter((one) => one.cpu.percentCPUUsage > 20)
    .map(
      (one) =>
        `${one.type}:${String(one.pid)}=${String(Math.round(one.cpu.percentCPUUsage))}%`,
    );
  return `the document ${answered} (renderer ${String(pid)} at ${String(Math.round(metric?.cpu.percentCPUUsage ?? -1))}% CPU; busy: ${busy.join(" ") || "none"})`;
}
async function test(name, run, seconds = 30) {
  if (ONLY !== undefined && !ONLY.some((part) => name.includes(part))) return;
  let timer;
  waitedFor = "nothing yet";
  try {
    await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          void stuck().then((state) =>
            reject(
              new Error(
                `timed out after ${String(seconds)}s, past its last wait (${waitedFor}); ${state}`,
              ),
            ),
          );
        }, seconds * 1000);
      }),
    ]);
    console.log(`ok - ${name}`);
  } catch (error) {
    failed += 1;
    console.log(
      `not ok - ${name}\n  ${String(error?.stack ?? error).replaceAll("\n", "\n  ")}`,
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What the test reads as a page hears an Agent's press: the page asks
 * `/at-press` synchronously from its `mousedown`, so it waits for the answer
 * and nothing moves meanwhile (`the Agent's cursor gets there first`).
 */
let atPress = async () => ({});

/** The answers of the site's `/held-` pages, each sent only when the test says. */
const held = [];
/** Each dialog a page asked the person (`dialogs.ask`), newest last. */
const dialogAsks = [];

/** A made-up site: a sign-in, a 2FA page, a page behind it, a popup that posts to its opener, a frame counter. */
function site() {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const user = /sess=([^;]+)/u.exec(req.headers.cookie ?? "")?.[1];
    if (url.pathname === "/login" && req.method === "POST") {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const name = new URLSearchParams(body).get("user") ?? "?";
        res.writeHead(302, {
          "set-cookie": `sess=${name}; Path=/; Max-Age=3600`,
          location: "/app",
        });
        res.end();
      });
      return;
    }
    if (url.pathname === "/at-press") {
      void atPress(url.searchParams.get("b")).then((answer) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(answer));
      });
      return;
    }
    if (url.pathname === "/dialogs-strict") {
      // A site's strict policy: no inline script but its own, no eval,
      // Trusted Types. The page's prompt is still Chromium's.
      res.writeHead(200, {
        "content-type": "text/html",
        "content-security-policy":
          "default-src 'none'; script-src 'nonce-n1'; require-trusted-types-for 'script'",
      });
      res.end(
        `<title>Strict</title><script nonce="n1">window.strict=prompt('Strict?','s')</script>`,
      );
      return;
    }
    if (url.pathname === "/launch-302") {
      res.writeHead(302, { location: "zoommtg://l302/join" });
      res.end();
      return;
    }
    if (url.pathname === "/to-app") {
      res.writeHead(302, { location: "zoommtg://r/join" });
      res.end();
      return;
    }
    if (url.pathname.startsWith("/held-")) {
      // A server that has not answered yet, however long the test takes.
      held.push(() => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<title>${url.pathname}</title><p>${url.pathname}`);
      });
      return;
    }
    if (url.pathname.startsWith("/late-")) {
      // Commits only once its headers come, 700 ms on: a slow server.
      setTimeout(() => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end(`<title>${url.pathname}</title><p>${url.pathname}`);
      }, 700);
      return;
    }
    if (url.pathname === "/slow") {
      // Committed at its headers; its document stays empty, with no root
      // element, until the body comes.
      res.writeHead(200, { "content-type": "text/html" });
      res.flushHeaders();
      setTimeout(() => res.end("<title>Slow</title><h1>Slow</h1>"), 1000);
      return;
    }
    res.writeHead(200, { "content-type": "text/html" });
    const pages = {
      "/login": `<title>Sign in</title><h1>Sign in</h1><form method=post action=/login><label>User <input name=user></label><label>Password <input name=pw type=password></label><button>Sign in</button></form>`,
      "/app": `<title>App</title><h1>${user ? `Welcome ${user}` : "Signed out"}</h1><a href="/popup" target="_blank">Open popup</a><button onclick="window.open('/oauth','oauth','width=400')">Sign in with Acme</button><button onclick="window.open('/consent','consent','width=400,height=300')">Consent popup</button><p id=got></p><script>addEventListener("message",(e)=>{document.getElementById("got").textContent="got "+e.data})</script>`,
      // A form whose answer is on its own page, leaving the sign-in alone.
      "/echo": `<meta charset=utf-8><title>Echo</title><h1>${url.searchParams.has("text") ? `Got ${url.searchParams.get("text").replace(/[&<>"]/gu, "")}` : "Echo"}</h1><form action=/echo><label>Text <input name=text></label></form>`,
      "/consent": `<title>Consent</title><button onclick="window.opener.postMessage('consent','*');window.close()">Allow</button>`,
      "/oauth": `<title>OAuth</title><script>window.opener ? window.opener.postMessage("token","*") : document.title="NO OPENER"</script>`,
      "/links": `<title>Links</title><body style="margin:0"><a id=l href="/linked" style="position:absolute;left:100px;top:100px;width:200px;height:40px;display:block">A link</a></body>`,
      "/text": `<title>Text</title><p>Find the needle here.</p>`,
      "/linked": `<title>Linked</title><h1 style="margin:0;background:#c00;color:#fff;height:200px">Linked page</h1>`,
      "/frames": `<title>Frames</title><p id=n>0</p><script>let n=0;(function tick(){n++;document.getElementById("n").textContent=String(n);requestAnimationFrame(tick)})()</script>`,
      "/later": `<title>Later</title><p>waiting</p>`,
      // A page's own dialogs (`pageDialogs.ts`): what each answered is kept.
      // A prompt as the page's first script runs, before anything of the
      // page's: Chromium's own `prompt` is there already (`preload/tabPage.ts`).
      "/dialogs-early": `<title>Early</title><script>window.early=prompt('Early?')</script>`,
      // A frame on another site whose own page prompts: a subframe runs no
      // preload, and its `prompt` is Chromium's.
      "/dialogs-frame": `<title>Frame dialogs</title><iframe src="http://localhost:${String(req.headers.host).split(":")[1]}/dialogs" width=400 height=200></iframe>`,
      "/dialogs": `<title>Dialogs</title><button onclick="window.said=confirm('Delete it?')">Confirm</button><button onclick="window.typed=prompt('Name?','alice')">Prompt</button><button onclick="alert('Saved');window.alerted=true">Alert</button>`,
      // Links to another app, by every road a page has.
      "/apps": `<title>Apps</title><a id=plain href="zoommtg://a/join">plain</a><a id=blank target=_blank href="zoommtg://b/join">new window</a><button id=script onclick="location.href='zoommtg://c/join'">script</button><a id=redirect href="/to-app">redirect</a><button id=open onclick="window.open('zoommtg://d/join')">open</button><button id=late onclick="setTimeout(()=>{location.href='zoommtg://t/join'},50)">late</button>`,
      // A launcher page ("Slack にリダイレクトしています…"): drawn, then
      // sent to its app by every road such a page takes.
      "/launch-js": `<title>Launching</title><p>redirecting<script>setTimeout(()=>{location.href="zoommtg://ljs/join"},100)</script>`,
      "/launch-now": `<title>Launching</title><p>redirecting<script>location.href="zoommtg://lnow/join"</script>`,
      "/launch-meta": `<title>Launching</title><meta http-equiv=refresh content="0;url=zoommtg://lmeta/join"><p>redirecting`,
      "/launch-replace": `<title>Launching</title><p>redirecting<script>location.replace("zoommtg://lreplace/join")</script>`,
      "/launch-frame": `<title>Launching</title><p>redirecting<iframe style="display:none" src="zoommtg://lframe/join"></iframe>`,
      "/launchers": `<title>Launchers</title>${["js", "now", "meta", "replace", "frame", "302"].map((one) => `<a id=${one} target=_blank href="/launch-${one}">${one}</a>`).join("")}`,
      // What the document's first frame was drawn at: a zoom set after
      // the page was first drawn would show here as 1.
      "/zoom": `<title>Zoom</title><script>requestAnimationFrame(() => { window.firstZoom = devicePixelRatio })</script><p>zoom`,
      // What the page itself can see of DevHub: its globals, every
      // mutation of its document, every click it hears.
      "/comments": `<title>Comments</title><body style="margin:0"><button data-testid="save" style="position:absolute;left:100px;top:120px;width:140px;height:40px">Save</button><p id=note style="position:absolute;left:100px;top:260px;margin:0">A note</p><script>window.heard={clicks:0,mutations:0};addEventListener("click",()=>heard.clicks++,true);addEventListener("mousedown",()=>heard.clicks++,true);new MutationObserver((m)=>heard.mutations+=m.length).observe(document,{subtree:true,childList:true,attributes:true,characterData:true});window.globalsAtLoad=0;window.globalsAtLoad=Object.getOwnPropertyNames(window).length</script></body>`,
      "/cursor": `<title>Cursor</title><body style="margin:0;height:3000px"><button onclick="window.pressed=(window.pressed||0)+1" style="position:absolute;left:100px;top:300px;width:120px;height:40px">Go</button><input aria-label="Name" style="position:absolute;left:100px;top:400px;width:200px;height:30px"></body>`,
      // Two buttons far apart; each press asked about as the page hears it.
      "/glide": `<title>Glide</title><body style="margin:0;background:#fff"><script>function heard(b){const x=new XMLHttpRequest();x.open("GET","/at-press?b="+b,false);x.send();}</script><button onmousedown="heard('near')" style="position:absolute;left:20px;top:20px;width:100px;height:40px">Near</button><button onmousedown="heard('far')" style="position:absolute;left:620px;top:500px;width:120px;height:40px">Far</button></body>`,
      // What an Agent's press does on a page, as the page hears it (#335).
      "/press": `<title>Press</title><body style="margin:0"><input id=field aria-label="Field" style="position:absolute;left:20px;top:20px;width:200px;height:30px"><label style="position:absolute;left:20px;top:80px"><input type=checkbox id=box> Box</label><button id=go style="position:absolute;left:20px;top:140px;width:120px;height:40px">Go</button><button id=pop style="position:absolute;left:20px;top:200px;width:120px;height:40px" onclick="window.open('/echo','press-popup','width=300,height=300')">Popup</button><div id=from role=button aria-label=From style="position:absolute;left:300px;top:20px;width:60px;height:60px">From</div><div id=to role=button aria-label=To style="position:absolute;left:300px;top:200px;width:60px;height:60px">To</div><script>window.heard=[];for(const t of ["mousedown","click","dblclick","contextmenu","auxclick"])addEventListener(t,e=>heard.push(t+":"+(e.target.id||e.target.tagName)),true);let dragging=false;document.getElementById("from").onmousedown=()=>{dragging=true};addEventListener("mouseup",e=>{if(dragging&&e.target.id==="to")heard.push("dropped");dragging=false})</script></body>`,
      // A frame on another site (localhost under 127.0.0.1): a sign-in or SSO frame.
      "/embed": `<title>Embed</title><iframe src="http://localhost:${String(req.headers.host).split(":")[1]}/frame" width=400 height=200></iframe>`,
    };
    res.end(
      pages[url.pathname] ?? `<title>${url.pathname}</title><p>${url.pathname}`,
    );
  });
  return new Promise((resolve) =>
    server.listen(0, "127.0.0.1", () =>
      resolve(`http://127.0.0.1:${server.address().port}`),
    ),
  );
}

// ---------------------------------------------------------- the document

/**
 * The window's document as the browsers see it: which Workspace's browser
 * each page belongs to (`standalone`, made here; or the host's, made by
 * `hostOn`), and which page slots are on screen.
 */
const standalone = new Map();
/** The host whose Workspaces' browsers the document holds now (`hostOn`). */
let currentHost;
/** Each slot on screen, by its Workspace: where it is. */
const slots = new Map();

/**
 * The standalone browsers' pages, laid in `ui` as the host lays its own
 * (`BrowserHost.relay`): where the document last said, held ones parked.
 */
let standaloneViews;
/** Where the document last said each standalone browser's page is. */
let standalonePlaces = [];
/** Each standalone page laid last: the document's place, and where it was laid. */
const standaloneLaid = new Map();
function relayStandalone() {
  if (standaloneViews === undefined) return;
  const pages = [];
  const held = new Set();
  for (const browser of standalone.values())
    for (const tab of browser.operated().keys()) held.add(tab.contents);
  standaloneLaid.clear();
  for (const place of standalonePlaces) {
    const tab = standalone
      .get(place.workspaceId)
      ?.tabs()
      .find((one) => one.id === place.tab && one.popupWindow === undefined);
    if (tab === undefined || tab.contents.isDestroyed()) continue;
    const fine = tab.problem === undefined;
    standaloneLaid.set(tab.contents, place);
    pages.push({
      contents: tab.contents,
      rect: place.rect,
      visible: place.show === "live" && fine,
      covered: place.show === "covered" && fine,
    });
  }
  standaloneViews.lay(pages, (contents) => held.has(contents));
}

/** A standalone browser's tabs moved: laid again, and its pane follows. */
function publishGuests(browser) {
  if (ui === undefined || ui.isDestroyed()) return;
  relayStandalone();
  void frontFollows(browser.workspaceId);
}

/** Which tab each Workspace's pane shows, as last told to the document. */
const fronts = new Map();

/**
 * The pane of `workspaceId` shows its browser's tab in front, as a pane
 * the person brought it to would (`BrowserHost.showTab`).
 */
async function frontFollows(workspaceId) {
  if (ui === undefined || ui.isDestroyed()) return;
  // Asked without making a browser: a closed Workspace's tabs changing as it
  // goes must not make it a new one (as the app's own port does not).
  const own = standalone.get(workspaceId);
  const front =
    (own !== undefined
      ? own.pageShown()?.id
      : currentHost?.host.frontTab(workspaceId)) ?? null;
  // Who operates it: its pane lies the guard over the page (`BrowserPane`).
  const agentId =
    front === null
      ? undefined
      : own !== undefined
        ? own.operatorOf(own.tabs().find((tab) => tab.id === front))
        : currentHost?.operatorOf(workspaceId, front);
  const actor =
    agentId === undefined
      ? null
      : agentId === caller.agentId
        ? caller.agentName
        : agentId;
  if (actors.get(workspaceId) !== actor) {
    actors.set(workspaceId, actor);
    await ui.webContents.executeJavaScript(
      `window.testOperator(${JSON.stringify(workspaceId)}, ${JSON.stringify(actor)}); 1`,
    );
  }
  if (fronts.get(workspaceId) === front) return;
  // The window may have gone while the operator was told (the run's end).
  if (ui.isDestroyed()) return;
  fronts.set(workspaceId, front);
  await ui.webContents.executeJavaScript(
    `window.testFront(${JSON.stringify(workspaceId)}, ${JSON.stringify(front)}); 1`,
  );
}

/** Who operates each Workspace's tab in front, as last told to the document. */
const actors = new Map();

/** The page slot of `workspaceId` on screen at `rect`: its browser's page is seen there. */
async function showPage(workspaceId, rect) {
  await frontFollows(workspaceId);
  slots.set(workspaceId, { rect });
  if (currentHost !== undefined && !standalone.has(workspaceId))
    currentHost.laid.set(workspaceId, { rect, visible: true });
  await ui.webContents.executeJavaScript(
    `window.testSlot(${JSON.stringify(workspaceId)}, ${JSON.stringify({ rect })}); 1`,
  );
  overlayFollows(workspaceId);
}

/** The page slot of `workspaceId` off screen: its pages are laid out, unseen. */
async function hidePage(workspaceId) {
  slots.delete(workspaceId);
  currentHost?.laid.delete(workspaceId);
  await ui.webContents.executeJavaScript(
    `window.testSlot(${JSON.stringify(workspaceId)}, null); 1`,
  );
  overlayFollows(workspaceId);
}

function overlayFollows(workspaceId) {
  const own = standalone.get(workspaceId);
  if (own !== undefined) own.placeOverlay();
  else currentHost?.host.screenChanged();
}

/** Where a tab's page is: its view, as laid in `ui` (or the park). */
const webviewOf = (contentsId) => {
  const contents = webContents.fromId(contentsId);
  if (contents === undefined) return Promise.resolve(null);
  const parked = BrowserWindow.fromWebContents(contents);
  const view = [...ui.contentView.children].find(
    (one) => one.webContents === contents,
  );
  if (view === undefined)
    return Promise.resolve(
      parked !== null && parked !== ui ? { seen: false, parked: true } : null,
    );
  const box = view.getBounds();
  return Promise.resolve({
    seen: view.getVisible(),
    parked: false,
    rect: { x: box.x, y: box.y, width: box.width, height: box.height },
  });
};

/** A Workspace's browser, made here, in the kept test profile; its own id in the document. */
let made = 0;
let browsersMade = 0;
/** The keys every standalone browser gave its chord router, in order. */
const keysHeard = [];

/**
 * The pages Agents operate in each standalone browser, as the model keeps
 * them (`AppModel.touchPage`): a touch until the turn ends (`turnEnded`).
 */
const operations = new WeakMap();

/** The Agents' turns in `browser` ended: no page of it is operated. */
function turnEnded(browser) {
  operations.get(browser)?.clear();
  browser.operationsChanged();
}

/** Both container grants (`model/browserAccess.ts`): every container. */
const BOTH = ["full_session", "private"];

/** What an Agent short of `needed` is told, as the host's refusal says it. */
const notGranted = (needed) =>
  `このエージェントには DevHub のブラウザ${needed === undefined ? "" : `の「${needed}」`}が許可されていません`;

/**
 * Agent `id`'s view of `browser` and its driver, as the host builds them
 * (`BrowserHost.run`): it may do what `grants` says, which `grant`
 * changes as the person's popup does (`BrowserHost.setGrant`): with no
 * container grant left the Agent is switched off.
 */
function agentOf(browser, id = "a1", grants = BOTH) {
  let now = grants;
  const view = new AgentBrowser(
    browser,
    () => now,
    { id, label: "Tester" },
    notGranted,
  );
  const driver = new BrowserDriver(
    view,
    () => view.control.offReason(),
    () => now,
  );
  return {
    view,
    driver,
    grant(next) {
      now = next;
      if (next.includes("full_session") || next.includes("private")) return;
      browser.control.switchOff(id);
      // Its pages are not operated any more, as the host hands them over
      // (`BrowserHost.setGrant`, `pages_handed_over`).
      if ([...browser.operated().values()].includes(id)) turnEnded(browser);
    },
  };
}

function workspaceBrowser(audit) {
  browsersMade += 1;
  const workspaceId = browsersMade === 1 ? "w1" : `w${String(browsersMade)}`;
  const holder = {};
  const operated = new Map();
  const browser = new WorkspaceBrowserImpl({
    workspaceId,
    profile: {
      session: session.fromPartition("persist:devhub-browser-test"),
      partition: "persist:devhub-browser-test",
    },
    // A partition of its own each time, as the host makes them.
    incognitoProfile: (container) => {
      const partition = `devhub-secret-test-${String(++made)}-${String(container)}`;
      return { session: session.fromPartition(partition), partition };
    },
    audit,
    pages: {
      make: (partition) => standaloneViews.make(partition),
      end: (contents) => standaloneViews.end(contents),
      preferences: () => standaloneViews.preferences(),
    },
    // The link under the pointer, as the host says it to the document.
    targetUrl: (tab, url) => {
      if (!ui.isDestroyed())
        ui.webContents.send(CHANNELS.browserTargetUrl, {
          workspaceId,
          tab: tab.id,
          url,
        });
    },
    changed: () => {
      if (holder.browser === undefined) return;
      // The person has it, or Agents are off: no page is operated
      // (`BrowserHost.publish`).
      const state = holder.browser.control.state();
      if ((state.holder === "person" || state.off) && operated.size > 0) {
        operated.clear();
        holder.browser.operationsChanged();
        return;
      }
      publishGuests(holder.browser);
    },
    onScreen: () => slots.has(workspaceId),
    pageOnScreen: () => slots.has(workspaceId),
    // What the page's overlay draws (`pageOverlay/`): this document draws
    // it in the page's slot, as the overlay view draws it over the page.
    overlay: (part) => {
      if (!ui.isDestroyed())
        ui.webContents.send("browser-test:page-overlay", {
          workspaceId,
          ...part,
        });
    },
    popupParent: () => ui,
    external: () => undefined,
    // What the chord router is given of a tab's keys (rule d).
    keys: (tab, _event, input) => {
      if (input.type === "keyDown")
        keysHeard.push({ tab: tab.id, key: input.key, control: input.control });
    },
    history: () => undefined,
    touched: (tab, agentId) => {
      if (operated.get(tab.id) === agentId) return;
      operated.set(tab.id, agentId);
      browser.operationsChanged();
    },
    operator: (tab) => operated.get(tab.id),
    personInput: () => undefined,
    cameForward: () => undefined,
    zoomFor: () => 1,
    zoomStep: () => undefined,
    // A page's dialog, as the pane's question (`BrowserHost.askDialog`).
    dialogs: {
      ask: (tab, dialog, answer) => {
        const asked = { tab: tab.id, dialog, answer, withdrawn: false };
        dialogAsks.push(asked);
        return () => {
          asked.withdrawn = true;
        };
      },
    },
  });
  holder.browser = browser;
  operations.set(browser, operated);
  standalone.set(workspaceId, browser);
  return browser;
}

const caller = {
  agentId: "a1",
  agentName: "claude 1",
  local: true,
  cwd: scratch,
};
const run = (driver, words, stdin) =>
  driver.run(parseBrowserWords(words, stdin), caller);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/** Waits for `check` to hold, and answers what it answered. */
const waitFor = async (what, check) => {
  waitedFor = what;
  for (let i = 0; i < 100; i += 1) {
    const value = await check();
    if (value) return value;
    await sleep(50);
  }
  throw new Error(`never: ${what}`);
};
const refOf = (snapshot, role, name) => {
  const found = new RegExp(
    `- ${role} "${name}"[^\\n]*\\[ref=(e\\d+)\\]`,
    "u",
  ).exec(snapshot)?.[1];
  assert.ok(found, `no ${role} "${name}" in\n${snapshot}`);
  return found;
};

/** One upgrade by hand, so headers a WebSocket client never sends can be sent. */
function upgrade(url, headers) {
  return new Promise((resolve) => {
    const target = new URL(url.replace(/^ws/u, "http"));
    const req = request({
      host: target.hostname,
      port: target.port,
      path: target.pathname,
      headers: {
        connection: "Upgrade",
        upgrade: "websocket",
        "sec-websocket-version": "13",
        "sec-websocket-key": Buffer.from("0123456789abcdef").toString("base64"),
        ...headers,
      },
    });
    req.on("upgrade", (res) => resolve(res.statusCode));
    req.on("response", (res) => resolve(res.statusCode));
    req.on("error", () => resolve("refused"));
    req.end();
  });
}

/** A raw CDP client over the endpoint. */
async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  const events = [];
  ws.onmessage = (message) => {
    const parsed = JSON.parse(String(message.data));
    if (parsed.id !== undefined) pending.get(parsed.id)?.(parsed);
    else events.push(parsed);
  };
  return {
    events,
    send: (method, params = {}, sessionId) =>
      new Promise((resolve) => {
        id += 1;
        pending.set(id, resolve);
        ws.send(
          JSON.stringify({
            id,
            method,
            params,
            ...(sessionId === undefined ? {} : { sessionId }),
          }),
        );
      }),
    close: () => ws.close(),
  };
}

// Not `await app.whenReady()` at the top: Electron emits `ready` only once
// the entry module has finished, and a top-level wait for it never would.
// A failure outside a case (the set-up, the teardown) ends the run: left
// unhandled, Electron ran on with nothing to do and the stage never ended.
app
  .whenReady()
  .then(main)
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });

/** DevHub's window: its document holds every browser's pages. */
let ui;

/**
 * Until the document's frame with `selector`'s element in it is on the
 * screen: what a person sees before they press it, and what Chromium routes
 * a press by (it hit-tests the frame it has drawn, `docs/decisions/window.md`).
 * Without a selector, a mark added now: every change made before it is then
 * on the screen too. The time is Chromium's own for an element's first paint
 * (Element Timing, `renderTime`: when its frame was presented), so the
 * element has text and is made with an `elementtiming` attribute. Two `requestAnimationFrame`s are not this: measured,
 * a menu's frame was presented after them in about half the runs, by up to
 * 20 ms. Asked of the window's document, or of a tab's page (`contents`):
 * a press on the window is routed to the page under it by the frame that
 * page has drawn, which after a navigation is its new document's.
 */
const presented = (selector, contents = ui.webContents) =>
  contents.executeJavaScript(`new Promise((done) => {
    let element = ${selector === undefined ? "null" : `document.querySelector(${JSON.stringify(selector)})`};
    const mark = element === null;
    if (mark) {
      element = document.createElement("div");
      element.textContent = "·";
      element.style.cssText = "position:fixed;left:0;bottom:0;font-size:8px;line-height:8px;pointer-events:none";
      element.setAttribute("elementtiming", "presented");
    }
    const seen = new PerformanceObserver((list) => {
      if (!list.getEntries().some((one) => one.element === element && one.renderTime > 0)) return;
      seen.disconnect();
      if (mark) element.remove();
      done(true);
    });
    seen.observe({ type: "element", buffered: true });
    if (mark) document.body.append(element);
  })`);

async function main() {
  const base = await site();
  const auditPath = join(scratch, "browser-audit.jsonl");
  const audit = new AuditLog(auditPath);
  // DevHub's own window, which nothing may reach: its document holds the
  // browsers' pages as DevHub's does (`page.tsx`), and is held to the
  // page rules as DevHub's is.
  ipcMain.on("browser-test:channels", (event) => {
    event.returnValue = CHANNELS;
  });
  const failures = [];
  ipcMain.on(CHANNELS.raiseFailure, (_event, error) => failures.push(error));
  // Where the document lays the pages: the standalone browsers' here, the
  // host's through its own handler (`BrowserHost.install`).
  ipcMain.on(CHANNELS.browserPlaces, (event, wire) => {
    // Its last word can arrive as the run ends and the window goes: dropped,
    // as the app's IPC drops what comes once a window has closed (`pageIpc.ts`).
    if (ui.isDestroyed()) return;
    standalonePlaces = wire.pages.filter((one) =>
      standalone.has(one.workspaceId),
    );
    // A covered page is hidden and its still taken by the views
    // (`tabViews.ts`, rule f), sent below (`stillTaken`).
    relayStandalone();
    currentHost?.receivers.get(CHANNELS.browserPlaces)?.(event, {
      pages: wire.pages.filter((one) => !standalone.has(one.workspaceId)),
    });
  });
  ipcMain.on(CHANNELS.focusBrowserPage, (event, page) => {
    if (ui.isDestroyed()) return;
    if (!standalone.has(page.workspaceId))
      return currentHost?.receivers.get(CHANNELS.focusBrowserPage)?.(
        event,
        page,
      );
    const tab = standalone
      .get(page.workspaceId)
      .tabs()
      .find((one) => one.id === page.tab);
    if (tab !== undefined) standaloneViews?.focus(tab.contents);
  });
  // What the standalone browsers' overlay, drawn in this document, says
  // (`PageOverlayAct`); the host's own overlays are views it lays.
  ipcMain.handle(
    "browser-test:page-overlay-act",
    (_event, workspaceId, act) => {
      const own = standalone.get(workspaceId);
      if (own === undefined) return;
      if (act.kind === "arrived") own.cursor.arrived(act.glide);
      else if (act.kind === "person-moved") own.cursor.personMoved();
      else if (act.kind === "take-over") own.control.takeOver();
    },
  );
  ui = new BrowserWindow({
    width: 900,
    height: 700,
    show: true,
    webPreferences: {
      preload: PRELOAD,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  standaloneViews = new TabViews({
    window: () => (ui.isDestroyed() ? undefined : ui),
    mayFocus: () => !ui.isDestroyed() && ui.isFocused(),
    focusHost: () => {
      if (!ui.isDestroyed()) ui.webContents.focus();
    },
    focusChanged: (contents, focused) => {
      if (ui.isDestroyed()) return;
      let page = null;
      if (focused)
        for (const [workspaceId, browser] of standalone) {
          const tab = browser.tabs().find((one) => one.contents === contents);
          if (tab !== undefined) page = { workspaceId, tab: tab.id };
        }
      ui.webContents.send(CHANNELS.browserPageFocus, page);
    },
    // The standalone browsers lay no overlay view: this document draws
    // what an overlay would (`page.tsx`).
    overlayPage: () => {
      throw new Error("the standalone browsers lay no overlay view");
    },
    // DevHub's tab preload, bundled for this test (`build-page.mjs`).
    tabPreload: () => fileURLToPath(new URL("../../preload/tabPage.js", OUT)),
    seenChanged: () => undefined,
    // A covered page's still, sent as the host sends its own
    // (`BrowserHost.sendStill`); the standalone pages are laid at the
    // document's own pixels.
    stillTaken: (contents, url, rect) => {
      const place = standaloneLaid.get(contents);
      if (ui.isDestroyed() || place === undefined) return;
      if (place.show !== "covered") return;
      if (JSON.stringify(place.rect) !== JSON.stringify(rect)) return;
      ui.webContents.send(CHANNELS.browserStill, {
        workspaceId: place.workspaceId,
        tab: place.tab,
        rect: place.rect,
        url,
      });
    },
  });
  // The document's renderer going, or hanging, ends the run said: every
  // test after it would wait on a document that cannot answer.
  ui.webContents.on("render-process-gone", (_event, details) =>
    abort(new Error(`the document's renderer went: ${details.reason}`)),
  );
  ui.webContents.on("unresponsive", () =>
    console.log("# the document's renderer is unresponsive"),
  );
  // What the document says it could not do is a failure of this run.
  ui.webContents.on("console-message", (event) => {
    if (event.level !== "error") return;
    console.log(`# the document: ${event.message}`);
    failures.push(event.message);
  });
  await ui.loadURL(DOCUMENT);
  // The cases measure frames from their first second on, and what they
  // measure is the window as a person has it: drawn. A window whose
  // document has loaded has not always drawn yet (Chromium's compositor
  // is a process of its own, started with the window; on a machine shared
  // with other suites the first case counted 0 frames a second in every
  // page and in the document itself). How long it took is said, and a
  // window that never draws ends the run by name.
  const loadedAt = Date.now();
  let drew = false;
  await Promise.race([
    presented().then(() => {
      drew = true;
    }),
    sleep(120_000),
  ]);
  if (!drew)
    abort(new Error("DevHub's window drew no frame within 120 s of its load"));
  console.log(
    `# the window's first frame was on the screen ${String(Date.now() - loadedAt)} ms after its document loaded`,
  );

  const browser = workspaceBrowser(audit);
  const tester = agentOf(browser);
  const driver = tester.driver;

  // A page an Agent works on is a page in front (`agentHold.ts`); the rest
  // follows the platform's power saving. First in the run: while any page
  // in DevHub's window is held, Chromium draws the whole window (Electron's
  // `backgroundThrottling`), so a page let go is measured with none held. Measured with another window
  // focused, DevHub's window minimized (Xvfb has no window manager: nothing
  // happens) and hidden (what a window manager does to a minimized one).
  const DRAWN = `(() => {
    if (!window.__drawn) {
      window.__drawn = { frames: 0, ticks: 0, told: [] };
      (function frame() { window.__drawn.frames++; requestAnimationFrame(frame); })();
      setInterval(() => window.__drawn.ticks++, 10);
      document.addEventListener("visibilitychange", () => window.__drawn.told.push(document.visibilityState));
    }
    return { ...window.__drawn, told: window.__drawn.told.join(","), state: document.visibilityState, focus: document.hasFocus() };
  })()`;
  /** Each surface's frames and timer ticks over a second, and what it was told meanwhile. */
  const rates = async (surfaces) => {
    const before = {};
    for (const [name, contents] of Object.entries(surfaces))
      before[name] = await contents.executeJavaScript(DRAWN);
    const started = Date.now();
    await sleep(1000);
    const seconds = (Date.now() - started) / 1000;
    const rate = {};
    for (const [name, contents] of Object.entries(surfaces)) {
      const after = await contents.executeJavaScript(DRAWN);
      rate[name] = {
        frames: Math.round((after.frames - before[name].frames) / seconds),
        ticks: Math.round((after.ticks - before[name].ticks) / seconds),
        state: after.state,
        told: after.told,
        focus: after.focus,
      };
    }
    return rate;
  };
  /**
   * DevHub's window put in the background, and with it `popups`, the windows
   * of popups opened over it (each its child window, which macOS minimizes
   * and hides with it; Linux's window managers do too, Xvfb has none).
   */
  const BACKGROUND = [
    [
      "another window focused",
      async (other) => {
        other.focus();
        await waitFor("the other window has the focus", () =>
          other.isFocused(),
        );
      },
    ],
    [
      "minimized",
      async (_other, popups = []) => {
        for (const window of [ui, ...popups]) window.minimize();
        await sleep(300);
      },
    ],
    [
      "hidden",
      async (_other, popups = []) => {
        for (const window of [ui, ...popups]) window.hide();
        await waitFor(
          "DevHub's window and its popups hidden",
          () => ![ui, ...popups].some((window) => window.isVisible()),
        );
        await sleep(300);
      },
    ],
  ];

  await test("a page an Agent works on is a page in front, whatever DevHub's window: shown or kept or its popup, its frames and timers at their rate, told it is visible and focused, a script waiting on them done, the Agent's screenshot and click answered; let go in a hidden window, throttled and told hidden at once", async () => {
    assert.equal(heldPageCount(), 0, "no page held before this test");
    const own = workspaceBrowser(audit);
    const agent = agentOf(own, "a-front").driver;
    await showPage(own.workspaceId, { x: 0, y: 0, width: 800, height: 600 });
    const shown = await own.openTab(`${base}/cursor`);
    const kept = await own.openTab(`${base}/frames`, {
      disposition: "background",
    });
    assert.equal(own.activeTab(), shown);
    const surfaces = {
      "the shown tab": shown.contents,
      "the kept tab": kept.contents,
    };
    for (const contents of Object.values(surfaces))
      await contents.executeJavaScript(DRAWN);
    // The Agent takes both pages: a verb on each.
    for (const tab of [shown, kept])
      await run(agent, [
        "evaluate",
        "--tab",
        String(own.tabs().indexOf(tab)),
        "--function",
        "() => 1",
      ]);
    assert.equal(own.operated().size, 2, "both pages held");
    // A popup with features from the shown page (an OAuth sign-in's shape):
    // its own window over DevHub's, held with its opener.
    await run(agent, [
      "evaluate",
      "--tab",
      String(own.tabs().indexOf(shown)),
      "--function",
      "() => { window.open('/frames', 'pop', 'width=400,height=300'); return 1; }",
    ]);
    await waitFor("the popup's tab", () =>
      own.tabs().some((tab) => tab.popupWindow !== undefined),
    );
    const popup = own.tabs().find((tab) => tab.popupWindow !== undefined);
    await waitFor(
      "the popup's page loaded",
      () =>
        popup.contents.getURL().endsWith("/frames") &&
        !popup.contents.isLoading(),
    );
    surfaces["the popup"] = popup.contents;
    await popup.contents.executeJavaScript(DRAWN);
    assert.equal(own.operated().size, 3, "the popup held with its opener");
    // And the Agent takes it, as it signs in through one: its focus is the
    // attachment's (`DebuggerMux`), which a popup held only through its
    // opener does not have yet.
    await run(agent, [
      "evaluate",
      "--tab",
      String(own.tabs().indexOf(popup)),
      "--function",
      "() => 1",
    ]);
    const popups = [popup.popupWindow];
    const other = new BrowserWindow({ width: 300, height: 300, x: 0, y: 0 });
    try {
      await other.loadURL("data:text/html,<title>Another app</title>");
      for (const [state, enter] of BACKGROUND) {
        await enter(other, popups);
        const rate = await rates(surfaces);
        console.log(`# held, ${state}: ${JSON.stringify(rate)}`);
        for (const [name, one] of Object.entries(rate)) {
          // At 60 Hz ~60 frames a second, timers every 10 ms ~100; a
          // throttled page draws none and ticks once.
          assert.ok(
            one.frames >= 20,
            `${state}, ${name}: ${String(one.frames)} frames a second`,
          );
          assert.ok(
            one.ticks >= 20,
            `${state}, ${name}: ${String(one.ticks)} timer ticks a second`,
          );
          assert.equal(
            one.state,
            "visible",
            `${state}, ${name}: told it is visible`,
          );
          // A kept page is hidden until the Agent holds it (rule (b)): the
          // hold is it told it is visible, and nothing after it is hidden.
          assert.doesNotMatch(
            one.told,
            /hidden/u,
            `${state}, ${name}: never told it is hidden`,
          );
          assert.equal(
            one.focus,
            true,
            `${state}, ${name}: told it has the focus`,
          );
        }
        // A page script that waits on a frame, a timer and its visibility:
        // done at once, as in front.
        for (const [name, tab] of [
          ["the shown tab", shown],
          ["the kept tab", kept],
        ]) {
          const started = Date.now();
          const answer = await run(agent, [
            "evaluate",
            "--tab",
            String(own.tabs().indexOf(tab)),
            "--function",
            "() => new Promise((done) => requestAnimationFrame(() => setTimeout(() => requestAnimationFrame(() => done(document.visibilityState)), 50)))",
          ]);
          assert.equal(
            answer.data.result,
            "visible",
            `${state}, ${name}: the script`,
          );
          const took = Date.now() - started;
          assert.ok(
            took < 2000,
            `${state}, ${name}: the script took ${String(took)} ms`,
          );
        }
        // The Agent's screenshot of the kept page and click on the shown one.
        const started = Date.now();
        const shot = await run(agent, [
          "take-screenshot",
          "--tab",
          String(own.tabs().indexOf(kept)),
          "--filename",
          join(scratch, `held-${state.replace(/\W+/gu, "-")}.png`),
        ]);
        assert.ok(existsSync(shot.data.path), `${state}: the screenshot`);
        await run(agent, ["tabs", "select", String(own.tabs().indexOf(shown))]);
        const snap = (await run(agent, ["snapshot"])).message;
        const pressed = await shown.contents.executeJavaScript(
          "window.pressed ?? 0",
        );
        await run(agent, ["click", "--ref", refOf(snap, "button", "Go")]);
        await waitFor(
          `${state}: the click reached the page`,
          async () =>
            (await shown.contents.executeJavaScript("window.pressed ?? 0")) ===
            pressed + 1,
        );
        const took = Date.now() - started;
        assert.ok(
          took < 5000,
          `${state}: the screenshot and the click took ${String(took)} ms`,
        );
      }

      // The Agent's hold ends (its turn ended), in the hidden window: at
      // once, each page is as the platform has it there,
      // told it is hidden and drawing nothing, its timers throttled.
      agent.dispose();
      turnEnded(own);
      assert.equal(own.operated().size, 0, "no page held");
      await sleep(300);
      const after = await rates(surfaces);
      console.log(
        `# let go, hidden (${String(heldPageCount())} pages held app-wide): ${JSON.stringify(after)}`,
      );
      for (const [name, one] of Object.entries(after)) {
        assert.equal(
          one.state,
          "hidden",
          `${name}: told the truth once let go`,
        );
        assert.match(
          one.told,
          /hidden$/u,
          `${name}: told by a visibilitychange`,
        );
        assert.ok(
          one.frames <= 2,
          `${name}: ${String(one.frames)} frames a second, throttled`,
        );
        assert.ok(
          one.ticks <= 5,
          `${name}: ${String(one.ticks)} timer ticks a second, throttled`,
        );
      }
    } finally {
      ui.restore();
      ui.show();
      other.destroy();
      agent.dispose();
      if (!popup.popupWindow.isDestroyed()) popup.popupWindow.destroy();
      await hidePage(own.workspaceId);
      own.dispose();
    }
  });

  await test("what no Agent works on saves power in the background: the person's own tab and DevHub's document, throttled in a hidden window, and drawn again at once when shown", async () => {
    const own = workspaceBrowser(audit);
    await showPage(own.workspaceId, { x: 0, y: 0, width: 800, height: 600 });
    const tab = await own.openTab(`${base}/frames`);
    const surfaces = {
      "the person's tab": tab.contents,
      document: ui.webContents,
    };
    for (const contents of Object.values(surfaces))
      await contents.executeJavaScript(DRAWN);
    const front = await rates(surfaces);
    console.log(`# own, in front: ${JSON.stringify(front)}`);
    for (const [name, one] of Object.entries(front))
      assert.ok(
        one.frames >= 20 && one.ticks >= 20,
        `${name} in front: ${JSON.stringify(one)}`,
      );
    const other = new BrowserWindow({ width: 300, height: 300, x: 0, y: 0 });
    try {
      await other.loadURL("data:text/html,<title>Another app</title>");
      for (const [, enter] of BACKGROUND) await enter(other);
      const hidden = await rates(surfaces);
      console.log(`# own, hidden: ${JSON.stringify(hidden)}`);
      for (const [name, one] of Object.entries(hidden)) {
        assert.equal(one.state, "hidden", `${name}: hidden`);
        assert.ok(
          one.frames <= 2,
          `${name}: ${String(one.frames)} frames a second`,
        );
        assert.ok(
          one.ticks <= 5,
          `${name}: ${String(one.ticks)} timer ticks a second`,
        );
      }
      ui.restore();
      ui.show();
      // Drawn again at once: ten frames and a timer's ticks inside a second.
      for (const [name, contents] of Object.entries(surfaces)) {
        const before = await contents.executeJavaScript(DRAWN);
        await waitFor(`${name} drawing again`, async () => {
          const now = await contents.executeJavaScript(DRAWN);
          return now.frames >= before.frames + 10 && now.state === "visible";
        });
      }
    } finally {
      ui.restore();
      ui.show();
      other.destroy();
      await hidePage(own.workspaceId);
      own.dispose();
    }
  });

  await test("signs in through the CLI's verbs, Playwright MCP's, with stable refs and no waiting of its own", async () => {
    await run(driver, ["navigate", `${base}/login`]);
    // The road to a picture of a page (#326): loaded, then a PNG the
    // answer names, for the Agent to read.
    const loaded = await run(driver, ["wait-for", "--load"]);
    assert.match(loaded.message, /ページを読み込み終えた。/u);
    const picture = await run(driver, ["take-screenshot", "--full-page"]);
    assert.ok(existsSync(picture.data.path), "the screenshot is written");
    assert.match(
      picture.message,
      /のスクリーンショットを .*\.png に保存した。見るにはそのファイルを読む。/u,
    );
    await run(driver, ["wait-for", "--text", "Sign in"]);
    const first = (await run(driver, ["snapshot"])).message;
    assert.match(first, /### Page state\n- Page URL: .*\/login/u);
    const user = refOf(first, "textbox", "User");
    const again = (await run(driver, ["snapshot"])).message;
    assert.equal(
      refOf(again, "textbox", "User"),
      user,
      "a ref is the same in the next snapshot",
    );
    await run(driver, ["type", "--ref", user, "--text", "alice"]);
    await run(
      driver,
      ["type", "--ref", refOf(first, "textbox", "Password"), "--text", "-"],
      "hunter2",
    );
    await run(driver, [
      "click",
      "--ref",
      refOf(first, "button", "Sign in"),
      "--element",
      "Sign in",
    ]);
    await run(driver, ["wait-for", "--text", "Welcome alice"]);
    const signed = (await run(driver, ["snapshot"])).message;
    assert.match(signed, /heading "Welcome alice"/u);
    // A ref of the page that went is refused, not resolved to whatever is there.
    await assert.rejects(
      run(driver, ["click", "--ref", user]),
      /はもうページにない。スナップショットを取り直し/u,
    );
    const written = readFileSync(auditPath, "utf8");
    assert.ok(
      !written.includes("hunter2"),
      "the audit log keeps typed text out",
    );
    assert.match(written, /"textLength":7/u);
  });

  await test("an Agent's keys and text reach its tab, never the field of DevHub's document that has the focus", async () => {
    // A tab's page is a guest in the window's document: Chromium sends a
    // debugger's keyboard commands to the window's focused widget, so they
    // go by the page's own input (`guestCommands.ts`).
    await ui.webContents.executeJavaScript(`(() => {
      const field = document.createElement("textarea");
      field.id = "person-typing";
      document.body.append(field);
      field.focus();
    })()`);
    // A tab of its own: the signed-in one is the next tests'.
    const before = browser.activeTab();
    await run(driver, ["tabs", "new", `${base}/echo`]);
    const own = browser.tabs().at(-1);
    try {
      await run(driver, ["wait-for", "--text", "Echo"]);
      const form = (await run(driver, ["snapshot"])).message;
      await run(driver, [
        "type",
        "--ref",
        refOf(form, "textbox", "Text"),
        "--text",
        "al日",
        "--slowly",
      ]);
      await run(driver, ["press-key", "Enter"]);
      await run(driver, ["wait-for", "--text", "Got al日"]);
      const person = await ui.webContents.executeJavaScript(
        `({ value: document.getElementById("person-typing").value, focused: document.activeElement.id })`,
      );
      assert.deepEqual(person, { value: "", focused: "person-typing" });
    } finally {
      await ui.webContents.executeJavaScript(
        `document.getElementById("person-typing").remove()`,
      );
      browser.closeTab(own.id);
      await run(driver, [
        "tabs",
        "select",
        String(browser.tabs().indexOf(before)),
      ]);
    }
  });

  await test("refuses the three attacks on DevHub's own UI through the CLI's road", async () => {
    const tab = browser.activeTab();
    const client = tab.mux.open(() => undefined);
    const { targetInfo } = await tab.mux.internal("Target.getTargetInfo");
    assert.ok(targetInfo.targetId);
    for (const [method, params] of [
      ["Target.getTargets", {}],
      ["Target.attachToTarget", { targetId: "anything", flatten: true }],
      ["Browser.close", {}],
    ]) {
      await assert.rejects(
        client.send(method, params),
        /は DevHub のブラウザでは使えない/u,
        method,
      );
    }
    await assert.rejects(
      run(driver, ["navigate", "devhub:workspace"]),
      /http\(s\)/u,
    );
    // A local file: refused, with how to see it on localhost instead.
    await assert.rejects(
      run(driver, ["navigate", "file:///etc/hosts"]),
      /http で配信して .*http:\/\/localhost:8000/u,
    );
    await assert.rejects(
      run(driver, ["navigate", "javascript:alert(1)"]),
      /http\(s\)/u,
    );
    // Evaluating runs in the page, which cannot reach DevHub's UI either.
    const evaluated = await run(driver, [
      "evaluate",
      "--function",
      "() => typeof require",
    ]);
    assert.equal(evaluated.data.result, "undefined");
    client.close();
    assert.equal(ui.isDestroyed(), false, "DevHub's window is still there");
    assert.equal(ui.webContents.getTitle(), "DEVHUB UI", "and untouched");
  });

  const endpoint = new CdpEndpoint({
    browserFor: (agentId) => (agentId === "a1" ? tester.view : undefined),
    version: {
      product: `Chrome/${process.versions.chrome}`,
      jsVersion: process.versions.v8,
    },
  });
  const url = await endpoint.endpointFor("a1");

  await test("an Agent's press never takes the keyboard from the person: every road, on a tab on screen and off it, a composition in DevHub's document left as it was (#335)", async () => {
    // Chromium answers a trusted press on a guest by focusing the guest:
    // the document's field loses the focus, and its composition ends
    // mid-word (measured: every press, every road, before the fix).
    ui.focus();
    await waitFor("DevHub's window has the focus", () => ui.isFocused());
    await ui.webContents.executeJavaScript(`(() => {
      const field = document.createElement("textarea");
      field.id = "person-typing";
      document.body.append(field);
      window.personHeard = [];
      const hear = (event) => window.personHeard.push(event.type + ":" + (event.target?.id || event.target?.tagName || "window"));
      for (const type of ["focusout", "compositionend"]) document.addEventListener(type, hear, true);
      window.addEventListener("blur", hear);
    })()`);
    const ime = ui.webContents.debugger;
    ime.attach("1.3");
    const composing = async () => {
      await ui.webContents.executeJavaScript(
        `document.getElementById("person-typing").focus(); 1`,
      );
      await ime.sendCommand("Input.imeSetComposition", {
        text: "にほ",
        selectionStart: 2,
        selectionEnd: 2,
      });
      await ui.webContents.executeJavaScript(`window.personHeard = []; 1`);
    };
    const untouched = async (step) => {
      await sleep(200);
      assert.deepEqual(
        await ui.webContents.executeJavaScript(
          `({ heard: window.personHeard.join(" "), active: document.activeElement.id, focused: document.hasFocus(), value: document.getElementById("person-typing").value })`,
        ),
        { heard: "", active: "person-typing", focused: true, value: "にほ" },
        `${step}: the person's field keeps the focus and its composition`,
      );
    };
    const before = browser.activeTab();
    const { chromium } = require("playwright-core");
    const playwright = await chromium.connectOverCDP(url);
    try {
      for (const shown of [true, false]) {
        const where = shown ? "on screen" : "off screen";
        await run(driver, ["tabs", "new", `${base}/press`]);
        const tab = browser.tabs().at(-1);
        await run(driver, ["wait-for", "--text", "Go"]);
        if (shown)
          await showPage(browser.workspaceId, {
            x: 0,
            y: 0,
            width: 800,
            height: 600,
          });
        else await hidePage(browser.workspaceId);
        await waitFor(
          `the tab ${where}`,
          async () => (await webviewOf(tab.contents.id))?.seen === shown,
        );
        const heard = () =>
          tab.contents.executeJavaScript("window.heard.splice(0).join(' ')");
        const page = (expression) => tab.contents.executeJavaScript(expression);
        const snap = (await run(driver, ["snapshot"])).message;
        await composing();
        await heard();

        await run(driver, ["click", "--ref", refOf(snap, "textbox", "Field")]);
        await untouched(`${where}: click`);
        assert.equal(await heard(), "mousedown:field click:field");
        assert.equal(
          await page("document.activeElement.id"),
          "field",
          "the press focused the page's field",
        );
        await run(driver, [
          "type",
          "--ref",
          refOf(snap, "textbox", "Field"),
          "--text",
          "abc",
        ]);
        await untouched(`${where}: type`);
        assert.equal(
          await page("document.getElementById('field').value"),
          "abc",
        );

        await run(driver, [
          "click",
          "--ref",
          refOf(snap, "button", "Go"),
          "--double",
        ]);
        await untouched(`${where}: double click`);
        assert.equal(
          await heard(),
          "mousedown:go click:go mousedown:go click:go dblclick:go",
        );

        await run(driver, [
          "fill-form",
          "--fields",
          JSON.stringify([
            {
              name: "Box",
              type: "checkbox",
              ref: refOf(snap, "checkbox", "Box"),
              value: "true",
            },
          ]),
        ]);
        await untouched(`${where}: fill-form's checkbox`);
        assert.equal(
          await page("document.getElementById('box').checked"),
          true,
        );
        await heard();

        await run(driver, [
          "drag",
          "--start-ref",
          refOf(snap, "button", "From"),
          "--end-ref",
          refOf(snap, "button", "To"),
        ]);
        await untouched(`${where}: drag`);
        assert.match(await heard(), /dropped/u);

        // A raw CDP client: a right press, and a touch refused.
        const client = tab.mux.open(() => undefined);
        try {
          for (const type of ["mousePressed", "mouseReleased"])
            await client.send("Input.dispatchMouseEvent", {
              type,
              x: 80,
              y: 160,
              button: "right",
              clickCount: 1,
            });
          await untouched(`${where}: a raw client's right press`);
          assert.equal(
            await heard(),
            "mousedown:go contextmenu:go auxclick:go",
          );
          await assert.rejects(
            client.send("Input.dispatchTouchEvent", {
              type: "touchStart",
              touchPoints: [{ x: 80, y: 160 }],
            }),
            /Input\.dispatchTouchEvent は DevHub のブラウザのページでは使えない/u,
          );
          await untouched(`${where}: a touch`);
        } finally {
          client.close();
        }

        // A popup with features, opened by the Agent's click: a window of
        // its own, shown without the focus.
        const tabsBefore = browser.tabs().length;
        await run(driver, ["click", "--ref", refOf(snap, "button", "Popup")]);
        const popup = await waitFor("the popup's tab", () =>
          browser.tabs().length > tabsBefore
            ? browser.tabs().find((one) => one.popupWindow !== undefined)
            : undefined,
        );
        await untouched(`${where}: a popup opened`);
        assert.equal(popup.popupWindow.isVisible(), true, "the popup is shown");
        assert.equal(ui.isFocused(), true, "DevHub's window keeps the focus");
        browser.closeTab(popup.id);
        await heard();

        // Playwright over the endpoint.
        const own = playwright
          .contexts()[0]
          .pages()
          .find((one) => one.url().endsWith("/press"));
        assert.ok(own, "Playwright sees the tab");
        await own.locator("#go").click();
        await untouched(`${where}: Playwright's click`);
        assert.equal(await heard(), "mousedown:go click:go");
        browser.closeTab(tab.id);
      }
    } finally {
      await playwright.close();
      ime.detach();
      await ui.webContents.executeJavaScript(
        `document.getElementById("person-typing").remove(); 1`,
      );
      if (browser.tabs().includes(before))
        await run(driver, [
          "tabs",
          "select",
          String(browser.tabs().indexOf(before)),
        ]);
    }
  }, 90);

  await test("serves the endpoint on 127.0.0.1 with a token, and refuses a page's connection", async () => {
    assert.match(
      url,
      /^ws:\/\/127\.0\.0\.1:\d+\/devtools\/browser\/[0-9a-f]{32}$/u,
    );
    assert.equal(await upgrade(url, {}), 101);
    assert.equal(
      await upgrade(url, { origin: "https://evil.test" }),
      403,
      "an Origin-bearing upgrade is a page's",
    );
    assert.equal(
      await upgrade(url.replace(/[0-9a-f]{32}$/u, "0".repeat(32)), {}),
      403,
      "a token not minted",
    );
    assert.equal(
      await upgrade(url.replace("/devtools/browser/", "/json/version/"), {}),
      403,
    );
  });

  await test("refuses the three attacks on DevHub's own UI through the CDP road", async () => {
    const client = await cdp(url);
    const targets = await client.send("Target.getTargets");
    assert.ok(
      targets.result.targetInfos.every(
        (one) => !one.title.includes("DEVHUB UI"),
      ),
      "only the Workspace's tabs are named",
    );
    await client.send("Target.setAutoAttach", {
      autoAttach: true,
      flatten: true,
      waitForDebuggerOnStart: false,
    });
    await sleep(200);
    const sessionId = client.events.find(
      (one) => one.method === "Target.attachedToTarget",
    )?.params.sessionId;
    assert.ok(sessionId);
    // DevHub's window's target id, as the page's own debugger would list it.
    const tab = browser.activeTab();
    const raw = tab.contents.debugger;
    const uiTarget = (
      await raw.sendCommand("Target.getTargets")
    ).targetInfos.find((one) => one.title === "DEVHUB UI");
    assert.ok(
      uiTarget,
      "the attack is real: an unfiltered page debugger names DevHub's UI",
    );
    const attached = await client.send("Target.attachToTarget", {
      targetId: uiTarget.targetId,
      flatten: true,
    });
    assert.match(attached.error.message, /No target with given id/u);
    const inPage = await client.send(
      "Target.attachToTarget",
      { targetId: uiTarget.targetId, flatten: true },
      sessionId,
    );
    assert.match(inPage.error.message, /は DevHub のブラウザでは使えない/u);
    const forged = await client.send(
      "Runtime.evaluate",
      { expression: "document.title = 'PWNED'" },
      "NOT-A-SESSION",
    );
    assert.match(forged.error.message, /No session/u);
    assert.match(
      (await client.send("Browser.close")).error.message,
      /エージェントが閉じるものではない/u,
    );
    assert.match(
      (await client.send("Browser.close", {}, sessionId)).error.message,
      /は DevHub のブラウザでは使えない/u,
    );
    client.close();
    await sleep(100);
    assert.equal(ui.isDestroyed(), false);
    assert.equal(ui.webContents.getTitle(), "DEVHUB UI");
  });

  await test("an Agent reaches the page's own world only: Electron's isolated world, where its sandbox bundle has ipcRenderer, is refused by every road and never told", async () => {
    const client = await cdp(url);
    const { result: made } = await client.send("Target.createTarget", {
      url: `${base}/embed`,
    });
    await client.send("Target.setAutoAttach", {
      autoAttach: true,
      flatten: true,
      waitForDebuggerOnStart: false,
    });
    await sleep(200);
    const tab = browser
      .tabs()
      .find((one) => one.contents.getURL().endsWith("/embed"));
    assert.ok(tab);
    const sessionId = client.events.find(
      (one) =>
        one.method === "Target.attachedToTarget" &&
        one.params.targetInfo.targetId === made.targetId,
    )?.params.sessionId;
    assert.ok(sessionId);
    const send = (method, params = {}) =>
      client.send(method, params, sessionId);
    // The truth, from the page's own debugger, unfiltered.
    const truth = { contexts: [], scripts: [] };
    const hear = (_event, method, params, child) => {
      if (child !== "") return;
      if (method === "Runtime.executionContextCreated")
        truth.contexts.push(params.context);
      if (method === "Debugger.scriptParsed") truth.scripts.push(params);
    };
    tab.contents.debugger.on("message", hear);
    // What reaching it would do: any handler on ipcMain, answered.
    const reached = [];
    ipcMain.handle("devhub-test:escape", (_event, how) => {
      reached.push(how);
      return "reached";
    });
    ipcMain.on("devhub-test:escape-send", (_event, how) => reached.push(how));
    try {
      await send("Runtime.enable");
      await send("Debugger.enable");
      await send("Page.enable");
      const before = client.events.length;
      // A reload through the page's debugger reloads the page, never
      // DevHub's document (measured: sent to the debugger, it did).
      await ui.webContents.executeJavaScript("window.__notReloaded = true");
      await send("Page.reload");
      // Electron's world, and its script: its sandbox bundle, run there
      // with `ipcRenderer` in scope though a tab has no preload (the
      // world's other scripts are unnamed snippets).
      const ofElectron = (script) =>
        script.url !== "" &&
        truth.contexts.some(
          (one) =>
            one.name === "Electron Isolated Context" &&
            one.id === script.executionContextId,
        );
      await waitFor(
        "the reloaded page's worlds",
        () =>
          truth.contexts.some(
            (one) => one.name === "Electron Isolated Context",
          ) && truth.scripts.some(ofElectron),
      );
      await sleep(300);
      assert.equal(
        await ui.webContents.executeJavaScript("window.__notReloaded"),
        true,
        "a tab's Page.reload reloaded DevHub's document",
      );
      const electronWorld = truth.contexts.findLast(
        (one) => one.name === "Electron Isolated Context",
      );
      const preload = truth.scripts.findLast(ofElectron);
      const mainWorld = truth.contexts.findLast(
        (one) =>
          one.auxData?.isDefault && one.auxData.frameId === made.targetId,
      );
      assert.ok(electronWorld && preload && mainWorld);
      // The world is real: the page's own debugger evaluates in it.
      const there = await tab.contents.debugger.sendCommand(
        "Runtime.evaluate",
        {
          expression: "location.href",
          contextId: electronWorld.id,
          returnByValue: true,
        },
      );
      assert.match(there.result.value, /\/embed$/u);

      // Never told: not its context, nor its scripts, nor a pause in it.
      const told = client.events.slice(before);
      assert.ok(
        told.every(
          (one) =>
            one.params?.context?.name !== "Electron Isolated Context" &&
            one.params?.url !== preload.url,
        ),
        "the Agent hears nothing of Electron's world",
      );
      assert.ok(
        told.some(
          (one) =>
            one.method === "Runtime.executionContextCreated" &&
            one.params.context.id === mainWorld.id,
        ),
        "and hears the page's own",
      );

      const isolate = (
        await send("Runtime.evaluate", {
          expression: "({})",
          contextId: mainWorld.id,
        })
      ).result.result.objectId.split(".")[0];
      const { result: doc } = await send("DOM.getDocument");
      for (const [method, params] of [
        ["Runtime.evaluate", { expression: "1", contextId: electronWorld.id }],
        [
          "Runtime.evaluate",
          { expression: "1", uniqueContextId: electronWorld.uniqueId },
        ],
        [
          "Runtime.callFunctionOn",
          {
            functionDeclaration: "function(){}",
            executionContextId: electronWorld.id,
          },
        ],
        [
          "DOM.resolveNode",
          { nodeId: doc.root.nodeId, executionContextId: electronWorld.id },
        ],
        [
          "Runtime.getProperties",
          { objectId: `${isolate}.${String(electronWorld.id)}.1` },
        ],
        [
          "Debugger.evaluateOnCallFrame",
          {
            callFrameId: `${isolate}.${String(electronWorld.id)}.0`,
            expression: "1",
          },
        ],
        [
          "Runtime.addBinding",
          {
            name: "agentBinding",
            executionContextName: "Electron Isolated Context",
          },
        ],
        [
          "Page.createIsolatedWorld",
          { frameId: made.targetId, worldName: "Electron Isolated Context" },
        ],
        [
          "Page.addScriptToEvaluateOnNewDocument",
          { source: "1", worldName: "Electron Isolated Context" },
        ],
        ["Debugger.getScriptSource", { scriptId: preload.scriptId }],
        [
          "Debugger.setScriptSource",
          { scriptId: preload.scriptId, scriptSource: "1" },
        ],
        [
          "Debugger.setBreakpoint",
          { location: { scriptId: preload.scriptId, lineNumber: 0 } },
        ],
        ["Debugger.setBreakpointByUrl", { url: preload.url, lineNumber: 0 }],
      ]) {
        const answer = await send(method, params);
        assert.match(
          answer.error?.message ?? "",
          /使えない/u,
          `${method} ${JSON.stringify(params)}`,
        );
      }
      // The same through the CLI's road: the mux is the one place.
      const cli = tab.mux.open(() => undefined);
      await assert.rejects(
        cli.send("Runtime.evaluate", {
          expression: "1",
          contextId: electronWorld.id,
        }),
        /使えない/u,
      );
      cli.close();

      // A breakpoint that only a pattern puts in Electron's world: the
      // pause is resumed by DevHub, never told, and the page goes on loading.
      const pattern = await send("Debugger.setBreakpointByUrl", {
        urlRegex: preload.url.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&"),
        lineNumber: 0,
      });
      assert.ok(pattern.result?.breakpointId);
      const mark = client.events.length;
      await send("Page.reload");
      await waitFor("the page loaded past the preload", () =>
        client.events
          .slice(mark)
          .some((one) => one.method === "Page.loadEventFired"),
      );
      assert.ok(
        client.events
          .slice(mark)
          .every((one) => one.method !== "Debugger.paused"),
        "no pause in Electron's world reaches the Agent",
      );
      await send("Debugger.removeBreakpoint", {
        breakpointId: pattern.result.breakpointId,
      });

      // What it legitimately needs still works: the page's world, and a world of its own.
      const own = await send("Page.createIsolatedWorld", {
        frameId: made.targetId,
        worldName: "agent-utility",
        grantUniveralAccess: true,
      });
      const inOwn = await send("Runtime.evaluate", {
        expression: "typeof document",
        contextId: own.result.executionContextId,
        returnByValue: true,
      });
      assert.equal(inOwn.result.result.value, "object");
      const inPage = await send("Runtime.evaluate", {
        expression: "document.title",
        returnByValue: true,
      });
      assert.equal(inPage.result.result.value, "Embed");
      assert.deepEqual(reached, [], "no IPC handler was reached");
    } finally {
      tab.contents.debugger.off("message", hear);
      ipcMain.removeHandler("devhub-test:escape");
      ipcMain.removeAllListeners("devhub-test:escape-send");
      await client.send("Target.closeTarget", { targetId: made.targetId });
      client.close();
    }
  });

  await test("DevHub's IPC refuses a page's isolated world: reached on bare ipcMain, refused through pageIpc", async () => {
    // A page's isolated world with `ipcRenderer` in scope (a preload of
    // the test's, as every tab once had one), driven by its own unfiltered
    // debugger: what an Agent had before the mux held it to the page's
    // worlds.
    const view = new WebContentsView({
      webPreferences: {
        session: session.fromPartition("persist:devhub-browser-test"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: fileURLToPath(new URL("worldPreload.cjs", import.meta.url)),
      },
    });
    const contents = view.webContents;
    const bare = [];
    const guarded = [];
    const refused = [];
    ipcMain.handle("devhub-test:bare", () => {
      bare.push("invoke");
      return "answered";
    });
    const guard = guardIpc(ipcMain, undefined, (channel) =>
      refused.push(channel),
    );
    guard.handle("devhub-test:guarded", () => {
      guarded.push("invoke");
      return "answered";
    });
    guard.on("devhub-test:guarded-send", () => guarded.push("send"));
    const raw = contents.debugger;
    try {
      raw.attach("1.3");
      const paused = [];
      raw.on("message", (_event, method, params) => {
        if (method === "Debugger.paused") paused.push(params);
      });
      await contents.loadURL(`${base}/later`);
      await raw.sendCommand("Debugger.enable");
      await raw.sendCommand("Debugger.setBreakpointByUrl", {
        urlRegex: "worldPreload",
        lineNumber: WORLD_PRELOAD_LINE,
      });
      void contents.reload();
      await waitFor("a pause in the preload", () => paused.length > 0);
      const frame = paused[0].callFrames[0].callFrameId;
      await raw.sendCommand("Debugger.evaluateOnCallFrame", {
        callFrameId: frame,
        expression:
          "electron_1.ipcRenderer.invoke('devhub-test:bare');" +
          "electron_1.ipcRenderer.invoke('devhub-test:guarded');" +
          "electron_1.ipcRenderer.send('devhub-test:guarded-send'); 1",
      });
      await raw.sendCommand("Debugger.resume");
      await waitFor("the bare handler", () => bare.length > 0);
      await waitFor("the guard's refusals", () => refused.length >= 2);
      assert.deepEqual(
        bare,
        ["invoke"],
        "the reach is real: bare ipcMain answers a tab",
      );
      assert.deepEqual(guarded, [], "pageIpc answers no tab");
      assert.deepEqual(refused.sort(), [
        "devhub-test:guarded",
        "devhub-test:guarded-send",
      ]);
    } finally {
      ipcMain.removeHandler("devhub-test:bare");
      ipcMain.removeHandler("devhub-test:guarded");
      ipcMain.removeAllListeners("devhub-test:guarded-send");
      if (raw.isAttached()) raw.detach();
      contents.close();
    }
  });

  await test("Playwright drives the browser over the endpoint, a popup keeps its opener, and the CLI shares the tab's debugger", async () => {
    const { chromium } = require("playwright-core");
    const playwright = await chromium.connectOverCDP(url);
    const context = playwright.contexts()[0];
    const page = context.pages().find((one) => one.url().includes("/app"));
    assert.ok(page, "the tab the CLI signed in on");
    assert.equal(await page.locator("h1").textContent(), "Welcome alice");
    const [popup] = await Promise.all([
      context.waitForEvent("page"),
      page.getByRole("button", { name: "Sign in with Acme" }).click(),
    ]);
    await popup.waitForLoadState();
    assert.equal(await popup.title(), "OAuth");
    assert.equal(await popup.evaluate(() => window.opener !== null), true);
    await page.waitForFunction(
      () => document.getElementById("got")?.textContent === "got token",
    );
    // The CLI, on the same tab, at the same time.
    const snapshot = (await run(driver, ["snapshot", "--tab", "0"])).message;
    assert.match(snapshot, /got token/u);
    await assert.rejects(
      playwright.newContext(),
      /プロファイルはマスターのもの 1 つだけ/u,
    );
    const cookies = await context.cookies();
    assert.ok(
      cookies.some((one) => one.name === "sess" && one.value === "alice"),
    );
    const opened = await context.newPage();
    await opened.goto(`${base}/later`);
    assert.equal(await opened.title(), "Later");
    // A page's prompt over CDP: Chromium's own dialog event, Playwright's
    // answer, and DevHub's question of it answered with it.
    await opened.goto(`${base}/dialogs`);
    const asksBefore = dialogAsks.length;
    opened.once("dialog", (dialog) => {
      assert.equal(dialog.type(), "prompt");
      assert.equal(dialog.defaultValue(), "alice");
      void dialog.accept("erin");
    });
    await opened.getByRole("button", { name: "Prompt" }).click();
    assert.equal(await opened.evaluate(() => window.typed), "erin");
    assert.equal(dialogAsks.length, asksBefore + 1);
    assert.equal(dialogAsks.at(-1).dialog.message, "Name?");
    assert.equal(dialogAsks.at(-1).withdrawn, true);
    await playwright.close();
  });

  await test("a tab touched the moment it is made, again and again, by every road: none crashes, each answers", async () => {
    // A guest's debugger attached while its first page is still loading
    // crashes its renderer (SIGSEGV, every few tabs, measured on Electron
    // 43; on 44.12.2, 7 of 40 guests attached while their element's
    // `about:blank` loaded, then loaded). A tab is handed to Agents only
    // once that page has committed (`loadFirst`), so each road may touch
    // it the moment it hears of it:
    // Playwright's newPage (about:blank), a raw client's createTarget to a
    // page (the endpoint auto-attaches Playwright's connection as it
    // arrives), and the CLI's new tab with a snapshot right after — all at
    // once. Measured before the rule: crashed within 20 rounds in each of
    // 9 runs; after it: none in 5.
    // Sixty tabs, each a renderer of its own: 7 s where the suite has the
    // cores, and 32 s, every round at a steady 1.5 s and none stalled,
    // beside six other suites and a build (measured). Its limit is for
    // that work, and a round that never ends says which road it waits on.
    const { chromium } = require("playwright-core");
    const playwright = await chromium.connectOverCDP(url);
    const context = playwright.contexts()[0];
    const raw = await cdp(url);
    const before = browser.tabs().length;
    const earlier = new Set(context.pages());
    for (let round = 0; round < 20; round += 1) {
      // What a round that never ends is still waiting for, by road.
      const pending = new Set(["newPage", "createTarget", "tabs new"]);
      const road = (name, promise) =>
        promise.finally(() => {
          pending.delete(name);
          if (name === "tabs new") pending.add("snapshot");
          waitedFor = `round ${round}: ${[...pending].join(", ")}`;
        });
      waitedFor = `round ${round}: ${[...pending].join(", ")}`;
      const [made, created] = await Promise.all([
        road("newPage", context.newPage()),
        road(
          "createTarget",
          raw.send("Target.createTarget", { url: `${base}/later` }),
        ),
        road("tabs new", run(driver, ["tabs", "new", `${base}/later`])).then(
          () => road("snapshot", run(driver, ["snapshot"])),
        ),
      ]);
      assert.equal(typeof created.result?.targetId, "string", `round ${round}`);
      waitedFor = `round ${round}: its new page to evaluate`;
      assert.equal(await made.evaluate(() => 1 + 1), 2, `round ${round}`);
      waitedFor = `round ${round}: its new page to go to a page`;
      await made.goto(`${base}/later`);
      assert.equal(await made.title(), "Later", `round ${round}`);
      waitedFor = `round ${round}: its new page to close`;
      await made.close();
    }
    waitedFor = "the raw client's and the CLI's tabs to load";
    // The raw client's and the CLI's tabs: each on its page, answering.
    const later = context
      .pages()
      .filter((page) => !earlier.has(page) && page.url().endsWith("/later"));
    assert.equal(later.length, 40);
    for (const page of later) {
      await page.waitForLoadState();
      assert.equal(await page.title(), "Later");
    }
    assert.deepEqual(
      browser
        .tabs()
        .filter((tab) => tab.problem !== undefined)
        .map((tab) => tab.problem),
      [],
      "no tab's page went",
    );
    for (const tab of browser.tabs().slice(before)) browser.closeTab(tab.id);
    raw.close();
    await playwright.close();
  }, 120);

  await test("a link opened for the person is a tab in front at once, with its address, however slow its server; an Agent has it once its page has committed (#330)", async () => {
    const view = new AgentBrowser(browser, () => BOTH, {
      id: "agent-slow-link",
      label: "Tester",
    });
    const url = `${base}/held-link`;
    const tab = await browser.openOrActivate(url, 0);
    // Its server has not answered: the tab did not wait for it.
    await waitFor("its request to reach the server", () => held.length === 1);
    assert.equal(browser.activeTab(), tab);
    assert.deepEqual(browser.shownPage(tab), { url, title: "" });
    assert.equal(browser.handedOut(tab), false);
    assert.ok(!view.tabs().includes(tab), "no Agent's while it loads");
    held.shift()();
    await waitFor("its page to commit", () => browser.handedOut(tab));
    assert.ok(view.tabs().includes(tab), "the Agent's once it committed");
    assert.equal(
      tab.contents.navigationHistory.length(),
      1,
      "no Back to blank",
    );
    browser.closeTab(tab.id);
  });

  await test("drives a tab that is not in front and not on screen, its frames running", async () => {
    const hidden = await browser.openTab(`${base}/frames`, {
      disposition: "background",
    });
    assert.notEqual(browser.activeTab(), hidden);
    // Its page is a view, unseen: one an Agent holds is parked where it
    // keeps drawing, the rest are hidden (`tabViews.ts`, rules b and c).
    const laid = await webviewOf(hidden.contents.id);
    assert.ok(laid, "its page is a view");
    assert.equal(laid.seen, false);
    const index = browser.tabs().indexOf(hidden);
    const read = async () =>
      Number(
        (
          await run(driver, [
            "evaluate",
            "--tab",
            String(index),
            "--function",
            "() => document.getElementById('n').textContent",
          ])
        ).data.result,
      );
    const before = await read();
    await sleep(500);
    const after = await read();
    assert.ok(
      after > before + 5,
      `requestAnimationFrame runs while hidden (${String(before)} → ${String(after)})`,
    );
    const shot = await run(driver, [
      "take-screenshot",
      "--tab",
      String(index),
      "--filename",
      join(scratch, "hidden.png"),
    ]);
    assert.ok(existsSync(shot.data.path));
    await run(driver, ["navigate", "--tab", String(index), `${base}/login`]);
    await run(driver, [
      "wait-for",
      "--tab",
      String(index),
      "--text",
      "Password",
    ]);
    const snapshot = (await run(driver, ["snapshot", "--tab", String(index)]))
      .message;
    await run(driver, [
      "type",
      "--tab",
      String(index),
      "--ref",
      refOf(snapshot, "textbox", "User"),
      "--text",
      "bob",
    ]);
    const value = await run(driver, [
      "evaluate",
      "--tab",
      String(index),
      "--function",
      "() => document.querySelector('input[name=user]').value",
    ]);
    assert.equal(value.data.result, "bob");
  });

  await test("switched off, stops Agents mid-sequence and leaves every tab as it was; on again, the same refs work", async () => {
    const before = browser.tabs().map((tab) => tab.contents.getURL());
    const waiting = run(driver, ["wait-for", "--text", "never on any page"]);
    await sleep(200);
    tester.grant([]);
    await assert.rejects(waiting, /DevHub のブラウザが許可されていません/u);
    await assert.rejects(
      run(driver, ["snapshot"]),
      /DevHub のブラウザが許可されていません/u,
    );
    const cdpOff = await cdp(url).catch(() => undefined);
    cdpOff?.close();
    assert.deepEqual(
      browser.tabs().map((tab) => tab.contents.getURL()),
      before,
      "no tab closed, reloaded or navigated",
    );
    assert.ok(browser.tabs().every((tab) => !tab.contents.isDestroyed()));
    tester.grant(BOTH);
    const snapshot = (await run(driver, ["snapshot", "--tab", "0"])).message;
    assert.match(snapshot, /Welcome alice/u);
  });

  await test("the take-over hands the browser to the person; the CLI is refused and a CDP command waits for the hand-back", async () => {
    let release;
    const driving = tester.view.control.act(
      "click",
      () => new Promise((resolve) => (release = resolve)),
    );
    browser.control.takeOver();
    release();
    await driving;
    await assert.rejects(run(driver, ["snapshot"]), /took over/u);
    const client = await cdp(url);
    await client.send("Target.setAutoAttach", {
      autoAttach: true,
      flatten: true,
    });
    await sleep(200);
    const sessionId = client.events.find(
      (one) => one.method === "Target.attachedToTarget",
    )?.params.sessionId;
    let answered = false;
    const held = client
      .send(
        "Runtime.evaluate",
        { expression: "1 + 1", returnByValue: true },
        sessionId,
      )
      .then((answer) => {
        answered = true;
        return answer;
      });
    await sleep(300);
    assert.equal(answered, false, "held while the person has it");
    browser.control.handBack();
    assert.equal((await held).result.result.value, 2);
    client.close();
  });

  await test("an incognito tab keeps its cookie to itself, and it is gone when the tab closes", async () => {
    const incognito = await browser.openTab(`${base}/login`, {
      incognito: true,
    });
    assert.equal(incognito.incognito, true);
    assert.notEqual(
      incognito.contents.session,
      browser.tabs()[0].contents.session,
    );
    await incognito.contents.executeJavaScript(
      "document.querySelector('input[name=user]').value='carol'; document.querySelector('form').submit()",
    );
    await sleep(500);
    const incognitoSession = incognito.contents.session;
    assert.ok(
      (await incognitoSession.cookies.get({ name: "sess" })).some(
        (one) => one.value === "carol",
      ),
    );
    const kept = await browser.cookies();
    assert.ok(
      !kept.some((one) => one.value === "carol"),
      "the kept profile never sees it",
    );
    browser.closeTab(incognito.id);
    await sleep(300);
    assert.deepEqual(await incognitoSession.cookies.get({ name: "sess" }), []);
  });

  await test("containers: numbered secret ones share a profile inside and none across, the full session is the kept one, and a container goes with its last tab", async () => {
    const signIn = async (tab, user) => {
      await tab.contents.loadURL(`${base}/login`);
      await tab.contents.executeJavaScript(
        `document.querySelector('input[name=user]').value=${JSON.stringify(user)}; document.querySelector('form').submit()`,
      );
      await sleep(500);
    };
    const heading = (tab) =>
      tab.contents.executeJavaScript(
        "document.querySelector('h1').textContent",
      );
    const a1 = await browser.openTab(`${base}/login`, { incognito: true });
    const b1 = await browser.openTab(`${base}/login`, { incognito: true });
    console.log(`# containers: ${a1.container}, ${b1.container}`);
    assert.deepEqual([a1.container, b1.container], [1, 2]);
    await signIn(a1, "zed");
    await signIn(b1, "yan");
    // A new tab opened beside the front tab (Cmd+T) is in its container.
    browser.activate(a1.id);
    const a2 = await browser.openTab(`${base}/app`);
    assert.equal(a2.container, 1);
    assert.equal(
      await heading(a2),
      "Welcome zed",
      "same container shares its cookie",
    );
    const b2 = await browser.openTab(`${base}/app`, { container: 2 });
    assert.equal(
      await heading(b2),
      "Welcome yan",
      "another container has its own",
    );
    // The full session (0) sees neither, and its profile is the kept one.
    const full = await browser.openTab(`${base}/app`, { container: 0 });
    assert.equal(full.container, 0);
    const fullHeading = await heading(full);
    assert.ok(
      !/zed|yan/u.test(fullHeading),
      `the full session saw a secret one's sign-in: ${fullHeading}`,
    );
    assert.equal(full.contents.session.isPersistent(), true);
    assert.equal(a1.contents.session.isPersistent(), false);
    console.log(
      `# persistent: full=${full.contents.session.isPersistent()} secret1=${a1.contents.session.isPersistent()}`,
    );
    await signIn(full, "dora");
    const kept = await browser.cookies();
    const dora = kept.find((one) => one.name === "sess");
    assert.equal(dora?.value, "dora");
    assert.ok(
      dora.expirationDate !== undefined,
      "the kept profile's cookie is stored, not a session one",
    );
    assert.ok(!kept.some((one) => ["zed", "yan"].includes(one.value)));
    // A container goes with its last tab, not before; its number comes back clean.
    const one = a1.contents.session;
    browser.closeTab(a1.id);
    await sleep(300);
    assert.ok(
      (await one.cookies.get({ name: "sess" })).length > 0,
      "a2 still holds container 1",
    );
    browser.closeTab(a2.id);
    await sleep(500);
    assert.deepEqual(await one.cookies.get({ name: "sess" }), []);
    const again = await browser.openTab(`${base}/app`, { incognito: true });
    assert.equal(again.container, 1, "the smallest free number is reused");
    assert.equal(await heading(again), "Signed out", "and it starts clean");
    // An Agent reaches containers of its own, by name, from the CLI and a
    // script; the full session is held back from it by its grants, never
    // from the person.
    const asked = { grants: ["private"] };
    const view = new AgentBrowser(
      browser,
      () => asked.grants,
      { id: "agent-containers", label: "Tester" },
      notGranted,
    );
    const own = new BrowserDriver(
      view,
      () => view.control.offReason(),
      () => asked.grants,
    );
    const cli = await run(own, [
      "tabs",
      "new",
      `${base}/app`,
      "--container",
      "admin",
    ]);
    console.log(
      `# cli: ${cli.message.split("\n").find((l) => l.includes("を開いた"))}`,
    );
    assert.match(cli.message, /あなたのシークレットコンテナ admin のタブ/u);
    const viaCli = browser.tabs().at(-1);
    assert.equal(viaCli.owner, "Tester");
    assert.equal(viaCli.containerName, "admin");
    assert.equal(
      await heading(viaCli),
      "Signed out",
      "an Agent's container is its own: no one's sign-in is in it",
    );
    await signIn(viaCli, "tess");
    const scripted = await run(
      own,
      ["run", "-"],
      `const p = await browser.newTab({ container: "admin" }); await p.goto(${JSON.stringify(base)} + "/app"); const r = { h: await p.locator("h1").textContent() }; await p.close(); return r;`,
    );
    console.log(
      `# script newTab({container:"admin"}): ${JSON.stringify(scripted.data.result)}`,
    );
    assert.equal(
      scripted.data.result.h,
      "Welcome tess",
      "the same name is the same container",
    );
    assert.deepEqual(
      view.tabs().map((tab) => tab.id),
      [viaCli.id],
      "an Agent lists its own containers' tabs only: not the person's secret ones",
    );
    await assert.rejects(
      view.openTab("about:blank", { named: "full" }),
      /「full_session」が許可されていません/u,
    );
    assert.equal(
      view.tabs().some((tab) => tab.container === 0),
      false,
      "プライベートだけ: the full session's tabs are not listed to an Agent",
    );
    const mine = await browser.openTab("about:blank", { container: 0 });
    assert.equal(
      mine.container,
      0,
      "the person opens the full session whatever an Agent may do",
    );
    asked.grants = BOTH;
    assert.equal(
      view.tabs().some((tab) => tab.id === mine.id),
      true,
      "フルセッションも: the Agent sees it",
    );
    browser.closeTab(mine.id);
    // The Agent ended: its containers go with it.
    browser.closeOwned("agent-containers");
    assert.equal(
      browser.tabs().some((tab) => tab.id === viaCli.id),
      false,
      "an Agent's containers' tabs close when it ends",
    );
    own.dispose();
    for (const tab of [again, b1, b2, full]) browser.closeTab(tab.id);
  });

  await test("a script signs in through the Playwright-like API, with explicit waits only, one audit entry for the run and one per action", async () => {
    const script = `
      const p = await browser.newTab({ incognito: true });
      await p.goto(${JSON.stringify(base)} + "/login");
      await p.getByLabel("User").fill("bob");
      await p.getByLabel("Password").fill("s3cret-pw");
      await p.getByRole("button", { name: "Sign in" }).click();
      await p.waitForURL("**/app");
      await p.getByRole("heading", { level: 1 }).waitFor();
      let noWait;
      try { await p.getByText("Never there").click(); } catch (error) { noWait = error.message; }
      const [popup] = await Promise.all([
        p.waitForEvent("popup"),
        p.getByRole("button", { name: "Sign in with Acme" }).click(),
      ]);
      await p.locator("#got").waitFor({ state: "visible", timeout: 5000 });
      console.log("popup at", popup.url());
      const result = { heading: await p.locator("h1").textContent(), got: await p.locator("#got").innerText(), noWait, title: await p.title() };
      await popup.close();
      await p.close();
      return result;`;
    const runsBefore = readFileSync(auditPath, "utf8")
      .split("\n")
      .filter((line) => line.includes('"action":"run"')).length;
    const answer = await run(driver, ["run", "-"], script);
    assert.equal(answer.data.result.heading, "Welcome bob");
    assert.equal(answer.data.result.got, "got token");
    assert.equal(answer.data.result.title, "App");
    assert.match(
      answer.data.result.noWait,
      /いま getByText\('Never there'\) に一致する要素がない。DevHub のブラウザは要素が現れるのを待たない/u,
    );
    assert.match(
      answer.message,
      /### Console\npopup at http:\/\/127\.0\.0\.1:\d+\/oauth/u,
    );
    const lines = readFileSync(auditPath, "utf8")
      .trim()
      .split("\n")
      .map((one) => JSON.parse(one));
    assert.ok(
      !JSON.stringify(lines).includes("s3cret-pw"),
      "typed text stays out of the log",
    );
    assert.equal(
      lines.filter((one) => one.road === "cli" && one.action === "run").length -
        runsBefore,
      1,
    );
    const fills = lines.filter(
      (one) => one.road === "script" && one.action === "locator.fill",
    );
    assert.deepEqual(
      fills.map((one) => one.textLength),
      [3, 9],
    );
    assert.ok(
      lines.some(
        (one) =>
          one.road === "script" &&
          one.action === "locator.click" &&
          one.target.includes("Sign in"),
      ),
    );
    // The script's API holds to the allowlist like every road.
    await assert.rejects(
      run(driver, ["run", "-"], `await page.goto("file:///etc/passwd");`),
      /page\.goto: file:\/\/\/etc\/passwd はエージェントが開けるページではない/u,
    );
  });

  await test("a script's locator in a document its parser has not begun finds nothing yet, and waitFor waits for the element", async () => {
    const answer = await run(
      driver,
      ["run", "-"],
      `const p = await browser.newTab();
      await p.goto(${JSON.stringify(base)} + "/slow", { waitUntil: "commit" });
      const early = await p.locator("h1").count();
      await p.getByRole("heading", { name: "Slow" }).waitFor({ timeout: 10000 });
      const r = { early, h: await p.locator("h1").textContent() };
      await p.close();
      return r;`,
    );
    assert.deepEqual(answer.data.result, { early: 0, h: "Slow" });
  });

  await test("a script: refused whole when switched off, paused by a take-over, stopped at once by the switch", async () => {
    tester.grant([]);
    await assert.rejects(
      run(driver, ["run", "-"], `return 1;`),
      /DevHub のブラウザが許可されていません/u,
    );
    tester.grant(BOTH);

    const paused = run(
      driver,
      ["run", "-"],
      `await page.waitForTimeout(400); const asked = Date.now(); await page.evaluate(() => 1); return [asked, Date.now()];`,
    );
    await sleep(100);
    browser.control.takeOver();
    let settled = false;
    void paused.then(
      () => (settled = true),
      () => (settled = true),
    );
    await sleep(1200);
    assert.equal(
      settled,
      false,
      "the script waits at its next action while the person has the browser",
    );
    // When the action was asked for and when it ran, against when the browser
    // was handed back: not how long the script waited, which on a busy
    // machine depends on how soon the script started.
    const handedBack = Date.now();
    browser.control.handBack();
    const [asked, ran] = (await paused).data.result;
    assert.ok(
      asked < handedBack,
      `the action was asked for while the person had the browser (${String(handedBack - asked)} ms before the hand-back)`,
    );
    assert.ok(
      ran >= handedBack,
      `the action ran after the hand-back (${String(ran - handedBack)} ms after it)`,
    );

    for (const script of [
      `await page.waitForTimeout(20000); return "finished";`,
      `for (;;) {}`,
    ]) {
      const started = Date.now();
      const running = run(driver, ["run", "-"], script);
      await sleep(300);
      tester.grant([]);
      await assert.rejects(
        running,
        /止めた: このエージェントには DevHub のブラウザが許可されていません/u,
      );
      assert.ok(Date.now() - started < 3000, "stopped at once");
      tester.grant(BOTH);
    }
  });

  await test("a sign-in frame's storage access is granted without asking, in a kept and an incognito profile; a camera still asks", async () => {
    const asked = [];
    const ask = async (_contents, permission) => {
      asked.push(permission);
      return false;
    };
    const kept = session.fromPartition("persist:devhub-storage-access-test");
    const incognito = session.fromPartition("devhub-storage-access-incognito");
    for (const one of [kept, incognito])
      handlePermissions(
        one,
        ask,
        () => undefined,
        () => undefined,
      );
    for (const [name, profile] of [
      ["kept", kept],
      ["incognito", incognito],
    ]) {
      const view = new WebContentsView({
        webPreferences: { session: profile, sandbox: true },
      });
      ui.contentView.addChildView(view);
      view.setBounds({ x: 0, y: 0, width: 600, height: 400 });
      await view.webContents.loadURL(`${base}/embed`);
      await sleep(800);
      const frame = view.webContents.mainFrame.frames[0];
      assert.ok(frame, `${name}: the frame loaded`);
      const before = asked.length;
      const result = await frame.executeJavaScript(
        "document.requestStorageAccess().then(() => 'granted', (e) => 'refused: ' + e.name)",
        true,
      );
      assert.equal(result, "granted", `${name}: requestStorageAccess resolved`);
      assert.equal(asked.length, before, `${name}: nobody was asked`);
      const camera = await view.webContents.executeJavaScript(
        "navigator.mediaDevices.getUserMedia({ video: true }).then(() => 'granted', (e) => e.name)",
        true,
      );
      assert.notEqual(camera, "granted", `${name}: the camera was not granted`);
      assert.ok(
        asked.slice(before).includes("media"),
        `${name}: the camera asked (${asked.join(", ")}; it answered ${camera})`,
      );
      ui.contentView.removeChildView(view);
      view.webContents.close();
    }
  });

  await test("an Agent granted the browser with no tab open opens one", async () => {
    const empty = workspaceBrowser(audit);
    const emptyAgent = agentOf(empty, "a1", []);
    const agent = emptyAgent.driver;
    assert.equal(empty.tabs().length, 0);
    await assert.rejects(
      run(agent, ["tabs", "new", `${base}/later`]),
      /DevHub のブラウザが許可されていません/u,
    );
    emptyAgent.grant(BOTH);
    const opened = await run(agent, ["tabs", "new", `${base}/later`]);
    assert.match(opened.message, /タブ \(0\) で .* を開いた/u);
    assert.equal(empty.tabs()[0].contents.getTitle(), "Later");
    empty.closeTab(empty.tabs()[0].id);
    agent.dispose();
  });

  await test("the Agent's cursor: over the page, never in it; at the element at 100% and 150% and after a scroll; gone on a take-over and when off", async () => {
    const shown = workspaceBrowser(audit);
    const shownAgent = agentOf(shown);
    const agent = shownAgent.driver;
    await showPage(shown.workspaceId, { x: 0, y: 0, width: 800, height: 600 });
    await run(agent, ["navigate", `${base}/cursor`]);
    const tab = shown.tabs()[0];
    await waitFor("the page loaded", () =>
      tab.contents.executeJavaScript(
        "document.readyState === 'complete' && !!document.querySelector('input')",
      ),
    );
    const count = () =>
      tab.contents.executeJavaScript("document.querySelectorAll('*').length");
    const before = await count();
    const near = (got, want, what) =>
      assert.ok(
        Math.abs(got.x - want.x) <= 2 && Math.abs(got.y - want.y) <= 2,
        `${what}: ${JSON.stringify(got)} not ${JSON.stringify(want)}`,
      );
    // What a click on Go draws: its press, and the box on the button.
    const click = async () => {
      const presses = shown.cursor.current().presses;
      const snap = (await run(agent, ["snapshot"])).message;
      await run(agent, ["click", "--ref", refOf(snap, "button", "Go")]);
      await waitFor("the press drawn", () => {
        const now = shown.cursor.current();
        return now.presses > presses && now.box?.label === 'button "Go"';
      }).catch((error) => {
        throw new Error(
          `${error.message} (presses before ${presses}): ${JSON.stringify(shown.cursor.current())}`,
        );
      });
    };
    await click();
    let state = shown.cursor.current();
    assert.equal(state.shown, true, "shown while the Agent drives");
    near(state.cursor, { x: 160, y: 320 }, "100%");
    assert.equal(state.box?.label, 'button "Go"');
    // Typing: the caret, and the box on the field.
    const snap = (await run(agent, ["snapshot"])).message;
    await run(agent, [
      "type",
      "--ref",
      refOf(snap, "textbox", "Name"),
      "--text",
      "hello",
    ]);
    await waitFor(
      "the caret and the field's box",
      () =>
        shown.cursor.current().typing &&
        shown.cursor.current().box?.label === 'textbox "Name"',
    );
    state = shown.cursor.current();
    assert.equal(state.typing, true, "a caret while it types");
    assert.equal(state.box?.label, 'textbox "Name"');
    near(state.cursor, { x: 200, y: 415 }, "the field");
    // Key by key, punctuation included (its char code is another key's).
    await run(agent, [
      "type",
      "--ref",
      refOf(snap, "textbox", "Name"),
      "--text",
      "me@acme.test",
      "--slowly",
    ]);
    assert.equal(
      await tab.contents.executeJavaScript(
        "document.querySelector('input').value",
      ),
      "hellome@acme.test",
    );
    // 150%: the page's CSS pixels scaled into the view's, at DevHub's zoom
    // of the tab (never Chromium's zoom per host).
    shown.setZoom(tab, 1.5);
    await waitFor("the page drawn at 150%", () =>
      tab.contents.executeJavaScript("devicePixelRatio === 1.5"),
    );
    await click();
    near(shown.cursor.current().cursor, { x: 240, y: 480 }, "150%");
    // A scroll: the element followed, wherever it went.
    await run(agent, [
      "evaluate",
      "--function",
      "() => window.scrollTo(0, 100)",
    ]);
    // Measured again as it follows the element (every 120 ms).
    await waitFor("the cursor followed the scroll", () => {
      const at = shown.cursor.current().cursor;
      return Math.abs(at.x - 240) <= 2 && Math.abs(at.y - 330) <= 2;
    }).catch(() => undefined);
    near(
      shown.cursor.current().cursor,
      { x: 240, y: 330 },
      "after a scroll of 100 CSS px at 150%",
    );
    // Nothing of it in the page: the document draws it, over the tab's.
    assert.equal(await count(), before, "no element added to the page");
    assert.equal(
      await ui.webContents.executeJavaScript(
        `!!document.querySelector('[data-workspace="${shown.workspaceId}"] .browser-agent-cursor')`,
      ),
      true,
      "drawn by the document, in the page's slot",
    );
    assert.equal(
      await tab.contents.executeJavaScript("typeof window.draw"),
      "undefined",
    );
    // An operated page takes none of the person's pointer: their press
    // under the cursor does nothing there and takes nothing over. A real
    // pointer, through X, where there is one.
    if (process.platform === "linux") {
      shown.setZoom(tab, 1);
      await waitFor("the page drawn at 100%", () =>
        tab.contents.executeJavaScript("devicePixelRatio === 1"),
      );
      await run(agent, [
        "evaluate",
        "--function",
        "() => window.scrollTo(0, 0)",
      ]);
      await click();
      assert.equal(shown.cursor.current().shown, true, "the cursor is up");
      const agentPresses =
        await tab.contents.executeJavaScript("window.pressed");
      const content = ui.getContentBounds();
      const { execFileSync } = require("node:child_process");
      // --sync: back once the X server has the pointer there.
      execFileSync("xdotool", [
        "mousemove",
        "--sync",
        String(content.x + 160),
        String(content.y + 320),
      ]);
      // A press within moments of the Agent's own input is taken for the
      // Agent's (`DebuggerMux.agentInputActive`): the person's comes after.
      await waitFor(
        "the Agent's input over",
        () => !tab.mux.agentInputActive(),
      );
      execFileSync("xdotool", ["click", "1"]);
      await sleep(300);
      assert.equal(
        await tab.contents.executeJavaScript("window.pressed"),
        agentPresses,
        "the person's press did not reach the page",
      );
      assert.equal(shown.control.state().holder, "agent", "nor took it over");
      assert.equal(shown.cursor.current().shown, true, "the cursor stays");
    }
    // Gone at once on a take-over, and when switched off.
    shown.control.takeOver();
    assert.equal(shown.cursor.current().shown, false, "hidden on a take-over");
    shown.control.handBack();
    await click();
    assert.equal(shown.cursor.current().shown, true);
    shownAgent.grant([]);
    assert.equal(shown.cursor.current().shown, false, "hidden when off");
    shown.setZoom(tab, 1);
    await hidePage(shown.workspaceId);
    agent.dispose();
    shown.dispose();
  });

  await test("the Agent's cursor gets there first: it glides to the element and is drawn on it as the page hears the press; not in the Agent's screenshot; a jump under Reduce Motion", async () => {
    const shown = workspaceBrowser(audit);
    const shownAgent = agentOf(shown);
    const agent = shownAgent.driver;
    await showPage(shown.workspaceId, { x: 0, y: 0, width: 800, height: 600 });
    await run(agent, ["navigate", `${base}/glide`]);
    const tab = shown.tabs()[0];
    await waitFor("the page loaded", () =>
      tab.contents.executeJavaScript(
        "document.readyState === 'complete' && document.querySelectorAll('button').length === 2",
      ),
    );
    const NEAR = { x: 70, y: 40 };
    const FAR = { x: 680, y: 520 };
    // The document draws it, in the page's slot at (0, 0).
    const overlay = () => ui.webContents;
    // Where the overlay draws the cursor's tip now, mid-glide included.
    const drawn = async () => {
      const matrix = await overlay().executeJavaScript(
        `getComputedStyle(document.querySelector('[data-workspace="${shown.workspaceId}"] .browser-agent-cursor')).transform`,
      );
      const values = /matrix\(([^)]*)\)/u
        .exec(matrix)?.[1]
        .split(",")
        .map(Number);
      assert.ok(values, `the cursor is drawn: ${matrix}`);
      return { x: values[4] + 3, y: values[5] + 2 };
    };
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    const heard = [];
    atPress = async (which) => {
      heard.push({ which, drawn: await drawn() });
      return {};
    };
    const click = async (name) => {
      const snap = (await run(agent, ["snapshot"])).message;
      const ref = refOf(snap, "button", name);
      const samples = [];
      let clicking = true;
      const sampling = (async () => {
        while (clicking) {
          samples.push(await drawn());
          await sleep(5);
        }
      })();
      const pressed = heard.length;
      await run(agent, ["click", "--ref", ref]);
      clicking = false;
      await sampling;
      assert.equal(
        heard.length,
        pressed + 1,
        `${name}: the page heard one press`,
      );
      return { at: heard.at(-1), samples };
    };
    try {
      // Its first appearance is where it first acts.
      await click("Near");
      await waitFor("the cursor drawn over the page", () =>
        overlay().executeJavaScript(
          `!!document.querySelector('[data-workspace="${shown.workspaceId}"] .browser-agent-cursor')`,
        ),
      );
      assert.equal(shown.cursor.current().shown, true);
      // Across the page: a glide the person can watch, then the press.
      const across = await click("Far");
      assert.ok(
        distance(across.at.drawn, FAR) <= 2,
        `drawn on Far as the page heard the press: ${JSON.stringify(across.at.drawn)}`,
      );
      const between = across.samples.filter(
        (one) => distance(one, NEAR) > 40 && distance(one, FAR) > 40,
      );
      assert.ok(
        between.length > 0,
        `seen on its way: ${JSON.stringify(across.samples.slice(0, 40))}`,
      );
      // The Agent's own picture of the page has no cursor in it, though the
      // cursor is over Far: DevHub's document draws it, not the page.
      const file = join(scratch, "glide.png");
      await run(agent, ["take-screenshot", "--filename", file]);
      const cursorBlue = (bitmap, width, x, y) => {
        // BGRA: the arrow's #1d4ed8.
        const i = (y * width + x) * 4;
        return (
          bitmap[i] > 170 &&
          bitmap[i + 1] < 120 &&
          bitmap[i + 1] > 40 &&
          bitmap[i + 2] < 70 &&
          bitmap[i + 3] > 200
        );
      };
      const blueAt = (image, at) => {
        const { width } = image.getSize();
        const bitmap = image.toBitmap();
        let found = 0;
        for (let y = at.y + 2; y < at.y + 14; y += 1)
          for (let x = at.x + 1; x < at.x + 10; x += 1)
            if (cursorBlue(bitmap, width, x, y)) found += 1;
        return found;
      };
      // The check finds the cursor where it is drawn: in the window's picture.
      const overlayShot = await overlay().capturePage();
      assert.ok(
        blueAt(overlayShot, FAR) > 10,
        "the overlay's picture has the cursor at Far",
      );
      const shot = nativeImage.createFromPath(file);
      assert.equal(shot.isEmpty(), false);
      assert.equal(blueAt(shot, FAR), 0, "no cursor in the Agent's screenshot");
      // Reduce Motion: a jump, and the press as soon as it is there.
      const media = overlay().debugger;
      media.attach("1.3");
      await media.sendCommand("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: "reduce" }],
      });
      try {
        const jump = await click("Near");
        assert.ok(
          distance(jump.at.drawn, NEAR) <= 2,
          `drawn on Near as the page heard the press: ${JSON.stringify(jump.at.drawn)}`,
        );
        const midway = jump.samples.filter(
          (one) => distance(one, NEAR) > 40 && distance(one, FAR) > 40,
        );
        assert.deepEqual(midway, [], "no glide under Reduce Motion");
      } finally {
        media.detach();
      }
    } finally {
      atPress = async () => ({});
      await hidePage(shown.workspaceId);
      agent.dispose();
      shown.dispose();
    }
  });

  await test("comments on a page: picked with Chromium's picker, named in DevHub's world, unseen by the page; pinned, detached when gone, sent as one message with its picture", async () => {
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, { x: 0, y: 0, width: 800, height: 600 });
    const tab = await shown.openTab(`${base}/comments`);
    await waitFor("the page loaded", () =>
      tab.contents.executeJavaScript(
        "document.readyState === 'complete' && !!window.heard",
      ),
    );
    const delivered = [];
    const folder = join(scratch, "comment-pictures");
    const comments = new BrowserComments(
      {
        folder,
        browser: () => shown,
        existing: () => shown,
        publish: () => undefined,
        showChrome: () => undefined,
        target: () => ({ agentId: "a1", name: "claude 1" }),
        deliver: (agentId, text, pictures, done) =>
          delivered.push({ agentId, text, pictures, done }),
        save: () => undefined,
      },
      {},
    );
    const pageSees = () =>
      tab.contents.executeJavaScript(
        "({ heard: window.heard, globals: Object.getOwnPropertyNames(window).length, at: window.globalsAtLoad, nodes: document.querySelectorAll('*').length })",
      );
    // The person points at an element and clicks it.
    const press = async (x, y) => {
      tab.contents.sendInputEvent({ type: "mouseMove", x, y });
      await sleep(50);
      tab.contents.sendInputEvent({
        type: "mouseDown",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
      tab.contents.sendInputEvent({
        type: "mouseUp",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    };
    // Not picking, a click is the page's: once its first frame is on the
    // screen, which is what a person presses and what Chromium routes a
    // press by (`presented`). A loaded page has not always drawn it yet.
    await waitFor("the page's first frame is on the screen", () =>
      tab.contents.executeJavaScript(
        "performance.getEntriesByType('paint').some((one) => one.name === 'first-contentful-paint')",
      ),
    );
    await press(170, 140);
    await waitFor(
      "the page hears a click",
      async () => (await pageSees()).heard.clicks > 0,
    );
    await tab.contents.executeJavaScript("heard.clicks = 0");
    const before = await pageSees();
    try {
      await comments.startPicking("w1");
      assert.equal(comments.isPicking("w1"), true);
      await press(170, 140);
      await waitFor(
        "the pick became a comment",
        () => comments.list("w1").length === 1,
      );
      const [one] = comments.list("w1");
      assert.equal(one.selector, '[data-testid="save"]');
      assert.equal(one.xpath, "/html/body/button");
      assert.equal(one.tag, "button");
      assert.equal(one.text, "Save");
      assert.equal(one.url, `${base}/comments`);
      assert.deepEqual(
        [one.box.x, one.box.y, one.box.width, one.box.height],
        [100, 120, 140, 40],
      );
      assert.ok(one.screenshot, "a picture of the element");
      const bytes = readFileSync(one.screenshot);
      assert.deepEqual([...bytes.subarray(0, 3)], [0xff, 0xd8, 0xff], "a JPEG");
      // Still picking: a second element is a second comment.
      assert.equal(comments.isPicking("w1"), true, "picking goes on");
      await press(120, 268);
      await waitFor("the second pick", () => comments.list("w1").length === 2);
      assert.equal(comments.list("w1")[1].selector, "#note");
      comments.stopPicking("w1");
      // The page saw nothing of it: no click, no mutation, no global.
      const after = await pageSees();
      assert.deepEqual(after.heard, { clicks: 0, mutations: 0 });
      assert.equal(after.globals, before.globals, "no new global");
      assert.equal(after.nodes, before.nodes, "no new node");
      assert.equal(after.globals, after.at, "the same globals as at load");
      // A click now is the page's own again.
      await press(170, 140);
      await waitFor(
        "the page hears clicks again",
        async () => (await pageSees()).heard.clicks > 0,
      );
      // Pinned where the elements are, numbered as the list.
      await comments.locate("w1", shown);
      assert.deepEqual(
        shown.pins.current().map((pin) => [pin.n, pin.rect.x, pin.rect.y]),
        [
          [1, 100, 120],
          [2, 100, 260],
        ],
      );
      await waitFor(
        "the pins drawn over the page",
        async () =>
          (await ui.webContents.executeJavaScript(
            `[...document.querySelectorAll('[data-workspace="${shown.workspaceId}"] .browser-pin-mark')].map((one) => one.textContent).join(",")`,
          )) === "1,2",
      );
      // The page loses the button: its comment is detached, still listed.
      await tab.contents.executeJavaScript(
        "document.querySelector('button').remove()",
      );
      await comments.locate("w1", shown);
      assert.deepEqual(
        comments.wire("w1").items.map((item) => item.where),
        ["detached", "here"],
      );
      assert.deepEqual(
        shown.pins.current().map((pin) => pin.n),
        [2],
      );
      // Reloaded: the button is back, and so is its pin.
      tab.contents.reload();
      await waitFor(
        "reloaded",
        async () =>
          !tab.contents.isLoading() &&
          (await tab.contents.executeJavaScript(
            "!!document.querySelector('button')",
          )),
      );
      await waitFor("found again after the reload", async () => {
        await comments.locate("w1", shown);
        return comments.wire("w1").items[0].where === "here";
      });
      // Send: one message, the picture with it, the list emptied.
      comments.edit("w1", one.id, "このボタンの余白を詰めて");
      comments.send("w1", []);
      assert.equal(delivered.length, 1);
      assert.equal(delivered[0].agentId, "a1");
      assert.match(delivered[0].text, /1\. このボタンの余白を詰めて/u);
      assert.match(
        delivered[0].text,
        /CSS selector: `\[data-testid="save"\]`/u,
      );
      assert.match(delivered[0].text, /XPath: `\/html\/body\/button`/u);
      assert.equal(delivered[0].pictures.length, 2);
      assert.equal(delivered[0].pictures[0], one.screenshot);
      assert.equal(comments.list("w1").length, 0);
      // Esc over the page stops picking (Chromium's own cancel).
      await comments.startPicking("w1");
      tab.contents.focus();
      tab.contents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      tab.contents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      await waitFor("Esc stopped picking", () => !comments.isPicking("w1"));
      // What is drawn over the page is the list as it is now (#200): a
      // comment made after a send is pinned, and one deleted — the last
      // one included — takes its mark with it at once. (Its outline is
      // the guard's, over an operated page only: none here.)
      const marks = () =>
        ui.webContents.executeJavaScript(
          `[...document.querySelectorAll('[data-workspace="${shown.workspaceId}"] .browser-pin-mark')].map((one) => one.textContent).join(",") + "|" + document.querySelectorAll('[data-workspace="${shown.workspaceId}"] .browser-pin-outline').length`,
        );
      await comments.startPicking("w1");
      await press(170, 140);
      await waitFor(
        "a comment after the send",
        () => comments.list("w1").length === 1,
      );
      await press(120, 268);
      await waitFor("and a second", () => comments.list("w1").length === 2);
      comments.stopPicking("w1");
      await waitFor("both pinned", async () => (await marks()) === "1,2|0");
      comments.remove("w1", comments.list("w1")[0].id);
      await waitFor(
        "the deleted one's mark gone",
        async () => (await marks()) === "1|0",
      );
      comments.remove("w1", comments.list("w1")[0].id);
      await waitFor(
        "the last one's mark gone",
        async () => (await marks()) === "|0",
      );
      assert.deepEqual(shown.pins.current(), []);
    } finally {
      comments.dispose();
      await hidePage(shown.workspaceId);
      shown.dispose();
    }
  });

  await test("an element picked for an extension: one click answers what finds it, picking ends, the page none the wiser, the drawer untouched", async () => {
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, { x: 0, y: 0, width: 800, height: 600 });
    const tab = await shown.openTab(`${base}/comments`);
    await waitFor("the page loaded", () =>
      tab.contents.executeJavaScript(
        "document.readyState === 'complete' && !!window.heard",
      ),
    );
    const folder = join(scratch, "extension-pick-pictures");
    // The picker is armed once the browser is shown for it (showChrome).
    let armed = 0;
    const comments = new BrowserComments(
      {
        folder,
        browser: () => shown,
        existing: () => shown,
        publish: () => undefined,
        showChrome: () => {
          armed += 1;
        },
        target: () => ({ agentId: "a1", name: "claude 1" }),
        deliver: () => {
          throw new Error("nothing is delivered for an extension's pick");
        },
        save: () => {
          throw new Error("nothing is kept for an extension's pick");
        },
      },
      {},
    );
    const pageSees = () =>
      tab.contents.executeJavaScript(
        "({ heard: window.heard, globals: Object.getOwnPropertyNames(window).length, nodes: document.querySelectorAll('*').length })",
      );
    const press = async (x, y) => {
      tab.contents.sendInputEvent({ type: "mouseMove", x, y });
      await sleep(50);
      tab.contents.sendInputEvent({
        type: "mouseDown",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
      tab.contents.sendInputEvent({
        type: "mouseUp",
        x,
        y,
        button: "left",
        clickCount: 1,
      });
    };
    try {
      await tab.contents.executeJavaScript("heard.clicks = 0");
      const before = await pageSees();
      const picked = comments.pickFor("w1", "Review Relay");
      await waitFor("the picker armed", () => armed === 1);
      assert.equal(comments.wire("w1").for, "Review Relay");
      await press(170, 140);
      assert.deepEqual(await picked, {
        url: `${base}/comments`,
        title: await tab.contents.getTitle(),
        selector: '[data-testid="save"]',
        xpath: "/html/body/button",
        tag: "button",
        text: "Save",
        box: { x: 100, y: 120, width: 140, height: 40 },
      });
      assert.equal(comments.isPicking("w1"), false, "one pick, then off");
      assert.deepEqual(comments.list("w1"), [], "the drawer has none of it");
      assert.equal(existsSync(folder), false, "no picture taken");
      const after = await pageSees();
      assert.deepEqual(after.heard, { clicks: 0, mutations: 0 });
      assert.equal(after.globals, before.globals, "no new global");
      assert.equal(after.nodes, before.nodes, "no new node");
      // The next click is the page's own.
      await press(170, 140);
      await waitFor(
        "the page hears clicks again",
        async () => (await pageSees()).heard.clicks > 0,
      );
      // Esc over the page: picking ends, and the extension gets nothing.
      const none = comments.pickFor("w1", "Review Relay");
      await waitFor("the picker armed again", () => armed === 2);
      tab.contents.focus();
      tab.contents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
      tab.contents.sendInputEvent({ type: "keyUp", keyCode: "Escape" });
      assert.equal(await none, undefined);
      assert.equal(comments.isPicking("w1"), false);
    } finally {
      comments.dispose();
      await hidePage(shown.workspaceId);
      shown.dispose();
    }
  });

  // ------------------------------------------------ what is in the page's place

  const RECT = { x: 0, y: 40, width: 800, height: 560 };
  const sameRect = (a, b) =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  /** Whether a tab's page is what the area shows: seen, at the rect. */
  const inPlace = async (tab) => {
    const laid = await webviewOf(tab.contents.id);
    return laid !== null && laid.seen && sameRect(laid.rect, RECT);
  };
  /** Whether a page's view is still there at all. */
  const inDocument = async (contentsId) =>
    (await webviewOf(contentsId)) !== null;
  /** How many live views DevHub's window holds. */
  const viewsInWindow = () =>
    ui.contentView.children.filter((view) => !view.webContents.isDestroyed())
      .length;

  await test("closing the tab in front lays the next one in its place, and its view leaves the window", async () => {
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, RECT);
    const first = await shown.openTab(`${base}/first`);
    const second = await shown.openTab(`${base}/second`);
    await waitFor("the second tab in place", () => inPlace(second));
    assert.equal(await inPlace(first), false, "the other tab is unseen");
    const gone = second.contents.id;
    shown.closeTab(second.id);
    assert.equal(shown.activeTab(), first);
    await waitFor("the tab now in front is on screen", () => inPlace(first));
    await waitFor(
      "its view left the window",
      async () => !(await inDocument(gone)),
    );
    await hidePage(shown.workspaceId);
    shown.dispose();
  });

  await test("no page is in the status bar's band: seen in its pane, kept unseen, and after the window grew smaller with its pane gone (#243)", async () => {
    // The views seen in the window, against the band at its bottom
    // (`STATUS_BAR_HEIGHT`, `page.tsx`). An unseen view draws nothing there.
    const laid = () => {
      const [innerWidth, innerHeight] = ui.getContentSize();
      const band = { top: innerHeight - 24, bottom: innerHeight };
      return Promise.resolve({
        window: [innerWidth, innerHeight],
        views: ui.contentView.children
          .filter((view) => view.getVisible())
          .map((view) => {
            const box = view.getBounds();
            return {
              rect: [box.x, box.y, box.width, box.height],
              inWindow:
                box.x >= 0 && box.y >= 0 && box.x + box.width <= innerWidth,
              inBand: box.y + box.height > band.top && box.y < band.bottom,
            };
          }),
      });
    };
    const clear = async (when) => {
      const now = await laid();
      assert.deepEqual(
        now.views.filter((one) => one.inBand || !one.inWindow),
        [],
        `${when}: ${JSON.stringify(now)}`,
      );
      return now;
    };
    const [width, height] = ui.getContentSize();
    const shown = workspaceBrowser(audit);
    // Its tabs before any pane showed them: never seen.
    const first = await shown.openTab(`${base}/first`);
    const second = await shown.openTab(`${base}/second`);
    await waitFor(
      "both views",
      async () =>
        (await webviewOf(first.contents.id)) !== null &&
        (await webviewOf(second.contents.id)) !== null,
    );
    try {
      await clear("never seen");
      // A pane down to the lowest a card reaches: over the band, not in it.
      const low = { x: 100, y: 40, width: 700, height: height - 24 - 8 - 40 };
      await showPage(shown.workspaceId, low);
      await waitFor("the tab in front in its pane", async () => {
        const one = await webviewOf(second.contents.id);
        return one !== null && one.seen && sameRect(one.rect, low);
      });
      await clear("seen in a pane at the bottom");
      // Its pane goes (another Workspace in front) and the window grows
      // smaller: where its pages were is the band, and past it.
      await hidePage(shown.workspaceId);
      await waitFor(
        "the page unseen",
        async () => !(await webviewOf(second.contents.id)).seen,
      );
      ui.setContentSize(width - 200, height - 260);
      await waitFor(
        "the smaller window",
        async () => (await laid()).window[1] === height - 260,
      );
      // The document hears of its new size (`resize`, where the layer
      // places every page again) in the frame after it has it, before that
      // frame's animation callbacks: asked once one of those has run.
      await ui.webContents.executeJavaScript(
        "new Promise((done) => requestAnimationFrame(() => done(1)))",
      );
      await clear("kept, in a smaller window");
      // This browser's two pages are kept, unseen.
      assert.equal((await webviewOf(first.contents.id))?.seen, false);
      assert.equal((await webviewOf(second.contents.id))?.seen, false);
      // Shown again in the smaller layout: over its slot as it is now.
      const again = { x: 20, y: 40, width: 400, height: 300 };
      await showPage(shown.workspaceId, again);
      await waitFor("the tab in front in its pane again", async () => {
        const one = await webviewOf(second.contents.id);
        return one !== null && one.seen && sameRect(one.rect, again);
      });
      await clear("seen again");
    } finally {
      ui.setContentSize(width, height);
      await waitFor(
        "the window as it was",
        async () => (await laid()).window[1] === height,
      );
      await hidePage(shown.workspaceId);
      shown.dispose();
    }
  });

  await test("a popup that closes itself (an OAuth sign-in) puts its opener back in the page's place", async () => {
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, RECT);
    const before = viewsInWindow();
    const opener = await shown.openTab(`${base}/app`);
    await opener.contents.executeJavaScript(
      `window.open("/oauth-close", "oauth"); 1`,
      true,
    );
    await waitFor("the popup", () => shown.tabs().length === 2);
    const popup = shown.activeTab();
    assert.notEqual(popup, opener);
    await waitFor("the popup in place", () => inPlace(popup));
    // Its own page closes it, once it is there: a script run in the tab's
    // element's own empty page before it is lost with that page (measured:
    // the call never answered, and nothing closed).
    await waitFor(
      "the popup's page loaded",
      () =>
        popup.contents.getURL() === `${base}/oauth-close` &&
        !popup.contents.isLoading(),
    );
    // No answer comes back from a page that has gone.
    void popup.contents
      .executeJavaScript("window.close(); 1", true)
      .catch(() => undefined);
    await waitFor("the popup gone", () => shown.tabs().length === 1);
    assert.equal(shown.activeTab(), opener);
    await waitFor("the opener on screen again", () => inPlace(opener));
    await waitFor(
      "the popup's view left the window",
      () => viewsInWindow() === before + 1,
    );
    await hidePage(shown.workspaceId);
    shown.dispose();
  });

  await test("the popups rule (f): a window.open with features is a window of its own over DevHub's, keeping its opener; one without is a tab, without its opener", async () => {
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, RECT);
    const before = viewsInWindow();
    const opener = await shown.openTab(`${base}/app`);
    await waitFor("App loaded", () => opener.contents.getTitle() === "App");
    const windowsBefore = new Set(BrowserWindow.getAllWindows());
    // With features: the shape an OAuth sign-in takes.
    await opener.contents.executeJavaScript(
      `window.open("/oauth", "oauth", "width=400,height=300"); 1`,
      true,
    );
    const popup = await waitFor("the popup's window", () =>
      BrowserWindow.getAllWindows().find((one) => !windowsBefore.has(one)),
    );
    try {
      assert.equal(popup.getParentWindow(), ui, "a child of DevHub's window");
      // A tab to Agents, drawn in its own window: no view in DevHub's.
      assert.equal(shown.tabs().length, 2);
      assert.equal(
        shown.tabs().find((one) => one !== opener)?.contents,
        popup.webContents,
      );
      assert.equal(
        viewsInWindow(),
        before + 1,
        "only the opener's page is in DevHub's window",
      );
      // Its page told its opener, which only an opener it kept can hear.
      await waitFor(
        "the opener told",
        async () =>
          (await opener.contents.executeJavaScript(
            `document.getElementById("got").textContent`,
          )) === "got token",
      );
      assert.equal(popup.webContents.getTitle(), "OAuth");
    } finally {
      popup.destroy();
    }
    // Without features: a tab of DevHub's own, in front, with no opener.
    await waitFor("the popup's tab gone", () => shown.tabs().length === 1);
    await opener.contents.executeJavaScript(`window.open("/later"); 1`, true);
    await waitFor("the tab", () => shown.tabs().length === 2);
    const tab = shown.tabs().find((one) => one !== opener);
    assert.equal(shown.activeTab(), tab);
    await waitFor(
      "Later loaded",
      () =>
        tab.contents.getURL() === `${base}/later` && !tab.contents.isLoading(),
    );
    assert.equal(
      await tab.contents.executeJavaScript("window.opener === null"),
      true,
      "the tab has no opener",
    );
    assert.equal(
      BrowserWindow.getAllWindows().filter((one) => !windowsBefore.has(one))
        .length,
      0,
      "no window for it",
    );
    await hidePage(shown.workspaceId);
    shown.dispose();
  });

  for (const how of ["middle click", "Ctrl+click"]) {
    await test(`a link opened in a new tab (${how}) loads and paints there`, async () => {
      const shown = workspaceBrowser(audit);
      await showPage(shown.workspaceId, RECT);
      const opener = await shown.openTab(`${base}/links`);
      await waitFor(
        "Links loaded",
        () => opener.contents.getTitle() === "Links",
      );
      const press = (type) =>
        opener.contents.sendInputEvent({
          type,
          x: 150,
          y: 120,
          button: how === "middle click" ? "middle" : "left",
          clickCount: 1,
          modifiers: how === "middle click" ? [] : ["control", "meta"],
        });
      await sleep(300);
      press("mouseMove");
      await sleep(100);
      press("mouseDown");
      press("mouseUp");
      await sleep(1500);
      await waitFor("the new tab", () => shown.tabs().length === 2);
      const tab = shown.tabs().find((one) => one !== opener);
      await waitFor(
        "Linked loaded",
        () => tab.contents.getTitle() === "Linked",
      );
      assert.equal(tab.contents.getURL(), `${base}/linked`);
      // Painted: frames run in the tab (a parked or hidden view's do not)
      // and the page's heading has its box.
      // Brought to the front it is the page, painted: the heading's red
      // is in a capture of the tab.
      shown.activate(tab.id);
      await waitFor("the new tab laid in the page's place", () => inPlace(tab));
      await waitFor("the new tab painted", async () => {
        const image = await tab.contents.capturePage().catch(() => undefined);
        if (image === undefined) return false;
        const { width } = image.getSize();
        if (width === 0) return false;
        const at = 4 * (10 * width + 10);
        const [b, g, r] = image.toBitmap().subarray(at, at + 3);
        return r > 150 && g < 60 && b < 60;
      });
      await hidePage(shown.workspaceId);
      shown.dispose();
    });
  }

  await test("a navigation that fails is the tab's problem, said in the page's place, and a reload once the server is up shows the page", async () => {
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, RECT);
    // A port nothing listens on, until it does.
    const later = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<title>Up now</title><p>up");
    });
    await new Promise((resolve) => later.listen(0, "127.0.0.1", resolve));
    const port = later.address().port;
    await new Promise((resolve) => later.close(resolve));
    const tab = await shown.openTab(`http://127.0.0.1:${String(port)}/`);
    await waitFor("the failure", () => tab.problem !== undefined);
    assert.deepEqual(
      {
        kind: tab.problem.kind,
        code: tab.problem.code,
        error: tab.problem.error,
      },
      { kind: "failed", code: -102, error: "ERR_CONNECTION_REFUSED" },
    );
    assert.equal(
      await tab.contents.executeJavaScript("document.body?.innerText ?? ''"),
      "",
      "Electron leaves the page empty: what showed white",
    );
    assert.equal(
      await inPlace(tab),
      false,
      "the empty page is not in the area's place",
    );
    assert.equal(shown.pageShown(), undefined, "the keys stay in the pane");
    await new Promise((resolve) => later.listen(port, "127.0.0.1", resolve));
    tab.contents.reload();
    await waitFor("the page", () => tab.contents.getTitle() === "Up now");
    assert.equal(tab.problem, undefined, "the reload cleared it");
    await waitFor("the page on screen", () => inPlace(tab));
    later.close();
    // A name that does not resolve.
    await tab.contents.loadURL("http://no-such-host.invalid/").catch(() => 0);
    await waitFor("the failure", () => tab.problem !== undefined);
    assert.equal(tab.problem.error, "ERR_NAME_NOT_RESOLVED");
    assert.equal(await inPlace(tab), false);
    // A load the person stops is no failure.
    await tab.contents.loadURL(`${base}/app`);
    assert.equal(tab.problem, undefined);
    await hidePage(shown.workspaceId);
    shown.dispose();
  });

  await test("a renderer that goes is the tab's problem; an Agent is told, and a reload brings the page back", async () => {
    const shown = workspaceBrowser(audit);
    const shownAgent = agentOf(shown);
    const agent = shownAgent.driver;
    await showPage(shown.workspaceId, RECT);
    const tab = await shown.openTab(`${base}/app`);
    await waitFor("the page on screen", () => inPlace(tab));
    // An Agent waiting on the page when it goes, and a command of its in
    // the page when it goes: each is told, neither left waiting.
    const waiting = run(agent, ["wait-for", "--text", "Never on the page"]);
    const evaluating = run(agent, [
      "evaluate",
      "--function",
      "() => new Promise(() => {})",
    ]);
    for (const one of [waiting, evaluating]) void one.catch(() => undefined);
    await sleep(500);
    tab.contents.forcefullyCrashRenderer();
    await waitFor("the crash", () => tab.problem !== undefined);
    const settledOf = (answer) =>
      Promise.race([
        answer.then(
          () => "answered",
          (error) => String(error),
        ),
        sleep(5_000).then(() => "hung"),
      ]);
    assert.match(await settledOf(waiting), /crashed/u, "the wait");
    assert.match(
      await settledOf(evaluating),
      /クラッシュした/u,
      "the command in the page",
    );
    assert.equal(tab.problem.kind, "crashed");
    assert.equal(tab.contents.isCrashed(), true);
    assert.equal(await inPlace(tab), false, "no picture in the area's place");
    await assert.rejects(
      Promise.race([
        run(agent, ["snapshot"]),
        sleep(5_000).then(() => "hung"),
      ]).then((answer) => {
        if (answer === "hung") throw new Error("hung");
        return answer;
      }),
      /crashed/u,
      "an Agent's verb on it is refused with what happened, not left waiting",
    );
    assert.match(
      (await run(agent, ["reload"])).message,
      /クラッシュしたタブのページ \(crashed\)/u,
    );
    await waitFor("the page", async () => {
      if (tab.contents.isCrashed()) return false;
      return (await tab.contents.executeJavaScript("document.title")) === "App";
    });
    assert.equal(tab.problem, undefined);
    await waitFor("the page on screen again", () => inPlace(tab));
    agent.dispose();
    await hidePage(shown.workspaceId);
    shown.dispose();
  });

  await test("a tab moved in the strip lands at the index given, in front or not", async () => {
    const shown = workspaceBrowser(audit);
    const a = await shown.openTab(`${base}/a`);
    const b = await shown.openTab(`${base}/b`);
    const c = await shown.openTab(`${base}/c`);
    shown.move(a.id, 2);
    assert.deepEqual(
      shown.tabs().map((one) => one.id),
      [b.id, c.id, a.id],
    );
    shown.move(a.id, 0);
    assert.deepEqual(
      shown.tabs().map((one) => one.id),
      [a.id, b.id, c.id],
    );
    assert.equal(shown.activeTab(), c, "moving changes nothing in front");
    shown.dispose();
  });

  // ------------------------------------------------- one browser per Workspace

  /**
   * The host as the app holds it, over `ui`'s document: `laid` is which
   * Workspaces' right areas are on screen, at which rect. Its own handlers
   * for the document (`install`) answer the document's attaches.
   */
  function hostOn(userData, agents = {}) {
    const laid = new Map();
    // The model's one fact of who operates a tab (`AppModel.touchPage`),
    // told to the host as the app tells it when it moves.
    const operators = new Map();
    const operationsMoved = () =>
      queueMicrotask(() => {
        host.operationsChanged();
      });
    const host = new BrowserHost({
      userData,
      // As the app's: no window, no shell. A host a failed test left behind
      // publishes after the suite's window has closed, and must not turn
      // that failure into another.
      shell: () =>
        ui.isDestroyed()
          ? undefined
          : {
              window: ui,
              contents: ui.webContents,
              mayMoveKeyboard: () => ui.isFocused(),
              giveDocumentKeys: () => {
                ui.webContents.focus();
              },
              // Told things directly: this test has no turn's outbox.
              document: ui.webContents,
              pageHost: () => undefined,
              pageHostInstance: (id) => {
                throw new Error(`no right area ${String(id)} in this test`);
              },
              pageHostWorkspaces: () => [],
            },
      showTab: (workspaceId) => {
        void frontFollows(workspaceId);
      },
      tabsChanged: (workspaceId) => {
        void frontFollows(workspaceId);
      },
      // The pane opened beside an Agent's is the layout's (`paneService`).
      showBeside: () => undefined,
      workspaceExists: () => true,
      agentName: () => "claude 1",
      workspaceOfAgent: (agentId) => agents[agentId],
      touched: (workspaceId, tab, agentId) => {
        operators.set(`${workspaceId}\n${String(tab)}`, agentId);
        operationsMoved();
      },
      handedOver: (workspaceId) => {
        for (const key of [...operators.keys()])
          if (key.startsWith(`${workspaceId}\n`)) operators.delete(key);
        operationsMoved();
      },
      operator: (workspaceId, tab) =>
        operators.get(`${workspaceId}\n${String(tab)}`),
      workspaceFolder: (workspaceId) => join(userData, "folders", workspaceId),
      askPerson: () =>
        Promise.reject(new Error("nothing in these tests asks the person")),
      failed: (error) => {
        throw error;
      },
      // Every Agent may use both containers, as `[browser] agent_access`
      // says it.
      browserConfig: () => ({ agentAccess: BOTH }),
    });
    const handlers = new Map();
    const receivers = new Map();
    host.install(
      (channel, listener) => handlers.set(channel, listener),
      (channel, listener) => receivers.set(channel, listener),
    );
    currentHost = {
      host,
      laid,
      handlers,
      receivers,
      operatorOf: (workspaceId, tab) =>
        operators.get(`${workspaceId}\n${String(tab)}`),
    };
    return { host, laid };
  }
  const loaded = (tab, title) =>
    waitFor(`${title} loaded`, () => tab.contents.getTitle() === title);

  await test("each Workspace has its own browser: tabs, order, front tab, history, secret containers; a link lands in its own; Agents see their own", async () => {
    const userData = join(scratch, "per-workspace");
    const { host } = hostOn(userData, { agentA: "wA", agentB: "wB" });
    await host.openLink("wA", `${base}/a1`);
    await host.openLink("wA", `${base}/a2`);
    const a = host.browser("wA");
    const b = host.browser("wB");
    assert.notEqual(a, b);
    assert.equal(a.tabs().length, 2);
    assert.equal(b.tabs().length, 0, "A's links never land in B's browser");
    await host.openLink("wB", `${base}/b1`);
    assert.equal(a.tabs().length, 2);
    assert.equal(b.tabs().length, 1);
    // A link's tab is in front before its page commits (#330): read the
    // addresses once each page has.
    await waitFor("every tab's first page to commit", () =>
      [a, b].every((one) => one.tabs().every((tab) => one.handedOut(tab))),
    );
    // No web contents is in both.
    const contentsA = new Set(a.tabs().map((tab) => tab.contents));
    assert.equal(
      b.tabs().some((tab) => contentsA.has(tab.contents)),
      false,
    );
    // Order and the tab in front are each browser's.
    a.move(a.tabs()[1].id, 0);
    assert.deepEqual(
      a.tabs().map((tab) => tab.contents.getURL()),
      [`${base}/a2`, `${base}/a1`],
    );
    assert.equal(b.activeTab().contents.getURL(), `${base}/b1`);
    // History is the tab's. Its first page done loading first: a load
    // still finishing would settle `loadURL` before its own page commits
    // (Electron's promise takes any `did-finish-load`).
    const front = a.activeTab();
    await waitFor("its page loaded", () => !front.contents.isLoading());
    await front.contents.loadURL(`${base}/a1-next`);
    assert.equal(front.contents.navigationHistory.canGoBack(), true);
    assert.equal(b.activeTab().contents.navigationHistory.canGoBack(), false);
    // Agents: each Workspace's own tabs only.
    const listA = await host.run("agentA", parseBrowserWords(["tabs"]), {
      local: true,
      cwd: scratch,
    });
    const listB = await host.run("agentB", parseBrowserWords(["tabs"]), {
      local: true,
      cwd: scratch,
    });
    assert.match(listA.message, /a1-next/u);
    assert.doesNotMatch(listA.message, /\/b1/u);
    assert.match(listB.message, /\/b1/u);
    assert.doesNotMatch(listB.message, /\/a[12]/u);
    // The full session is DevHub's one kept profile, shared by design
    // ("sign in once", docs/browser.md); a secret container is one
    // Workspace's own, even under the same number.
    assert.equal(
      a.tabs()[0].contents.session,
      b.tabs()[0].contents.session,
      "the full session: one profile",
    );
    const secretA = await a.openTab(`${base}/s`, { container: 1 });
    const secretB = await b.openTab(`${base}/s`, { container: 1 });
    assert.notEqual(secretA.contents.session, secretB.contents.session);
    await secretA.contents.executeJavaScript(
      `localStorage.setItem("who", "A"); document.cookie = "who=A; path=/"; 1`,
    );
    assert.equal(
      await secretB.contents.executeJavaScript(
        `[localStorage.getItem("who"), document.cookie].join("|")`,
      ),
      "|",
      "nothing of A's secret container 1 in B's",
    );
    host.forget("wA");
    host.forget("wB");
  });

  await test("a local file opens only as granted: in its folder's own profile, reaching inside the folder only; every other profile, page and Agent is refused file:", async () => {
    // A trusted folder with a page, a picture in it, a symlink out of it,
    // and a picture beside it, outside.
    const here = realpathSync(scratch);
    const site = join(here, "local-site");
    mkdirSync(site, { recursive: true });
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    writeFileSync(join(site, "in.png"), png);
    writeFileSync(join(here, "outside.png"), png);
    writeFileSync(join(here, "outside.html"), "<title>Outside</title>");
    if (!existsSync(join(site, "link.png")))
      symlinkSync(join(here, "outside.png"), join(site, "link.png"));
    writeFileSync(
      join(site, "index.html"),
      "<title>Local</title><p>local page</p>",
    );
    writeFileSync(join(site, "next.html"), "<title>Next</title>");
    const pageUrl = pathToFileURL(join(site, "index.html")).href;
    const outsidePage = pathToFileURL(join(here, "outside.html")).href;
    const { host } = hostOn(join(scratch, "local-files"), { agentL: "wL" });
    const shown = host.browser("wL");
    // The one grant: main opens it, in the folder's own profile.
    await host.openFile("wL", pageUrl, site);
    const local = shown.activeTab();
    await loaded(local, "Local");
    await host.openLink("wL", `${base}/app`);
    const web = shown.activeTab();
    await loaded(web, "App");
    assert.notEqual(local.contents.session, web.contents.session);
    assert.match(local.partition, /^devhub-local-/u);
    assert.deepEqual(
      await local.contents.session.cookies.get({}),
      [],
      "no sign-in of the kept profile",
    );
    // Inside the folder its page reaches; outside, by `..` or a symlink, not.
    const picture = (tab, src) =>
      tab.contents.executeJavaScript(
        `new Promise((done) => { const img = new Image(); img.onload = () => done("loaded"); img.onerror = () => done("refused"); img.src = ${JSON.stringify(src)}; })`,
      );
    assert.equal(await picture(local, "in.png"), "loaded");
    assert.equal(await picture(local, "../outside.png"), "refused");
    assert.equal(await picture(local, "link.png"), "refused");
    assert.equal(
      await picture(local, pathToFileURL(join(here, "outside.png")).href),
      "refused",
    );
    // Its page goes to another file of the folder, and not out of it.
    await local.contents.executeJavaScript(`location.href = "next.html"; 1`);
    await loaded(local, "Next");
    await local.contents.executeJavaScript(
      `location.href = ${JSON.stringify(outsidePage)}; 1`,
    );
    await waitFor(
      "the page outside refused",
      async () =>
        !local.contents.isLoading() &&
        /DevHub refused this file/u.test(
          await local.contents.executeJavaScript("document.body.innerText"),
        ),
    );
    assert.notEqual(local.contents.getTitle(), "Outside");
    // A web page neither goes to a file nor frames one.
    await web.contents.executeJavaScript(
      `location.href = ${JSON.stringify(pageUrl)}; 1`,
    );
    await web.contents.executeJavaScript(
      `const f = document.createElement("iframe"); f.src = ${JSON.stringify(pageUrl)}; document.body.append(f); 1`,
    );
    await sleep(500);
    assert.equal(web.contents.getURL(), `${base}/app`);
    assert.equal(
      web.contents.mainFrame.framesInSubtree.some((frame) =>
        frame.url.startsWith("file:"),
      ),
      false,
    );
    // Main itself, outside the grant, loads no file in the signed-in
    // profile or a secret one: the profile refuses it (a debugger's
    // navigation, which no will-navigate hears, is such a load).
    const secret = await shown.openTab(`${base}/app`, { container: 7 });
    for (const tab of [web, secret]) {
      await tab.contents.loadURL(pageUrl).catch(() => undefined);
      await waitFor("the refusal shown", async () =>
        /DevHub refused this file/u.test(
          await tab.contents.executeJavaScript("document.body.innerText"),
        ),
      );
      assert.notEqual(tab.contents.getTitle(), "Local");
    }
    // An Agent's navigation to a file is refused before it is made.
    shown.activate(local.id);
    await assert.rejects(
      host.run("agentL", parseBrowserWords(["navigate", pageUrl]), {
        local: true,
        cwd: scratch,
      }),
      /http\(s\)/u,
    );
    // Its container is the folder's, named so — not a secret container —
    // to the strip and to an Agent alike (`model/browserContainer.ts`).
    assert.equal(local.folder, realpathSync(site));
    assert.equal(web.folder, undefined);
    const strip = host
      .pageHost("wL")
      .browser.tabs.find((one) => one.id === local.id);
    assert.equal(strip.folder, realpathSync(site));
    const listed = await host.run("agentL", parseBrowserWords(["tabs"]), {
      local: true,
      cwd: scratch,
    });
    const localLine = listed.message
      .split("\n")
      .find((line) =>
        line.includes(`${realpathSync(site)} のローカルファイル`),
      );
    assert.ok(localLine, listed.message);
    assert.doesNotMatch(localLine, /シークレット/u);
    // A new tab beside the folder's page is not one of its pages: it goes in
    // the full session, not the folder's container.
    shown.activate(local.id);
    const beside = await shown.openTab(`${base}/app`);
    assert.equal(beside.container, 0);
    assert.equal(beside.folder, undefined);
    host.forget("wL");
  });

  await test("a popup window is a page for the Agent through the CLI: listed with its opener, read, clicked; it posts to its opener and closes, and is gone from the list", async () => {
    const { host } = hostOn(join(scratch, "popup-cli"), { agentP: "wP" });
    const cli = (words) =>
      host.run("agentP", parseBrowserWords(words), {
        local: true,
        cwd: scratch,
      });
    await cli(["navigate", `${base}/app`]);
    await cli(["wait-for", "--text", "Consent popup"]);
    const page = (await cli(["snapshot"])).message;
    await cli([
      "click",
      "--ref",
      refOf(page, "button", "Consent popup"),
      "--element",
      "Consent popup",
    ]);
    // The verb that opened it, or the next listing, shows the new page.
    const listed = await waitFor("the popup listed", async () => {
      const list = (await cli(["tabs"])).message;
      return /\(0 のポップアップ\)/u.test(list) ? list : undefined;
    });
    const index = /^- (\d+):[^\n]*\(0 のポップアップ\)/mu.exec(listed)[1];
    const read = await waitFor("the popup's page read", async () => {
      const snapshot = (await cli(["snapshot", "--tab", index])).message;
      return /button "Allow"/u.test(snapshot) ? snapshot : undefined;
    });
    assert.match(read, /Page Title: Consent/u);
    // A popup stays in its opener's session (Electron's rule, pinned here
    // against an upgrade): the same rules, the same sign-ins, no other.
    const tabs = host.browser("wP").tabs();
    assert.equal(
      tabs[Number(index)].contents.session,
      tabs[0].contents.session,
      "the popup is in its opener's session",
    );
    // Its click posts to its opener and closes it: the click is answered,
    // or refused as the page went (closed) before it answered.
    await cli([
      "click",
      "--tab",
      index,
      "--ref",
      refOf(read, "button", "Allow"),
      "--element",
      "Allow",
    ]).catch((failure) => {
      assert.match(failure.message, /応答する前に閉じた/u);
    });
    await waitFor("the opener told", async () =>
      /got consent/u.test((await cli(["snapshot", "--tab", "0"])).message),
    );
    await waitFor(
      "the popup gone from the list",
      async () => !/のポップアップ/u.test((await cli(["tabs"])).message),
    );
    await assert.rejects(cli(["snapshot", "--tab", index]), /タブ \d+ はない/u);
    host.forget("wP");
  });

  await test("a page's link to another app is asked once, on every road, and opened only on a yes, once (#201)", async () => {
    const { shell } = require("electron");
    const real = shell.openExternal;
    const opened = [];
    shell.openExternal = async (url) => {
      opened.push(url);
    };
    const { host } = hostOn(join(scratch, "apps"));
    try {
      await host.openLink("wX", `${base}/apps`);
      const tab = host.browser("wX").activeTab();
      await loaded(tab, "Apps");
      const prompt = () => host.pageHost("wX").browser.prompt;
      // The person clicks a link or button of the page, as a person does:
      // a press heard as theirs (`OutsideQuestions.personActed`), so each
      // click is asked as the first was, though they answered the tab's
      // last question (#370: a page asking by itself is not asked again).
      await showPage("wX", RECT);
      await waitFor("the page on screen", () => inPlace(tab));
      await waitFor("the page's first frame is on the screen", () =>
        tab.contents.executeJavaScript(
          "performance.getEntriesByType('paint').some((one) => one.name === 'first-contentful-paint')",
        ),
      );
      const click = async (id) => {
        const { x, y } = await tab.contents.executeJavaScript(
          `(() => { const box = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect(); return { x: Math.round(box.x + box.width / 2), y: Math.round(box.y + box.height / 2) }; })()`,
        );
        tab.contents.sendInputEvent({ type: "mouseMove", x, y });
        await sleep(50);
        for (const type of ["mouseDown", "mouseUp"])
          tab.contents.sendInputEvent({
            type,
            x,
            y,
            button: "left",
            clickCount: 1,
          });
      };
      for (const [id, url, allow] of [
        ["plain", "zoommtg://a/join", true],
        ["blank", "zoommtg://b/join", false],
        ["script", "zoommtg://c/join", true],
        ["redirect", "zoommtg://r/join", true],
        ["open", "zoommtg://d/join", false],
        ["late", "zoommtg://t/join", false],
      ]) {
        opened.length = 0;
        await click(id);
        const asked = await waitFor(`${id} asked`, () => prompt());
        assert.deepEqual(
          [asked.kind, asked.url],
          ["external", url],
          `${id}: asked about its own link`,
        );
        // Asked before anything opened: nothing is, until the answer.
        await sleep(300);
        assert.deepEqual(opened, [], `${id}: nothing opened before the answer`);
        await host.act("wX", {
          kind: "answer-prompt",
          id: asked.id,
          allow,
          remember: false,
        });
        // One question for one click: none left behind it.
        await sleep(300);
        assert.equal(prompt(), undefined, `${id}: asked once`);
        assert.deepEqual(
          opened,
          allow ? [url] : [],
          `${id}: opened on a yes only, once`,
        );
        assert.equal(
          tab.contents.getURL(),
          `${base}/apps`,
          `${id}: the page stays`,
        );
        assert.equal(host.browser("wX").tabs().length, 1, `${id}: no tab made`);
      }
      // Clicked again before the answer (nothing seemed to happen, or the
      // page asks on its own as well): still one question, and one app
      // opened on the yes — never asked again about what is open.
      opened.length = 0;
      for (let times = 0; times < 3; times += 1) await click("plain");
      // And the same link clicked in a conversation (`AppController.openLink`).
      host.askExternal("wX", "zoommtg://a/join");
      const again = await waitFor("asked", () => prompt());
      await sleep(300);
      await host.act("wX", {
        kind: "answer-prompt",
        id: again.id,
        allow: true,
        remember: false,
      });
      await sleep(300);
      assert.equal(prompt(), undefined, "one question for the same link");
      assert.deepEqual(opened, ["zoommtg://a/join"], "opened once");
    } finally {
      shell.openExternal = real;
      await hidePage("wX");
      host.forget("wX");
    }
  });

  await test("a launcher page sends to its app by every road, from a link's new tab and from DevHub: asked, and nothing launched before the answer, by DevHub or by Chromium itself, nor after a no", async () => {
    const { shell } = require("electron");
    const real = shell.openExternal;
    const opened = [];
    shell.openExternal = async (url) => {
      opened.push(url);
    };
    // What Chromium itself would launch, as the system is asked to on
    // Linux (`xdg-open`): heard by a stand-in, which must never be run —
    // the app opens from DevHub's yes alone (`shell.openExternal`, above).
    const launched = join(scratch, "launched.log");
    const bin = join(scratch, "launcher-bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(
      join(bin, "xdg-open"),
      `#!/bin/sh\nprintf '%s\\n' "$*" >> '${launched}'\n`,
      { mode: 0o755 },
    );
    writeFileSync(launched, "");
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ""}`;
    const native = () =>
      readFileSync(launched, "utf8").split("\n").filter(Boolean);
    const { host } = hostOn(join(scratch, "launchers"));
    try {
      await host.openLink("wX", `${base}/launchers`);
      const browser = host.browser("wX");
      const tab = browser.activeTab();
      await loaded(tab, "Launchers");
      const prompt = () => host.pageHost("wX").browser.prompt;
      /** Asked about `url`; nothing launched until the person says no; nothing after. */
      const askedAndDeclined = async (what, url) => {
        const asked = await waitFor(`${what} asked`, () => prompt());
        assert.deepEqual(
          [asked.kind, asked.url],
          ["external", url],
          `${what}: asked about its own link`,
        );
        await sleep(300);
        assert.deepEqual(
          opened,
          [],
          `${what}: nothing opened before the answer`,
        );
        if (process.platform === "linux")
          assert.deepEqual(native(), [], `${what}: Chromium launched nothing`);
        await host.act("wX", {
          kind: "answer-prompt",
          id: asked.id,
          allow: false,
          remember: false,
        });
        await sleep(300);
        assert.equal(prompt(), undefined, `${what}: asked once`);
        assert.deepEqual(opened, [], `${what}: nothing opened after a no`);
        if (process.platform === "linux")
          assert.deepEqual(native(), [], `${what}: nor by Chromium`);
        for (const other of browser.tabs())
          if (other !== tab) browser.closeTab(other.id);
        browser.activate(tab.id);
      };
      // A link to a launcher page, opened in a tab of its own.
      for (const [id, url] of [
        ["js", "zoommtg://ljs/join"],
        ["now", "zoommtg://lnow/join"],
        ["meta", "zoommtg://lmeta/join"],
        ["replace", "zoommtg://lreplace/join"],
        ["frame", "zoommtg://lframe/join"],
        ["302", "zoommtg://l302/join"],
      ]) {
        await tab.contents.executeJavaScript(
          `document.getElementById(${JSON.stringify(id)}).click(); 1`,
          true,
        );
        await askedAndDeclined(`a link's tab, ${id}`, url);
      }
      // The same pages, from a link clicked in DevHub (a conversation's).
      for (const [page, url] of [
        ["js", "zoommtg://ljs/join"],
        ["frame", "zoommtg://lframe/join"],
        ["302", "zoommtg://l302/join"],
      ]) {
        // The person's click in DevHub, asked again though they said no
        // to the same app's link above (`OutsideQuestions.personActed`).
        await host.openLink("wX", `${base}/launch-${page}?from=devhub`);
        await askedAndDeclined(`DevHub's link, ${page}`, url);
      }
      // A load no guard of a tab hears (made by main, not a page): Chromium's
      // own launch is refused, and its link handed to the road above
      // (`handlePermissions`; `BrowserHost.pageLeaves` hands it to the tab).
      const left = [];
      const profile = session.fromPartition("devhub-launch-backstop-test");
      handlePermissions(
        profile,
        async () => false,
        () => undefined,
        (contents, url) => left.push([contents.id, url]),
      );
      const view = new WebContentsView({
        webPreferences: { session: profile, sandbox: true },
      });
      await view.webContents
        .loadURL("zoommtg://chromium/join")
        .catch(() => undefined);
      await waitFor("Chromium's own launch handed on", () => left.length > 0);
      await sleep(300);
      assert.deepEqual(
        left,
        [[view.webContents.id, "zoommtg://chromium/join"]],
        "handed on once, with its page",
      );
      if (process.platform === "linux")
        assert.deepEqual(native(), [], "Chromium launched nothing itself");
      view.webContents.close();
    } finally {
      process.env.PATH = path;
      shell.openExternal = real;
      host.forget("wX");
    }
  }, 60);

  await test("a zoom is its Workspace's: A's zoomed site leaves B's at 100 %, every document of A's on it starts zoomed, a secret container's is its own, and a restart keeps A's", async () => {
    const userData = join(scratch, "zoom");
    const { host } = hostOn(userData);
    const dpr = (tab) => tab.contents.executeJavaScript("devicePixelRatio");
    // The ratio its first frame was drawn at, once it has been drawn.
    const first = async (tab) => {
      const read = () => tab.contents.executeJavaScript("window.firstZoom");
      await waitFor(
        "its first frame",
        async () => (await read()) !== undefined,
      );
      return read();
    };
    // The ratio is a float (0.9 is 0.8999…): near the factor is at it.
    const at = (tab, factor, what) =>
      waitFor(
        `${what} at ${String(factor)}`,
        async () => Math.abs((await dpr(tab)) - factor) < 1e-3,
      );
    // A kept page is not drawn (rule (b)): what is read of a page's frames
    // is read of a page on screen, each Workspace's tab in front in its own
    // pane, A's on the left and B's on the right.
    const LEFT = { x: 0, y: 40, width: 400, height: 560 };
    const RIGHT = { x: 400, y: 40, width: 400, height: 560 };
    const seen = async (workspaceId, tab, on = host) => {
      on.browser(workspaceId).activate(tab.id);
      await showPage(workspaceId, workspaceId === "wA" ? LEFT : RIGHT);
      await waitFor(
        `${workspaceId}'s tab on screen`,
        async () => (await webviewOf(tab.contents.id))?.seen === true,
      );
    };
    // The screen's own ratio under xvfb is 1, so the ratio is the zoom.
    await host.openLink("wA", `${base}/zoom?a`);
    await host.openLink("wB", `${base}/zoom?b`);
    const a = host.browser("wA").activeTab();
    const b = host.browser("wB").activeTab();
    await seen("wA", a);
    await seen("wB", b);
    await loaded(a, "Zoom");
    await loaded(b, "Zoom");
    host.zoom("wA", a, "in");
    host.zoom("wA", a, "in");
    await at(a, 1.25, "A's tab");
    await sleep(200);
    assert.equal(await dpr(b), 1, "B's tab of the same site is not zoomed");
    assert.equal(
      b.contents.getZoomFactor(),
      1,
      "nor is Chromium's zoom per host",
    );
    assert.equal(
      a.contents.getZoomFactor(),
      1.25,
      "A's is its page's own, in Chromium's isolated zoom mode",
    );
    assert.equal(a.zoom, 1.25);
    // Another document of A's on the site starts at A's zoom: its first
    // frame is drawn at it, in a new tab and after a navigation.
    await host.openLink("wA", `${base}/zoom?a2`);
    const a2 = host.browser("wA").activeTab();
    await seen("wA", a2);
    await loaded(a2, "Zoom");
    assert.equal(await first(a2), 1.25, "a new tab of A's starts zoomed");
    await seen("wA", a);
    await a.contents.loadURL(`${base}/zoom?a3`);
    assert.equal(await first(a), 1.25, "a navigation keeps it");
    assert.equal(a.zoom, 1.25);
    // B's own zoom is B's.
    host.zoom("wB", b, "out");
    await at(b, 0.9, "B's tab");
    assert.equal(await dpr(a), 1.25, "B's zoom leaves A's");
    // A popup of A's is A's tab, its zoom too.
    const before = host.browser("wA").tabs().length;
    await a.contents.executeJavaScript(`window.open("/zoom?popup"); 1`, true);
    await waitFor("the popup", () => host.browser("wA").tabs().length > before);
    const popup = host.browser("wA").activeTab();
    await seen("wA", popup);
    await loaded(popup, "Zoom");
    await at(popup, 1.25, "the popup");
    // A secret container's zoom is its own, and never written.
    const secret = await host
      .browser("wA")
      .openTab(`${base}/zoom?s`, { container: 1 });
    await seen("wA", secret);
    await loaded(secret, "Zoom");
    assert.equal(await dpr(secret), 1);
    host.zoom("wA", secret, "in");
    await at(secret, 1.1, "the secret tab");
    await seen("wA", a);
    assert.equal(
      await dpr(a),
      1.25,
      "the secret container's zoom leaves the full session's",
    );
    // `browser_zoom_reset`, as its keys over the page run it (the keys are
    // the binding table's, `commands.test.ts`), on the page with the keys,
    // and the wheel over the page zooms it, as a browser's do.
    a.contents.focus();
    assert.equal(host.command("wA", "browser_zoom_reset"), true);
    await at(a, 1, "A's tab after browser_zoom_reset");
    // A's other tab on the site, kept: its element is at 1, and so is its
    // page once it is seen.
    assert.equal(a2.zoom, 1, "A's other tab on the site");
    await seen("wA", a2);
    await at(a2, 1, "A's other tab on the site, seen");
    // The wheel reaches a page on screen only.
    host.browser("wA").activate(a.id);
    await showPage("wA", RECT);
    await waitFor("A's page on screen", () => inPlace(a));
    a.contents.sendInputEvent({
      type: "mouseWheel",
      x: 50,
      y: 50,
      deltaY: 120,
      wheelTicksY: 1,
      canScroll: true,
      modifiers: ["control"],
    });
    await waitFor("the wheel zoomed A's tab", async () => (await dpr(a)) > 1);
    const wheeled = a.zoom;
    assert.ok(wheeled > 1);
    await hidePage("wA");
    const kept = JSON.parse(
      readFileSync(join(userData, "browser.json"), "utf8"),
    );
    assert.deepEqual(
      kept.zoom,
      { wA: { "127.0.0.1": wheeled }, wB: { "127.0.0.1": 0.9 } },
      "per Workspace, per site, no secret container's",
    );
    host.zoom("wB", b, "reset");
    assert.equal(
      JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")).zoom.wB,
      undefined,
      "100 % is not kept",
    );

    // A restart: A's tabs come back at A's zoom, B's at 100 %.
    const keptA = host
      .browser("wA")
      .tabs()
      .filter((tab) => !tab.incognito).length;
    const restart = quitting();
    for (const tab of [
      ...host.browser("wA").tabs(),
      ...host.browser("wB").tabs(),
    ])
      tab.contents.close();
    await sleep(100);
    await restart();
    const second = hostOn(userData).host;
    const againA = second.browser("wA");
    // Each made again at once with its kept page and title, and nothing
    // loaded until it is shown (#389).
    assert.equal(againA.tabs().length, keptA);
    for (const tab of againA.tabs()) {
      assert.equal(tab.unloaded?.title, "Zoom", "listed as it was kept");
      assert.equal(tab.contents.getURL(), "", "nothing loaded in it");
    }
    // Shown, each loads its page: a tab's element first loads its own
    // empty page, and a script run in it is lost when the tab's page
    // replaces it.
    const onItsPage = (tab) =>
      tab.unloaded === undefined &&
      tab.contents.getTitle() === "Zoom" &&
      !tab.contents.isLoading();
    for (const tab of againA.tabs()) {
      await seen("wA", tab, second);
      await waitFor("A's page", () => onItsPage(tab));
      assert.ok(
        Math.abs((await first(tab)) - wheeled) < 1e-3,
        "A's restored tab starts at A's zoom",
      );
    }
    const againB = second.browser("wB");
    assert.equal(againB.tabs().length, 1);
    await seen("wB", againB.tabs()[0], second);
    await waitFor("B's page", () => onItsPage(againB.tabs()[0]));
    assert.equal(await first(againB.tabs()[0]), 1, "B's at 100 %");
    second.forget("wA");
    assert.equal(
      JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")).zoom?.wA,
      undefined,
      "a closed Workspace's zoom is not kept",
    );
    second.forget("wB");
    await hidePage("wA");
    await hidePage("wB");
  });

  await test("switching Workspaces swaps the browser in the page's place, each its own view", async () => {
    const { host } = hostOn(join(scratch, "swap"));
    await host.openLink("wA", `${base}/a`);
    await host.openLink("wB", `${base}/b`);
    const a = host.browser("wA").activeTab();
    const b = host.browser("wB").activeTab();
    await hidePage("wB");
    await showPage("wA", RECT);
    await waitFor("A's page in place", () => inPlace(a));
    assert.equal(await inPlace(b), false);
    assert.equal(host.browser("wA").pageShown()?.contents, a.contents);
    await hidePage("wA");
    await showPage("wB", RECT);
    await waitFor("B's page in place", () => inPlace(b));
    assert.equal(await inPlace(a), false);
    assert.equal(host.browser("wB").pageShown()?.contents, b.contents);
    // Each its own view, kept while unseen: swapping ended neither
    // (`tabViews.ts`).
    assert.notEqual(a.contents, b.contents);
    assert.equal(a.contents.isDestroyed(), false);
    assert.equal(await inDocument(a.contents.id), true);
    await hidePage("wB");
    host.forget("wA");
    host.forget("wB");
  });

  await test("closing a Workspace ends its tabs and their views, clears its secret containers, and leaves the other's", async () => {
    const { host } = hostOn(join(scratch, "close"));
    await host.openLink("wA", `${base}/a`);
    await host.openLink("wB", `${base}/b`);
    const a = host.browser("wA");
    const secret = await a.openTab(`${base}/s`, { container: 1 });
    await secret.contents.executeJavaScript(
      `localStorage.setItem("k", "v"); 1`,
    );
    const secretSession = secret.contents.session;
    const tabsA = [...a.tabs()].map((tab) => [tab, tab.contents.id]);
    host.forget("wA");
    for (const [tab, id] of tabsA) {
      await waitFor("its page ended", () => tab.contents.isDestroyed());
      assert.equal(await inDocument(id), false, "its view left the window");
    }
    await waitFor("the secret container cleared", async () => {
      const probe = new WebContentsView({
        webPreferences: { session: secretSession },
      });
      await probe.webContents.loadURL(`${base}/s`);
      const left = await probe.webContents.executeJavaScript(
        `localStorage.getItem("k")`,
      );
      probe.webContents.close();
      return left === null;
    });
    assert.equal(host.browser("wB").tabs().length, 1);
    assert.equal(host.browser("wB").activeTab().contents.isDestroyed(), false);
    host.forget("wB");
  });

  await test("a restart opens each Workspace's full-session tabs again in its own browser, in their order, the same one in front", async () => {
    const userData = join(scratch, "restart");
    const first = hostOn(userData).host;
    await first.openLink("wA", `${base}/a1`);
    await first.openLink("wA", `${base}/a2`);
    await first.openLink("wA", `${base}/a3`);
    const a = first.browser("wA");
    a.move(a.tabs()[2].id, 0); // a3 a1 a2
    a.activate(a.tabs()[1].id); // a1 in front
    await first.openLink("wB", `${base}/b1`);
    await first.browser("wB").openTab(`${base}/secret`, { container: 2 });
    // Each page loaded, so its title is the one kept.
    await waitFor("every page loaded", () =>
      [...a.tabs(), ...first.browser("wB").tabs()].every(
        (tab) => tab.contents.getTitle() !== "" && !tab.contents.isLoading(),
      ),
    );
    const kept = JSON.parse(
      readFileSync(join(userData, "browser.json"), "utf8"),
    );
    // Each tab's id is kept too: a pane of the tree names its tab by it;
    // and its title: the strip names it by it until it is loaded again.
    const idsA = a.tabs().map((tab) => tab.id);
    assert.deepEqual(kept.tabs.wA, {
      urls: [`${base}/a3`, `${base}/a1`, `${base}/a2`],
      ids: idsA,
      titles: a.tabs().map((tab) => tab.contents.getTitle()),
      front: 1,
    });
    assert.deepEqual(kept.tabs.wB, {
      urls: [`${base}/b1`],
      ids: [first.browser("wB").tabs()[0].id],
      titles: [first.browser("wB").tabs()[0].contents.getTitle()],
      front: -1,
    });
    // DevHub quits: tabs going with it are not closed by the person.
    const restart = quitting();
    for (const tab of [...a.tabs(), ...first.browser("wB").tabs()])
      tab.contents.close();
    await sleep(100);
    assert.deepEqual(
      JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")).tabs,
      kept.tabs,
      "quitting kept them as they were",
    );

    await restart();
    const second = hostOn(userData).host;
    const againA = second.browser("wA");
    // Every tab is there at once, with its kept page and title, and none
    // of them loaded until it is shown (#389).
    assert.deepEqual(
      againA.tabs().map((tab) => againA.shownPage(tab)),
      kept.tabs.wA.urls.map((url, index) => ({
        url,
        title: kept.tabs.wA.titles[index],
      })),
    );
    assert.deepEqual(
      againA.tabs().map((tab) => tab.id),
      idsA,
      "each tab under its own id again",
    );
    assert.ok(
      againA
        .tabs()
        .every(
          (tab) => tab.unloaded !== undefined && tab.contents.getURL() === "",
        ),
      "none loaded",
    );
    assert.equal(againA.activeTab(), againA.tabs()[1]);
    // Shown, the tab in front loads its page; the others stay unloaded.
    await showPage("wA", RECT);
    await loaded(againA.activeTab(), "/a1");
    assert.equal(againA.activeTab().contents.getURL(), `${base}/a1`);
    assert.ok(
      [againA.tabs()[0], againA.tabs()[2]].every(
        (tab) => tab.unloaded !== undefined,
      ),
      "a tab not shown is not loaded",
    );
    await hidePage("wA");
    const againB = second.browser("wB");
    assert.deepEqual(
      againB.tabs().map((tab) => againB.shownPage(tab).url),
      [`${base}/b1`],
      "B's own tab, and no secret container's",
    );
    second.forget("wA");
    const after = JSON.parse(
      readFileSync(join(userData, "browser.json"), "utf8"),
    );
    assert.equal(
      after.tabs.wA,
      undefined,
      "a closed Workspace's tabs are not kept",
    );
    assert.deepEqual(after.tabs.wB.urls, [`${base}/b1`]);
    second.forget("wB");
  });

  await test("a link clicked before a Workspace's browser is made opens at once, in front, its tab after the kept ones, which stay unloaded; a link to a kept tab's page is that tab, loaded (#217, #296, #389)", async () => {
    const userData = join(scratch, "link-at-restore");
    const first = hostOn(userData).host;
    // Kept tabs on a slow server: each commits 700 ms after it is asked for.
    await first.openLink("wA", `${base}/late-k1`);
    await first.openLink("wA", `${base}/late-k2`);
    await first.openLink("wA", `${base}/late-k3`);
    const a = first.browser("wA");
    a.activate(a.tabs()[0].id); // k1 in front
    await first.openLink("wB", `${base}/m1`);
    await first.openLink("wB", `${base}/m2`); // m2 in front
    const idsB = first
      .browser("wB")
      .tabs()
      .map((tab) => tab.id);
    const restart = quitting();
    for (const tab of [...a.tabs(), ...first.browser("wB").tabs()])
      tab.contents.close();
    await sleep(100);
    await restart();

    // No pane shows the browser, so nothing has made it: the link does
    // (a link from the Orchestrator's screen). It is not held behind the
    // kept tabs' pages, 2.1 s of them one after another.
    const second = hostOn(userData).host;
    const clickedAt = Date.now();
    await second.openLink("wA", `${base}/clicked`);
    const took = Date.now() - clickedAt;
    assert.ok(took < 1400, `the link's tab is there in ${String(took)} ms`);
    const againA = second.browser("wA");
    // In front with the address it loads, before its page commits (#330).
    assert.equal(
      againA.shownPage(againA.activeTab()).url,
      `${base}/clicked`,
      "the link's tab is in front",
    );
    const urls = (browser) =>
      browser.tabs().map((tab) => browser.shownPage(tab).url);
    assert.equal(againA.tabs().length, 4, "the kept tabs are there at once");
    assert.deepEqual(
      urls(againA),
      [
        `${base}/late-k1`,
        `${base}/late-k2`,
        `${base}/late-k3`,
        `${base}/clicked`,
      ],
      "the kept tabs in their order, the link's after them",
    );
    assert.equal(second.frontTab("wA"), againA.tabs()[3].id);
    // And stays there: the tab in front when DevHub last ran does not take it.
    await sleep(500);
    assert.equal(againA.activeTab().contents.getURL(), `${base}/clicked`);
    assert.equal(againA.tabs().length, 4);
    assert.ok(
      againA
        .tabs()
        .slice(0, 3)
        .every((tab) => tab.unloaded !== undefined),
      "no kept tab loaded",
    );

    // A link to a page one of the kept tabs shows: that tab, brought
    // forward, under the id it had — not a second tab of the same page.
    await second.openLink("wB", `${base}/m1`);
    const againB = second.browser("wB");
    assert.deepEqual(urls(againB), [`${base}/m1`, `${base}/m2`]);
    assert.deepEqual(
      againB.tabs().map((tab) => tab.id),
      idsB,
    );
    assert.equal(againB.activeTab(), againB.tabs()[0]);
    // The link loads its tab's page; the other kept tab stays unloaded.
    await waitFor(
      "the kept tab the link names loaded",
      () => againB.activeTab().contents.getURL() === `${base}/m1`,
    );
    await sleep(500);
    assert.equal(againB.activeTab().contents.getURL(), `${base}/m1`);
    assert.notEqual(againB.tabs()[1].unloaded, undefined);
    second.forget("wA");
    second.forget("wB");
  });

  await test("Back and Forward, the toolbar's and the keys', walk the history of the tab in front (#216)", async () => {
    const userData = join(scratch, "back");
    const { host } = hostOn(userData);
    await host.openLink("wA", `${base}/h1`);
    const browser = host.browser("wA");
    const tab = browser.activeTab();
    const at = (path) =>
      waitFor(`the tab at ${path}`, () => {
        const one = host.chrome("wA").tabs.find((each) => each.id === tab.id);
        return one?.url === `${base}${path}` && !one.loading && one;
      }).catch((error) => {
        const history = tab.contents.navigationHistory;
        throw new Error(
          `${error.message}: its tab is ${JSON.stringify(host.chrome("wA").tabs.find((each) => each.id === tab.id))}, its history ${JSON.stringify(history.getAllEntries().map((one) => one.url))} at ${String(history.getActiveIndex())}`,
        );
      });
    assert.equal((await at("/h1")).canGoBack, false, "a new tab has no Back");
    // An address typed, then a link followed in the page.
    await host.act("wA", { kind: "navigate", url: `${base}/links` });
    assert.equal((await at("/links")).canGoBack, true);
    // Pressed as the person presses it: a page that moves on with no press
    // of theirs is one Chromium's Back steps over.
    await showPage("wA", RECT);
    await sleep(300);
    for (const type of ["mouseMove", "mouseDown", "mouseUp"])
      tab.contents.sendInputEvent({
        type,
        x: 150,
        y: 120,
        button: "left",
        clickCount: 1,
      });
    assert.equal((await at("/linked")).canGoBack, true);
    // `browser_back` / `browser_forward`: the toolbar's buttons and the
    // keys over the page run them (their keys are the binding table's,
    // `keyboardInput.test.ts`).
    assert.equal(host.command("wA", "browser_back"), true);
    const back = await at("/links");
    assert.equal(back.canGoBack, true);
    assert.equal(back.canGoForward, true);
    host.command("wA", "browser_back");
    assert.equal((await at("/h1")).canGoBack, false);
    host.command("wA", "browser_forward");
    await at("/links");
    // The mouse's side buttons over the page, at the release: pressed on
    // the page's own view, as the window's system hands a press over a
    // view to it (`sendInputEvent` has no such button; no Agent has the
    // page, so its debugger is free).
    const windowInput = tab.contents.debugger;
    windowInput.attach("1.3");
    const side = async (button) => {
      // The page the person presses over is the one they see: each press
      // here follows a navigation, and is routed by that page's own frame.
      await presented(undefined, tab.contents);
      for (const type of ["mousePressed", "mouseReleased"])
        await windowInput.sendCommand("Input.dispatchMouseEvent", {
          type,
          x: 400,
          y: 300,
          button,
          clickCount: 1,
        });
    };
    await side("back");
    await at("/h1");
    // Nowhere further back: the tab stays, by every way of asking.
    await side("back");
    host.history("wA", "back");
    host.command("wA", "browser_back");
    await sleep(300);
    await at("/h1");
    await side("forward");
    await at("/links");
    windowInput.detach();
    // The window's own asking (the trackpad's swipe, the key in the
    // pane's chrome): the tab in front.
    host.history("wA", "back");
    await at("/h1");
    host.history("wA", "forward");
    await at("/links");

    // A blank tab's first page takes the blank one's place: no Back to it.
    assert.equal(host.command("wA", "browser_new_tab"), true);
    // The command opens it and answers at once: the tab is in front, its
    // blank page on its way.
    const blank = await waitFor("the new tab in front, blank", () => {
      const one = browser.activeTab();
      return one !== tab && one.contents.getURL() === "about:blank" && one;
    });
    assert.notEqual(blank, tab);
    await host.act("wA", { kind: "navigate", url: `${base}/n1` });
    const fresh = await waitFor("the new tab at /n1", () => {
      const one = host.chrome("wA").tabs.find((each) => each.id === blank.id);
      return one?.url === `${base}/n1` && !one.loading && one;
    });
    assert.equal(fresh.canGoBack, false, "the blank page is not behind it");
    assert.deepEqual(
      blank.contents.navigationHistory.getAllEntries().map((one) => one.url),
      [`${base}/n1`],
    );
    await hidePage("wA");
    host.forget("wA");
  });

  await test("an Agent never brings DevHub forward: every road, with another window focused, and the page still behaves as the focused one", async () => {
    // The person is in another app: here another window, focused. Measured
    // on this Electron under Xvfb (no window manager), these did take the
    // focus from it: `webContents.focus()` and CDP `Page.bringToFront` (and
    // a child window's `showInactive` is `orderFrontRegardless` on macOS,
    // by Electron's source) — so each road is driven here and the other
    // window must keep the focus throughout.
    const other = new BrowserWindow({ width: 300, height: 300, x: 950, y: 0 });
    await other.loadURL("data:text/html,<title>Another app</title>");
    other.focus();
    await waitFor("the other window has the focus", () => other.isFocused());
    assert.equal(ui.isFocused(), false, "DevHub's window is in the background");

    // Every call that can raise a window, recorded while the other window
    // has the focus: on the prototype that defines it, so the compiled
    // modules' calls are heard too.
    const raised = [];
    const restore = [];
    const wrap = (instance, names, what) => {
      for (const name of names) {
        let owner = instance;
        while (owner !== null && !Object.hasOwn(owner, name))
          owner = Object.getPrototypeOf(owner);
        assert.ok(owner, `${what}.${name} is defined somewhere`);
        const original = owner[name];
        owner[name] = function (...args) {
          // The other app's own focus is not DevHub's.
          if (this !== other && other.isFocused())
            raised.push(`${what}.${name}`);
          return original.apply(this, args);
        };
        restore.push(() => {
          owner[name] = original;
        });
      }
    };
    wrap(ui, ["show", "showInactive", "focus", "moveTop"], "window");
    wrap(ui.webContents, ["focus"], "webContents");
    wrap(app, ["focus"], "app");
    const own = workspaceBrowser(audit);
    const ownAgent = agentOf(own);
    const agent = ownAgent.driver;
    const ownEndpoint = new CdpEndpoint({
      browserFor: (agentId) => (agentId === "a9" ? ownAgent.view : undefined),
      version: {
        product: `Chrome/${process.versions.chrome}`,
        jsVersion: process.versions.v8,
      },
    });
    const still = async (step) => {
      await sleep(200);
      assert.equal(
        other.isFocused(),
        true,
        `${step}: the other window keeps the focus`,
      );
      assert.equal(ui.isFocused(), false, `${step}: DevHub stays behind`);
    };
    try {
      // The recorder hears a raise: one made on purpose, then undone.
      ui.focus();
      assert.deepEqual(raised, ["window.focus"], "the recorder hears a raise");
      raised.length = 0;
      other.focus();
      await waitFor("the other window has the focus again", () =>
        other.isFocused(),
      );

      await showPage(own.workspaceId, { x: 0, y: 0, width: 800, height: 600 });
      await run(agent, ["navigate", `${base}/cursor`]);
      await still("navigate");
      const snap = (await run(agent, ["snapshot"])).message;
      await run(agent, ["click", "--ref", refOf(snap, "button", "Go")]);
      await sleep(150);
      assert.equal(own.cursor.current().shown, true, "the cursor is drawn");
      // Drawn by DevHub's document, which raises no window to draw it.
      await waitFor("the document draws the cursor", () =>
        ui.webContents.executeJavaScript(
          `!!document.querySelector('[data-workspace="${own.workspaceId}"] .browser-agent-cursor')`,
        ),
      );
      await still("click, the cursor shown");
      await run(agent, [
        "type",
        "--ref",
        refOf(snap, "textbox", "Name"),
        "--text",
        "hi",
      ]);
      await still("type");
      await run(agent, ["tabs", "new", `${base}/frames`]);
      await still("tabs new");
      await run(agent, ["tabs", "select", "0"]);
      await still("tabs select");
      await run(
        agent,
        ["run", "-"],
        `const t = await browser.newTab(); await t.goto(${JSON.stringify(base)} + "/later"); await t.bringToFront(); return 1;`,
      );
      await still("a script's bringToFront");

      const client = await cdp(await ownEndpoint.endpointFor("a9"));
      try {
        await client.send("Target.setAutoAttach", {
          autoAttach: true,
          flatten: true,
          waitForDebuggerOnStart: false,
        });
        await sleep(200);
        const sessions = client.events
          .filter((one) => one.method === "Target.attachedToTarget")
          .map((one) => one.params);
        const frames = sessions.find((one) =>
          one.targetInfo.url.endsWith("/frames"),
        );
        assert.ok(frames, "the frames tab is attached");
        const brought = await client.send(
          "Page.bringToFront",
          {},
          frames.sessionId,
        );
        assert.equal(brought.error, undefined, JSON.stringify(brought.error));
        await still("CDP Page.bringToFront");
        assert.equal(
          own.activeTab().contents.getURL(),
          `${base}/frames`,
          "it is DevHub's tab in front",
        );
        await client.send("Target.activateTarget", {
          targetId: sessions[0].targetInfo.targetId,
        });
        await still("CDP Target.activateTarget");
        // A tab no road but this raw client has touched: no CLI driver's log
        // turned focus emulation on for it.
        const created = await client.send("Target.createTarget", {
          url: `${base}/frames?raw`,
        });
        await still("CDP Target.createTarget");
        await waitFor("the new tab is attached", () =>
          client.events.some(
            (one) =>
              one.method === "Target.attachedToTarget" &&
              one.params.targetInfo.targetId === created.result.targetId,
          ),
        );
        const raw = client.events.find(
          (one) =>
            one.method === "Target.attachedToTarget" &&
            one.params.targetInfo.targetId === created.result.targetId,
        ).params.sessionId;
        // The page itself asks: `window.focus()`, a popup.
        await own.activeTab().contents.executeJavaScript("window.focus(); 1");
        await still("the page's window.focus()");
        await own
          .activeTab()
          .contents.executeJavaScript(`window.open("/later"); 1`, true);
        await still("a popup");

        // In the page: focused, visible, its frames running — over a raw
        // client, which turns on no focus emulation of its own.
        const evaluate = async (expression) =>
          (
            await client.send(
              "Runtime.evaluate",
              { expression, returnByValue: true },
              raw,
            )
          ).result.result.value;
        await waitFor(
          "the raw tab's page is there",
          async () =>
            (await evaluate("document.getElementById('n') !== null")) === true,
        );
        assert.equal(
          await evaluate("document.hasFocus()"),
          true,
          "document.hasFocus()",
        );
        assert.equal(await evaluate("document.visibilityState"), "visible");
        // Running, not a rate: a page held back stops its frames outright
        // (a hidden page draws none, and Chromium's background throttling
        // none either), while a page starved of CPU (a loaded machine, a
        // software compositor) draws slowly but draws. So: ten frames, given
        // the time a loaded machine takes, never a count in a half second.
        const frame = async () =>
          Number(await evaluate("document.getElementById('n').textContent"));
        const before = await frame();
        let after = before;
        await waitFor("ten frames drawn", async () => {
          after = await frame();
          return after >= before + 10;
        }).catch((error) => {
          throw new Error(
            `${error.message}: requestAnimationFrame ran ${String(before)} → ${String(after)}`,
          );
        });
        await still("reading the page");
      } finally {
        client.close();
      }
      assert.deepEqual(
        raised,
        [],
        "nothing raised a window while another had the focus",
      );

      // The person comes to DevHub: the cursor is there, drawn over the page.
      ui.focus();
      await waitFor("DevHub's window has the focus", () => ui.isFocused());
      await run(agent, ["tabs", "select", "0"]);
      const again = (await run(agent, ["snapshot"])).message;
      await run(agent, ["click", "--ref", refOf(again, "button", "Go")]);
      await waitFor("the cursor drawn over the page in front", () =>
        ui.webContents.executeJavaScript(
          `!!document.querySelector('[data-workspace="${own.workspaceId}"] .browser-agent-cursor')`,
        ),
      );
      assert.equal(own.cursor.current().shown, true);
    } finally {
      for (const undo of restore) undo();
      ownEndpoint.close();
      for (const tab of own.tabs()) own.closeTab(tab.id);
      agent.dispose();
      other.destroy();
      await hidePage(own.workspaceId);
    }
  });

  /** `promise`, or a failure naming `what` after `ms`. */
  const within = (ms, promise, what) =>
    Promise.race([
      promise,
      sleep(ms).then(() => {
        throw new Error(`never: ${what}`);
      }),
    ]);

  await test("the page rules: a tab's page has DevHub's preferences and the document makes none (c); a tab's keys reach the chord router (d); what DevHub does to a tab it does to its guest (e)", async () => {
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, RECT);
    const tab = await shown.openTab(`${base}/text`);
    await loaded(tab, "Text");
    // (c) A tab's page has DevHub's preferences.
    const preferences = tab.contents.getLastWebPreferences();
    assert.equal(preferences.sandbox, true);
    assert.equal(preferences.contextIsolation, true);
    assert.equal(preferences.nodeIntegration, false);
    assert.equal(preferences.webviewTag, false);
    assert.equal(
      await tab.contents.executeJavaScript("typeof require"),
      "undefined",
    );
    // And the document cannot make a page of its own: it has no webview
    // (an element so named is a plain HTMLElement, never Electron's).
    assert.equal(ui.webContents.getLastWebPreferences().webviewTag, false);
    assert.equal(
      await ui.webContents.executeJavaScript(
        `customElements.get("webview") === undefined && document.createElement("webview").constructor === HTMLElement`,
      ),
      true,
    );
    // (d) A key in the page goes to the chord router.
    keysHeard.length = 0;
    tab.contents.focus();
    tab.contents.sendInputEvent({
      type: "keyDown",
      keyCode: "k",
      modifiers: ["control"],
    });
    tab.contents.sendInputEvent({
      type: "keyUp",
      keyCode: "k",
      modifiers: ["control"],
    });
    await waitFor("the chord router heard the key", () =>
      keysHeard.some(
        (one) => one.tab === tab.id && one.key === "k" && one.control,
      ),
    );
    // (e) Find, a picture, the context menu, a download, audio and the
    // developer tools, each on the guest.
    const found = new Promise((resolve) =>
      tab.contents.once("found-in-page", (_event, result) => resolve(result)),
    );
    tab.contents.findInPage("needle");
    assert.ok(
      (await within(5000, found, "found-in-page")).matches >= 1,
      "find in the page",
    );
    tab.contents.stopFindInPage("clearSelection");
    const picture = await tab.contents.capturePage();
    assert.equal(picture.isEmpty(), false, "a picture of the page");
    const menu = new Promise((resolve) =>
      tab.contents.once("context-menu", (_event, params) => resolve(params)),
    );
    for (const type of ["mouseDown", "mouseUp"])
      tab.contents.sendInputEvent({
        type,
        x: 20,
        y: 20,
        button: "right",
        clickCount: 1,
      });
    assert.equal(
      typeof (await within(5000, menu, "context-menu")).x,
      "number",
      "the page's context menu",
    );
    const download = new Promise((resolve) =>
      tab.contents.session.once("will-download", (_event, item, from) => {
        item.cancel();
        resolve(from);
      }),
    );
    tab.contents.downloadURL(`${base}/text`);
    assert.equal(
      await within(5000, download, "will-download"),
      tab.contents,
      "a download, from the guest",
    );
    tab.contents.setAudioMuted(true);
    assert.equal(tab.contents.isAudioMuted(), true, "its audio");
    tab.contents.setAudioMuted(false);
    const opened = new Promise((resolve) =>
      tab.contents.once("devtools-opened", resolve),
    );
    tab.contents.openDevTools({ mode: "detach" });
    await within(10000, opened, "devtools-opened");
    assert.equal(tab.contents.isDevToolsOpened(), true, "its developer tools");
    // Gone before the next test: its window is over the screen's corner.
    const closed = new Promise((resolve) =>
      tab.contents.once("devtools-closed", resolve),
    );
    tab.contents.closeDevTools();
    await within(10000, closed, "devtools-closed");
    shown.closeTab(tab.id);
    await hidePage(shown.workspaceId);
    shown.dispose();
  });

  await test("a menu drawn over a page takes the clicks on it: the page is a still while it is up, and live again, hearing clicks, once it goes", async () => {
    // The person clicks in DevHub's window, in front (an earlier test's
    // window may have been over it: there is no window manager to raise it).
    ui.moveTop();
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, RECT);
    const tab = await shown.openTab(`${base}/comments`);
    await waitFor("the page on screen", () => inPlace(tab));
    await waitFor("the page listening", () =>
      tab.contents.executeJavaScript("!!window.heard"),
    );
    // A menu of DevHub's (a float, drawn in the float layer:
    // `window/floats.ts`), drawn over the page's Save button (at 100, 120
    // in the page, the page at RECT).
    await ui.webContents.executeJavaScript(`(() => {
      const menu = document.createElement("div");
      menu.id = "over-the-page";
      menu.className = "smart-buttons-menu";
      menu.style.cssText = "position:fixed;left:100px;top:160px;width:140px;height:40px;z-index:1000;background:#fff";
      menu.setAttribute("elementtiming", "menu");
      menu.textContent = "A menu";
      window.menuClicks = 0;
      menu.addEventListener("click", () => window.menuClicks++);
      document.getElementById("floats").append(menu);
    })()`);
    // A native view hides what the document draws: the page is its still,
    // and its view is not seen, while the menu is up.
    await waitFor(
      "the page's view hidden under its still",
      async () => (await webviewOf(tab.contents.id))?.seen === false,
    );
    // On screen before the person clicks it, as anything they click is.
    await presented("#over-the-page");
    // A real pointer, through X, where there is one.
    const { execFileSync } = require("node:child_process");
    const press = (x, y) => {
      if (process.platform !== "linux") {
        for (const type of ["mouseDown", "mouseUp"])
          ui.webContents.sendInputEvent({
            type,
            x,
            y,
            button: "left",
            clickCount: 1,
          });
        return;
      }
      const content = ui.getContentBounds();
      execFileSync("xdotool", [
        "mousemove",
        "--sync",
        String(content.x + x),
        String(content.y + y),
      ]);
      execFileSync("xdotool", ["click", "1"]);
    };
    try {
      press(170, 180);
      await waitFor("the menu heard its click", () =>
        ui.webContents.executeJavaScript("window.menuClicks === 1"),
      );
      assert.equal(
        await tab.contents.executeJavaScript("window.heard.clicks"),
        0,
        "the page under the menu heard nothing",
      );
      // The menu gone, the page is live again, and a click is its own:
      // where a real pointer can say so.
      await ui.webContents.executeJavaScript(
        `document.getElementById("over-the-page").remove()`,
      );
      await waitFor("the page live again", () => inPlace(tab));
      if (process.platform === "linux") {
        await presented(undefined, tab.contents);
        press(400, 440);
        await waitFor(
          "the page heard the click",
          async () =>
            (await tab.contents.executeJavaScript("window.heard.clicks")) > 0,
        );
        assert.equal(
          await ui.webContents.executeJavaScript("window.menuClicks"),
          1,
        );
      }
    } finally {
      await ui.webContents.executeJavaScript(
        `document.getElementById("over-the-page")?.remove()`,
      );
      shown.closeTab(tab.id);
      await hidePage(shown.workspaceId);
      shown.dispose();
    }
  });

  await test("a tree's seam dragged across a page and back across a conversation: it follows the pointer the whole way, and neither the page nor the conversation hears the drag", async () => {
    if (process.platform !== "linux") return;
    // A conversation's pane left of the seam, a browser's pane right of it,
    // as a Workspace's tree lays them.
    const PAGE = { x: 300, y: 40, width: 500, height: 560 };
    const split = {
      x: 0,
      y: PAGE.y,
      width: PAGE.x + PAGE.width,
      height: PAGE.height,
    };
    const seam = {
      path: [],
      index: 0,
      axis: "row",
      line: { x: PAGE.x - 1, y: PAGE.y, width: 1, height: PAGE.height },
      split,
      shares: [(PAGE.x - 1) / split.width, 1 - (PAGE.x - 1) / split.width],
    };
    ui.moveTop();
    const { execFileSync } = require("node:child_process");
    const content = ui.getContentBounds();
    const to = (x) =>
      execFileSync("xdotool", [
        "mousemove",
        "--sync",
        String(content.x + x),
        String(content.y + PAGE.y + 280),
      ]);
    // The pointer rests over the conversation, not over where the page
    // comes: a page that draws under a resting pointer is sent a move.
    to(150);
    const shown = workspaceBrowser(audit);
    await showPage(shown.workspaceId, PAGE);
    const tab = await shown.openTab(`${base}/comments`);
    await waitFor("the page on screen", async () => {
      const laid = await webviewOf(tab.contents.id);
      return laid !== null && laid.seen && sameRect(laid.rect, PAGE);
    });
    await tab.contents.executeJavaScript(`(() => {
      window.pointer = { move: 0, down: 0, up: 0 };
      // Where and when each move it hears is, should one reach it.
      window.heard = [];
      addEventListener("pointermove", (event) => {
        window.pointer.move++;
        window.heard.push({ x: event.clientX, buttons: event.buttons, at: Math.round(event.timeStamp) });
      }, true);
      addEventListener("pointerdown", () => window.pointer.down++, true);
      addEventListener("pointerup", () => window.pointer.up++, true);
    })()`);
    await ui.webContents.executeJavaScript(
      `window.testSeam(${JSON.stringify(seam)}); 1`,
    );
    await presented();
    /** The pointer on the divider, and the divider lit under it on the screen. */
    const onDivider = async () => {
      to(seam.line.x);
      await waitFor("the seam under the pointer", () =>
        ui.webContents.executeJavaScript(
          `document.querySelector(".pane-border").matches(":hover")`,
        ),
      );
      await presented();
    };
    // The conversation's share, where the pointer is.
    const shareAt = (x) => (x - split.x) / split.width;
    try {
      // On the divider, drawn under the pointer, before the press: a person
      // presses what they see lit (and a page is out of reach from then on).
      await onDivider();
      execFileSync("xdotool", ["mousedown", "1"]);
      // Over the page, deep into it, and back over the conversation.
      const path = [340, 400, 500, 600, 500, 300, 220, 150];
      for (const x of path) {
        to(x);
        await sleep(40);
      }
      execFileSync("xdotool", ["mouseup", "1"]);
      await waitFor(
        "the drag committed",
        async () =>
          (await ui.webContents.executeJavaScript(
            "window.seamMoves.commits.length",
          )) === 1,
      );
      const moves = await ui.webContents.executeJavaScript("window.seamMoves");
      // It followed the pointer over the page: its farthest point there.
      const farthest = Math.max(...moves.previews);
      assert.ok(
        Math.abs(farthest - shareAt(600)) < 0.01,
        `over the page it reached ${String(farthest)}, not ${String(shareAt(600))}`,
      );
      // And back over the conversation, where it was let go.
      assert.ok(
        Math.abs(moves.commits[0] - shareAt(150)) < 0.01,
        `let go at ${String(moves.commits[0])}, not ${String(shareAt(150))}`,
      );
      assert.deepEqual(
        await tab.contents.executeJavaScript("window.pointer"),
        { move: 0, down: 0, up: 0 },
        `the page heard nothing of the drag (it heard ${JSON.stringify(await tab.contents.executeJavaScript("window.heard"))})`,
      );
      assert.equal(
        await ui.webContents.executeJavaScript("getSelection().toString()"),
        "",
        "nothing of the conversation was selected",
      );
      // The same drag with the document held from the press handler's
      // return — before React commits the drag (the shield's class), and
      // again after it, before a frame is drawn: the press's pointer
      // capture, set in that handler, is what keeps the page out of it, so
      // a busy document lets nothing through. Its moves arrive coalesced
      // once it is free, so only where it was let go is asked.
      for (const [at, hold] of [
        ["before the commit", "queueMicrotask"],
        ["before a frame", "setTimeout"],
      ]) {
        const before = await ui.webContents.executeJavaScript(
          "window.seamMoves.commits.length",
        );
        await ui.webContents.executeJavaScript(
          `document.addEventListener("pointerdown", () => ${hold}(() => { const until = performance.now() + 500; while (performance.now() < until); }), { once: true, capture: true }); 1`,
        );
        await onDivider();
        execFileSync("xdotool", ["mousedown", "1"]);
        for (const x of path) to(x);
        execFileSync("xdotool", ["mouseup", "1"]);
        await waitFor(
          `the drag held ${at} committed`,
          async () =>
            (await ui.webContents.executeJavaScript(
              "window.seamMoves.commits.length",
            )) ===
            before + 1,
        );
        const held = await ui.webContents.executeJavaScript("window.seamMoves");
        assert.ok(
          Math.abs(held.commits.at(-1) - shareAt(150)) < 0.01,
          `held ${at}, let go at ${String(held.commits.at(-1))}`,
        );
        assert.deepEqual(
          await tab.contents.executeJavaScript("window.pointer"),
          { move: 0, down: 0, up: 0 },
          `held ${at}, the page heard nothing of the drag (it heard ${JSON.stringify(await tab.contents.executeJavaScript("window.heard"))})`,
        );
      }
    } finally {
      await ui.webContents.executeJavaScript("window.testSeam(null); 1");
      shown.closeTab(tab.id);
      await hidePage(shown.workspaceId);
      shown.dispose();
    }
  });

  await test("a page's dialogs are DevHub's questions, never a native box: the Agent is told and answers, or the person does; other verbs wait; each is logged", async () => {
    const browser = workspaceBrowser(audit);
    const { driver } = agentOf(browser);
    await run(driver, ["navigate", `${base}/dialogs`]);
    await run(driver, ["wait-for", "--load"]);
    const page = (await run(driver, ["snapshot"])).message;
    const tab = browser.tabs()[0];
    // A confirm: the click's answer is the dialog, the page waits on it.
    const clicked = await run(driver, [
      "click",
      "--ref",
      refOf(page, "button", "Confirm"),
    ]);
    assert.match(
      clicked.message,
      /\[ダイアログ\].*確認ダイアログ \(confirm\).*"Delete it\?"/u,
    );
    assert.equal(dialogAsks.at(-1).dialog.type, "confirm");
    assert.equal(dialogAsks.at(-1).dialog.agentId, "a1");
    await assert.rejects(
      run(driver, ["snapshot"]),
      /ダイアログの答えを待って/u,
    );
    const answered = await run(driver, ["handle-dialog", "--dismiss"]);
    assert.match(answered.message, /キャンセルで答えた/u);
    assert.equal(dialogAsks.at(-1).withdrawn, true);
    assert.equal(await tab.contents.executeJavaScript("window.said"), false);
    // A prompt answered with text: Electron's own throws "prompt() is not
    // supported." in a page's main frame; the tab preload gives it back.
    assert.equal(
      await tab.contents.executeJavaScript(
        "try { prompt.toString().includes('not supported') } catch (e) { String(e) }",
      ),
      false,
    );
    await run(driver, ["click", "--ref", refOf(page, "button", "Prompt")]);
    assert.equal(dialogAsks.at(-1).dialog.type, "prompt");
    assert.equal(dialogAsks.at(-1).dialog.message, "Name?");
    assert.equal(dialogAsks.at(-1).dialog.defaultText, "alice");
    await run(driver, ["handle-dialog", "--accept", "--prompt-text", "bob"]);
    assert.equal(await tab.contents.executeJavaScript("window.typed"), "bob");
    // An alert answered by the person in the pane.
    await run(driver, ["click", "--ref", refOf(page, "button", "Alert")]);
    dialogAsks.at(-1).answer(true, undefined);
    await waitFor("the alert answered", () =>
      tab.contents.executeJavaScript("window.alerted === true"),
    );
    assert.equal(browser.dialog(tab), undefined);
    const log = audit.lines("a1").map((one) => one.action);
    assert.ok(log.includes("dialog"));
    assert.ok(log.includes("handle-dialog"));
    const typed = audit
      .lines("a1")
      .find((one) => one.action === "handle-dialog" && one.textLength === 3);
    assert.ok(typed, "the prompt's answer is logged by its length only");
    assert.ok(!JSON.stringify(audit.lines("a1")).includes('"bob"'));
    // The page's prompt adds nothing to its globals, and gives the page no
    // way to DevHub: it is a function of two strings, and only that.
    assert.equal(
      await tab.contents.executeJavaScript(
        "['ipcRenderer','devhubPromptHandover','require','process'].filter((one) => one in window).join(',')",
      ),
      "",
    );
    // A prompt as the page's first script runs: asked, and answered.
    const asksBefore = dialogAsks.length;
    void tab.contents.loadURL(`${base}/dialogs-early`).catch(() => undefined);
    await waitFor(
      "the early prompt asked",
      () =>
        dialogAsks.length > asksBefore &&
        dialogAsks.at(-1).dialog.message === "Early?",
    );
    dialogAsks.at(-1).answer(true, "dave");
    await waitFor(
      "the early prompt answered",
      async () =>
        (await tab.contents.executeJavaScript("window.early")) === "dave",
    );
    // A page under a strict policy (no eval, no inline script but its
    // own, Trusted Types): the same prompt.
    const strictBefore = dialogAsks.length;
    void tab.contents.loadURL(`${base}/dialogs-strict`).catch(() => undefined);
    await waitFor(
      "the strict page's prompt asked",
      () =>
        dialogAsks.length > strictBefore &&
        dialogAsks.at(-1).dialog.message === "Strict?",
    );
    dialogAsks.at(-1).answer(true, "frank");
    await waitFor(
      "the strict page's prompt answered",
      async () =>
        (await tab.contents.executeJavaScript("window.strict")) === "frank",
    );
    // A popup with features (a window of its own) and a link to a new tab:
    // each page's prompt, from its first script, is asked and answered.
    await run(driver, ["navigate", `${base}/dialogs`]);
    await run(driver, ["wait-for", "--load"]);
    for (const [how, open] of [
      [
        "a popup's window",
        "window.w = window.open('/dialogs-early', 'dialogs-popup', 'width=300,height=300'); 1",
      ],
      [
        "a new tab",
        "const a = document.createElement('a'); a.href = '/dialogs-early'; a.target = '_blank'; document.body.append(a); a.click(); 1",
      ],
    ]) {
      const before = dialogAsks.length;
      const tabsBefore = new Set(browser.tabs().map((one) => one.id));
      await tab.contents.executeJavaScript(open, true);
      await waitFor(
        `${how}'s prompt asked`,
        () =>
          dialogAsks.length > before &&
          dialogAsks.at(-1).dialog.message === "Early?",
      );
      assert.equal(dialogAsks.length, before + 1, `${how}: asked once`);
      const opened = browser.tabs().find((one) => !tabsBefore.has(one.id));
      assert.ok(opened, `${how} is a tab of the browser`);
      assert.equal(dialogAsks.at(-1).tab, opened.id);
      dialogAsks.at(-1).answer(true, "gina");
      await waitFor(
        `${how}'s prompt answered`,
        async () =>
          (await opened.contents.executeJavaScript("window.early")) === "gina",
      );
      browser.closeTab(opened.id);
    }
    // A cross-origin frame's prompt: Chromium's own there, the same question,
    // of the frame's site.
    await run(driver, ["navigate", `${base}/dialogs-frame`]);
    await run(driver, ["wait-for", "--load"]);
    const frame = await waitFor("the frame loaded", () =>
      tab.contents.mainFrame.frames.find((one) => one.url.endsWith("/dialogs")),
    );
    const framed = frame.executeJavaScript("prompt('Frame?', 'x')");
    await waitFor(
      "the frame's prompt asked",
      () => dialogAsks.at(-1).dialog.message === "Frame?",
    );
    assert.equal(dialogAsks.at(-1).dialog.type, "prompt");
    assert.equal(dialogAsks.at(-1).dialog.defaultText, "x");
    assert.match(dialogAsks.at(-1).dialog.site, /^http:\/\/localhost:/u);
    dialogAsks.at(-1).answer(true, "carol");
    assert.equal(await framed, "carol");
    browser.closeTab(tab.id);
    driver.dispose();
  });

  await test("the document raised no failure of its own", async () => {
    assert.deepEqual(failures, []);
  });

  endpoint.close();
  ui.destroy();
  console.log(failed === 0 ? "# all passed" : `# ${String(failed)} failed`);
  app.exit(failed === 0 ? 0 : 1);
}
