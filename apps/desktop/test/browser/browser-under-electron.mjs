/**
 * DevHub's browser on a real page, in DevHub's own Electron: what vitest
 * cannot hold because it needs a `WebContentsView`, its debugger and
 * Playwright (`docs/browser.md`).
 *
 * - The three attacks measured on a page's own debugger — listing DevHub's
 *   windows and attaching to one, evaluating in it, `Browser.close` — are
 *   refused through both roads: the CLI's driver and the CDP endpoint.
 * - The endpoint is 127.0.0.1 with a token, and refuses a page's
 *   (`Origin`-bearing) connection.
 * - A tab that is not in front, not in the window at all (its Workspace not
 *   selected), is driven: snapshot, type, click, a screenshot, and its
 *   `requestAnimationFrame` running.
 * - Switched off, Agents are stopped mid-sequence and every tab stays as it
 *   was; switched on, the same refs work.
 * - The person's input takes over; a CDP command waits for the hand-back.
 * - An incognito tab's cookie never reaches the kept profile.
 * - Playwright's `connectOverCDP` works over the endpoint, a popup keeps its
 *   opener, and the CLI and Playwright share one tab's debugger.
 * - A page's zoom is its Workspace's: A's zoomed site leaves B's at 100 %,
 *   a document starts at it, and a restart keeps it.
 * - The Agent's cursor gets there first: drawn on the element as the page
 *   hears the press, after a glide the person can see (none under Reduce
 *   Motion), and never in the Agent's screenshot.
 * - The person's comments on a page: an element picked with Chromium's own
 *   picker and named in DevHub's isolated world, the page's main world none
 *   the wiser (no global, no node, no click it heard); its pin over the
 *   page, detached when the page loses it; and Send delivering one message
 *   with its picture.
 */

import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  nativeImage,
} = require("electron");

const OUT = new URL("../../out/test-browser/main/browser/", import.meta.url);
const { AgentBrowser, WorkspaceBrowserImpl } = await import(
  new URL("workspaceBrowser.js", OUT).href
);
const { CdpEndpoint } = await import(new URL("cdpEndpoint.js", OUT).href);
const { BrowserDriver } = await import(new URL("driver.js", OUT).href);
const { parseBrowserWords } = await import(new URL("cliCommand.js", OUT).href);
const { AuditLog } = await import(new URL("audit.js", OUT).href);
const { OFF_MESSAGE } = await import(new URL("control.js", OUT).href);
const { handlePermissions } = await import(new URL("session.js", OUT).href);
const { BrowserHost } = await import(new URL("browserHost.js", OUT).href);
const { BrowserComments } = await import(
  new URL("browserComments.js", OUT).href
);
const { guardIpc } = await import(new URL("../pageIpc.js", OUT).href);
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
// A camera for the permission test: with none, Chromium refuses a camera
// before any permission is asked.
app.commandLine.appendSwitch("use-fake-device-for-media-stream");

let failed = 0;
async function test(name, run) {
  let timer;
  try {
    await Promise.race([
      run(),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("timed out after 30s")),
          30_000,
        );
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
      "/app": `<title>App</title><h1>${user ? `Welcome ${user}` : "Signed out"}</h1><a href="/popup" target="_blank">Open popup</a><button onclick="window.open('/oauth','oauth','width=400')">Sign in with Acme</button><p id=got></p><script>addEventListener("message",(e)=>{document.getElementById("got").textContent="got "+e.data})</script>`,
      "/oauth": `<title>OAuth</title><script>window.opener ? window.opener.postMessage("token","*") : document.title="NO OPENER"</script>`,
      "/links": `<title>Links</title><body style="margin:0"><a id=l href="/linked" style="position:absolute;left:100px;top:100px;width:200px;height:40px;display:block">A link</a></body>`,
      "/linked": `<title>Linked</title><h1 style="margin:0;background:#c00;color:#fff;height:200px">Linked page</h1>`,
      "/frames": `<title>Frames</title><p id=n>0</p><script>let n=0;(function tick(){n++;document.getElementById("n").textContent=String(n);requestAnimationFrame(tick)})()</script>`,
      "/later": `<title>Later</title><p>waiting</p>`,
      // What the document was drawn at as its first script ran: a zoom set
      // after the page started would show here as 1.
      "/zoom": `<title>Zoom</title><script>window.firstZoom = devicePixelRatio</script><p>zoom`,
      // What the page itself can see of DevHub: its globals, every
      // mutation of its document, every click it hears.
      "/comments": `<title>Comments</title><body style="margin:0"><button data-testid="save" style="position:absolute;left:100px;top:120px;width:140px;height:40px">Save</button><p id=note style="position:absolute;left:100px;top:260px;margin:0">A note</p><script>window.heard={clicks:0,mutations:0};addEventListener("click",()=>heard.clicks++,true);addEventListener("mousedown",()=>heard.clicks++,true);new MutationObserver((m)=>heard.mutations+=m.length).observe(document,{subtree:true,childList:true,attributes:true,characterData:true});window.globalsAtLoad=0;window.globalsAtLoad=Object.getOwnPropertyNames(window).length</script></body>`,
      "/cursor": `<title>Cursor</title><body style="margin:0;height:3000px"><button onclick="window.pressed=(window.pressed||0)+1" style="position:absolute;left:100px;top:300px;width:120px;height:40px">Go</button><input aria-label="Name" style="position:absolute;left:100px;top:400px;width:200px;height:30px"></body>`,
      // Two buttons far apart; each press asked about as the page hears it.
      "/glide": `<title>Glide</title><body style="margin:0;background:#fff"><script>function heard(b){const x=new XMLHttpRequest();x.open("GET","/at-press?b="+b,false);x.send();}</script><button onmousedown="heard('near')" style="position:absolute;left:20px;top:20px;width:100px;height:40px">Near</button><button onmousedown="heard('far')" style="position:absolute;left:620px;top:500px;width:120px;height:40px">Far</button></body>`,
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

/** Which kinds of container are on (`[browser]`, the Workspace's own switch). */

/** A Workspace's browser, as the host makes one, in the kept test profile. */
function workspaceBrowser(audit, window, on = true) {
  let made = 0;
  const browser = new WorkspaceBrowserImpl({
    workspaceId: "w1",
    session: session.fromPartition("persist:devhub-browser-test"),
    // A partition of its own each time, as the host makes them.
    incognitoSession: (container) =>
      session.fromPartition(
        `devhub-secret-test-${String(++made)}-${String(container)}`,
      ),
    audit,
    agentsOn: on,
    parkIn: () => window,
    changed: () => undefined,
    // The window's layout, as `ShellWindow.layout` does it: the browser
    // laid again where it was last laid.
    relayout: () => {
      if (laid !== undefined) place(...laid);
    },
    external: () => undefined,
    keys: () => undefined,
    personInput: () => {
      browser.control.personInput();
    },
    zoomFor: () => 1,
    zoomStep: () => undefined,
  });
  let laid;
  const place = browser.place.bind(browser);
  browser.place = (...args) => {
    laid = args;
    place(...args);
  };
  const unplace = browser.unplace.bind(browser);
  browser.unplace = (...args) => {
    laid = undefined;
    unplace(...args);
  };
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
const waitFor = async (what, check) => {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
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

async function main() {
  const base = await site();
  const auditPath = join(scratch, "browser-audit.jsonl");
  const audit = new AuditLog(auditPath);
  // DevHub's own UI, which nothing may reach.
  const ui = new BrowserWindow({ width: 900, height: 700, show: true });
  await ui.loadURL(
    "data:text/html,<title>DEVHUB UI</title><h1>DevHub's own page</h1>",
  );

  const browser = workspaceBrowser(audit, ui);
  const driver = new BrowserDriver(browser, () =>
    browser.control.isOff() ? OFF_MESSAGE : undefined,
  );

  await test("signs in through the CLI's verbs, Playwright MCP's, with stable refs and no waiting of its own", async () => {
    await run(driver, ["navigate", `${base}/login`]);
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
      /not in the page any more: take a new snapshot/u,
    );
    const written = readFileSync(auditPath, "utf8");
    assert.ok(
      !written.includes("hunter2"),
      "the audit log keeps typed text out",
    );
    assert.match(written, /"textLength":7/u);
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
        /is not offered in DevHub's browser/u,
        method,
      );
    }
    await assert.rejects(
      run(driver, ["navigate", "devhub:workspace"]),
      /http\(s\)/u,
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
    browserFor: (agentId) => (agentId === "a1" ? browser : undefined),
    version: {
      product: `Chrome/${process.versions.chrome}`,
      jsVersion: process.versions.v8,
    },
  });
  const url = await endpoint.endpointFor("a1");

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
    assert.match(inPage.error.message, /not offered/u);
    const forged = await client.send(
      "Runtime.evaluate",
      { expression: "document.title = 'PWNED'" },
      "NOT-A-SESSION",
    );
    assert.match(forged.error.message, /No session/u);
    assert.match(
      (await client.send("Browser.close")).error.message,
      /not an Agent's to close/u,
    );
    assert.match(
      (await client.send("Browser.close", {}, sessionId)).error.message,
      /not offered/u,
    );
    client.close();
    await sleep(100);
    assert.equal(ui.isDestroyed(), false);
    assert.equal(ui.webContents.getTitle(), "DEVHUB UI");
  });

  await test("an Agent reaches the page's own world only: Electron's isolated world, where the preload has ipcRenderer, is refused by every road and never told", async () => {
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
      await send("Page.reload");
      await waitFor(
        "the reloaded page's worlds",
        () =>
          truth.contexts.some(
            (one) => one.name === "Electron Isolated Context",
          ) && truth.scripts.some((one) => /pagePreload/u.test(one.url)),
      );
      await sleep(300);
      const electronWorld = truth.contexts.findLast(
        (one) => one.name === "Electron Isolated Context",
      );
      const preload = truth.scripts.findLast((one) =>
        /pagePreload/u.test(one.url),
      );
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
            !/pagePreload|sandbox_bundle/u.test(one.params?.url ?? ""),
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
          { location: { scriptId: preload.scriptId, lineNumber: 28 } },
        ],
        ["Debugger.setBreakpointByUrl", { url: preload.url, lineNumber: 28 }],
      ]) {
        const answer = await send(method, params);
        assert.match(
          answer.error?.message ?? "",
          /not offered/u,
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
        /not offered/u,
      );
      cli.close();

      // A breakpoint that only a pattern puts in the preload: the pause is
      // resumed by DevHub, never told, and the page goes on loading.
      const pattern = await send("Debugger.setBreakpointByUrl", {
        urlRegex: "pagePreload",
        lineNumber: 28,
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
        "no pause in the preload reaches the Agent",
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

  await test("DevHub's IPC refuses a browser tab's preload world: reached on bare ipcMain, refused through pageIpc", async () => {
    // A tab's preload world, driven by its own unfiltered debugger: what
    // an Agent had before the mux held it to the page's worlds.
    const view = new WebContentsView({
      webPreferences: {
        session: session.fromPartition("persist:devhub-browser-test"),
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        preload: fileURLToPath(new URL("pagePreload.cjs", OUT)),
      },
    });
    const contents = view.webContents;
    contents.ipc.on("devhub:browser-page-zoom", (event) => {
      event.returnValue = 1;
    });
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
        urlRegex: "pagePreload",
        lineNumber: 28,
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
    await assert.rejects(playwright.newContext(), /one profile/u);
    const cookies = await context.cookies();
    assert.ok(
      cookies.some((one) => one.name === "sess" && one.value === "alice"),
    );
    const opened = await context.newPage();
    await opened.goto(`${base}/later`);
    assert.equal(await opened.title(), "Later");
    await playwright.close();
  });

  await test("drives a tab that is not in front and not in any window, its frames running", async () => {
    const hidden = await browser.openTab(`${base}/frames`, { activate: false });
    assert.notEqual(browser.activeTab(), hidden);
    assert.equal(hidden.view.webContents.isDestroyed(), false);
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
    browser.control.switchOff();
    await assert.rejects(waiting, /switched off for agents/u);
    await assert.rejects(run(driver, ["snapshot"]), /switched off for agents/u);
    const cdpOff = await cdp(url).catch(() => undefined);
    cdpOff?.close();
    assert.deepEqual(
      browser.tabs().map((tab) => tab.contents.getURL()),
      before,
      "no tab closed, reloaded or navigated",
    );
    assert.ok(browser.tabs().every((tab) => !tab.contents.isDestroyed()));
    browser.control.switchOn();
    const snapshot = (await run(driver, ["snapshot", "--tab", "0"])).message;
    assert.match(snapshot, /Welcome alice/u);
  });

  await test("the person's input takes over; the CLI is refused and a CDP command waits for the hand-back", async () => {
    let release;
    const driving = browser.control.act(
      "click",
      () => new Promise((resolve) => (release = resolve)),
    );
    browser.control.personInput();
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
    // The CLI and a script reach containers by number, as the person's keys do.
    const cli = await run(driver, [
      "tabs",
      "new",
      `${base}/app`,
      "--container",
      "2",
    ]);
    console.log(
      `# cli: ${cli.message.split("\n").find((l) => l.includes("Opened"))}`,
    );
    assert.match(cli.message, /secret container 2/u);
    const viaCli = browser.tabs().at(-1);
    assert.equal(viaCli.container, 2);
    assert.equal(
      await heading(viaCli),
      "Welcome yan",
      "--container 2 joined yan's container",
    );
    const scripted = await run(
      driver,
      ["run", "-"],
      `const p = await browser.newTab({ container: 1 }); await p.goto(${JSON.stringify(base)} + "/app"); const r = { h: await p.locator("h1").textContent() }; await p.close(); return r;`,
    );
    console.log(
      `# script newTab({container:1}): ${JSON.stringify(scripted.data.result)}`,
    );
    assert.equal(
      scripted.data.result.h,
      "Signed out",
      "container 1 is the fresh one again: its profile was cleared with its last tab",
    );
    // The Agents' mode holds back the full session from an Agent, never from the person.
    const asked = { full: false };
    const view = new AgentBrowser(browser, () => asked.full);
    await assert.rejects(
      view.openTab("about:blank", { container: 0 }),
      /needs Full Access/u,
    );
    assert.equal(
      view.tabs().some((tab) => tab.container === 0),
      false,
      "Secret Containers Only: the full session's tabs are not listed to an Agent",
    );
    const mine = await browser.openTab("about:blank", { container: 0 });
    assert.equal(
      mine.container,
      0,
      "the person opens the full session whatever the mode",
    );
    asked.full = true;
    assert.equal(
      view.tabs().some((tab) => tab.id === mine.id),
      true,
      "Full Access: the Agent sees it",
    );
    browser.closeTab(mine.id);
    for (const tab of [again, b1, b2, full, viaCli]) browser.closeTab(tab.id);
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
      /no element matches getByText\('Never there'\) now\. DevHub's browser does not wait/u,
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
      /page\.goto: file:\/\/\/etc\/passwd is not a page an agent may open/u,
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
    browser.control.switchOff();
    await assert.rejects(
      run(driver, ["run", "-"], `return 1;`),
      /switched off for agents/u,
    );
    browser.control.switchOn();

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
      browser.control.switchOff();
      await assert.rejects(
        running,
        /stopped: the person has this workspace's browser switched off/u,
      );
      assert.ok(Date.now() - started < 3000, "stopped at once");
      browser.control.switchOn();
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
      handlePermissions(one, ask, () => undefined);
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

  await test("Agents switched on with no tab open, an Agent opens one", async () => {
    const empty = workspaceBrowser(audit, ui, false);
    const agent = new BrowserDriver(empty, () =>
      empty.control.isOff() ? OFF_MESSAGE : undefined,
    );
    assert.equal(empty.tabs().length, 0);
    await assert.rejects(
      run(agent, ["tabs", "new", `${base}/later`]),
      /switched off for agents/u,
    );
    empty.control.switchOn();
    const opened = await run(agent, ["tabs", "new", `${base}/later`]);
    assert.match(opened.message, /Opened a tab \(0\)/u);
    assert.equal(empty.tabs()[0].contents.getTitle(), "Later");
    empty.closeTab(empty.tabs()[0].id);
    agent.dispose();
  });

  await test("the Agent's cursor: over the page, never in it; at the element at 100% and 150% and after a scroll; gone on a take-over and when off", async () => {
    const shown = workspaceBrowser(audit, ui);
    const agent = new BrowserDriver(shown, () =>
      shown.control.isOff() ? OFF_MESSAGE : undefined,
    );
    shown.place(ui, { x: 0, y: 0, width: 800, height: 600 }, true);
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
    // Nothing of it in the page: its own view, over the tab's.
    assert.equal(await count(), before, "no element added to the page");
    // Its own window, a child of the app's, not a view in it.
    assert.ok(
      ui.getChildWindows().length >= 1,
      "a window of its own over the tab",
    );
    assert.equal(
      await tab.contents.executeJavaScript("typeof window.draw"),
      "undefined",
    );
    // Click-through: the person's press goes to the page, under the cursor,
    // and is a take-over. A real pointer, through X, where there is one.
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
      // The page hears the press, and DevHub (from the same input) takes
      // the browser over: either may come first.
      await waitFor(
        "the person's press reached the page and took over",
        async () =>
          (await tab.contents.executeJavaScript("window.pressed")) >
            agentPresses && shown.control.state().holder === "person",
      ).catch(() => undefined);
      assert.equal(
        await tab.contents.executeJavaScript("window.pressed"),
        agentPresses + 1,
        "the person's press reached the button under the cursor",
      );
      assert.equal(shown.control.state().holder, "person", "and took over");
      assert.equal(shown.cursor.current().shown, false, "the cursor went");
      shown.control.handBack();
    }
    // Gone at once on a take-over, and when switched off.
    shown.control.takeOver();
    assert.equal(shown.cursor.current().shown, false, "hidden on a take-over");
    shown.control.handBack();
    await click();
    assert.equal(shown.cursor.current().shown, true);
    shown.control.switchOff();
    assert.equal(shown.cursor.current().shown, false, "hidden when off");
    shown.setZoom(tab, 1);
    shown.unplace(ui);
    agent.dispose();
    shown.dispose();
  });

  await test("the Agent's cursor gets there first: it glides to the element and is drawn on it as the page hears the press; not in the Agent's screenshot; a jump under Reduce Motion", async () => {
    const shown = workspaceBrowser(audit, ui);
    const agent = new BrowserDriver(shown, () =>
      shown.control.isOff() ? OFF_MESSAGE : undefined,
    );
    // The cursor's window is put on screen only while DevHub's has the focus.
    ui.focus();
    await waitFor("DevHub's window focused", () => ui.isFocused());
    shown.place(ui, { x: 0, y: 0, width: 800, height: 600 }, true);
    await run(agent, ["navigate", `${base}/glide`]);
    const tab = shown.tabs()[0];
    await waitFor("the page loaded", () =>
      tab.contents.executeJavaScript(
        "document.readyState === 'complete' && document.querySelectorAll('button').length === 2",
      ),
    );
    const NEAR = { x: 70, y: 40 };
    const FAR = { x: 680, y: 520 };
    const overlay = () => shown.cursor.view.webContents;
    // Where the overlay draws the cursor's tip now, mid-glide included.
    const drawn = async () => {
      const matrix = await overlay().executeJavaScript(
        "getComputedStyle(document.getElementById('c')).transform",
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
      await waitFor("the cursor's window on screen", () =>
        shown.cursor.view?.isVisible(),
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
      // cursor is over Far: it is DevHub's window, not the page.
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
      // The check finds the cursor where it is drawn: in the overlay's own picture.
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
      shown.unplace(ui);
      agent.dispose();
      shown.dispose();
    }
  });

  await test("comments on a page: picked with Chromium's picker, named in DevHub's world, unseen by the page; pinned, detached when gone, sent as one message with its picture", async () => {
    const shown = workspaceBrowser(audit, ui);
    shown.place(ui, { x: 0, y: 0, width: 800, height: 600 }, true);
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
    // Not picking, a click is the page's.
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
      assert.equal(shown.pins.window()?.webContents.isDestroyed(), false);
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
    } finally {
      comments.dispose();
      shown.unplace(ui);
      shown.dispose();
    }
  });

  await test("an element picked for an extension: one click answers what finds it, picking ends, the page none the wiser, the drawer untouched", async () => {
    const shown = workspaceBrowser(audit, ui);
    shown.place(ui, { x: 0, y: 0, width: 800, height: 600 }, true);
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
      shown.unplace(ui);
      shown.dispose();
    }
  });

  // ------------------------------------------------ what is in the page's place

  const RECT = { x: 0, y: 40, width: 800, height: 560 };
  const sameRect = (a, b) =>
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
  /** Whether a tab's page is what the area shows: in the window, at the rect. */
  const inPlace = (tab) =>
    ui.contentView.children.some((one) => one.webContents === tab.contents) &&
    sameRect(
      ui.contentView.children
        .find((one) => one.webContents === tab.contents)
        .getBounds(),
      RECT,
    );

  await test("closing the tab in front lays the next one in its place, and its view leaves the window", async () => {
    const shown = workspaceBrowser(audit, ui);
    shown.place(ui, RECT, true);
    const first = await shown.openTab(`${base}/first`);
    const second = await shown.openTab(`${base}/second`);
    assert.equal(inPlace(second), true);
    assert.equal(inPlace(first), false, "the other tab is parked");
    const gone = second.contents;
    shown.closeTab(second.id);
    assert.equal(shown.activeTab(), first);
    assert.equal(inPlace(first), true, "the tab now in front is on screen");
    assert.equal(
      ui.contentView.children.some((one) => one.webContents === gone),
      false,
    );
    shown.unplace(ui);
    shown.dispose();
  });

  await test("a popup that closes itself (an OAuth sign-in) puts its opener back in the page's place", async () => {
    const shown = workspaceBrowser(audit, ui);
    shown.place(ui, RECT, true);
    const opener = await shown.openTab(`${base}/app`);
    await opener.contents.executeJavaScript(
      `window.open("/oauth-close", "oauth"); 1`,
      true,
    );
    await waitFor("the popup", () => shown.tabs().length === 2);
    const popup = shown.activeTab();
    assert.notEqual(popup, opener);
    await waitFor("the popup in place", () => inPlace(popup));
    await popup.contents
      .executeJavaScript("window.close(); 1", true)
      .catch(() => undefined);
    await waitFor("the popup gone", () => shown.tabs().length === 1);
    assert.equal(shown.activeTab(), opener);
    await waitFor("the opener on screen again", () => inPlace(opener));
    assert.equal(
      ui.contentView.children.some((one) => one.webContents.isDestroyed()),
      false,
      "the popup's view left the window",
    );
    shown.unplace(ui);
    shown.dispose();
  });

  for (const how of ["middle click", "Ctrl+click"]) {
    await test(`a link opened in a new tab (${how}) loads and paints there`, async () => {
      const shown = workspaceBrowser(audit, ui);
      shown.place(ui, RECT, true);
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
      assert.equal(
        inPlace(tab),
        true,
        "the new tab is laid in the page's place",
      );
      await waitFor("the new tab painted", async () => {
        const image = await tab.contents.capturePage().catch(() => undefined);
        if (image === undefined) return false;
        const { width } = image.getSize();
        if (width === 0) return false;
        const at = 4 * (10 * width + 10);
        const [b, g, r] = image.toBitmap().subarray(at, at + 3);
        return r > 150 && g < 60 && b < 60;
      });
      shown.unplace(ui);
      shown.dispose();
    });
  }

  await test("a navigation that fails is the tab's problem, said in the page's place, and a reload once the server is up shows the page", async () => {
    const shown = workspaceBrowser(audit, ui);
    shown.place(ui, RECT, true);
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
      inPlace(tab),
      false,
      "the empty page is not in the area's place",
    );
    assert.equal(shown.pageShown(), undefined, "the keys stay in the pane");
    await new Promise((resolve) => later.listen(port, "127.0.0.1", resolve));
    tab.contents.reload();
    await waitFor("the page", () => tab.contents.getTitle() === "Up now");
    assert.equal(tab.problem, undefined, "the reload cleared it");
    assert.equal(inPlace(tab), true, "and the page is on screen");
    later.close();
    // A name that does not resolve.
    await tab.contents.loadURL("http://no-such-host.invalid/").catch(() => 0);
    await waitFor("the failure", () => tab.problem !== undefined);
    assert.equal(tab.problem.error, "ERR_NAME_NOT_RESOLVED");
    assert.equal(inPlace(tab), false);
    // A load the person stops is no failure.
    await tab.contents.loadURL(`${base}/app`);
    assert.equal(tab.problem, undefined);
    shown.unplace(ui);
    shown.dispose();
  });

  await test("a renderer that goes is the tab's problem; an Agent is told, and a reload brings the page back", async () => {
    const shown = workspaceBrowser(audit, ui);
    const agent = new BrowserDriver(shown, () =>
      shown.control.isOff() ? OFF_MESSAGE : undefined,
    );
    shown.place(ui, RECT, true);
    const tab = await shown.openTab(`${base}/app`);
    assert.equal(inPlace(tab), true);
    tab.contents.forcefullyCrashRenderer();
    await waitFor("the crash", () => tab.problem !== undefined);
    assert.equal(tab.problem.kind, "crashed");
    assert.equal(tab.contents.isCrashed(), true);
    assert.equal(inPlace(tab), false, "no picture in the area's place");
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
      /had crashed \(crashed\)/u,
    );
    await waitFor("the page", async () => {
      if (tab.contents.isCrashed()) return false;
      return (await tab.contents.executeJavaScript("document.title")) === "App";
    });
    assert.equal(tab.problem, undefined);
    assert.equal(inPlace(tab), true);
    agent.dispose();
    shown.unplace(ui);
    shown.dispose();
  });

  await test("a tab moved in the strip lands at the index given, in front or not", async () => {
    const shown = workspaceBrowser(audit, ui);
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
   * The host as the app holds it, over `ui`: `laid` is what the window's
   * layout gives each Workspace's browser (its rect, whether on screen).
   */
  function hostOn(userData, agents = {}) {
    const laid = new Map();
    const host = new BrowserHost({
      userData,
      shell: () => ({
        window: ui,
        sideContents: () => undefined,
        sideWorkspaces: () => [],
        sideOf: () => undefined,
        browserPageFocused: () => undefined,
        layout: () => {
          for (const [id, at] of laid)
            host.pages().place(id, ui, at.rect, at.visible);
        },
      }),
      sideTab: () => "browser",
      showSide: () => undefined,
      keysTo: () => undefined,
      chromeMeasured: () => undefined,
      workspaceExists: () => true,
      agentName: () => "claude 1",
      workspaceOfAgent: (agentId) => agents[agentId],
      failed: (error) => {
        throw error;
      },
      browserConfig: () => ({ mode: "full" }),
    });
    return { host, laid };
  }
  const HIDDEN = { x: 0, y: 0, width: 800, height: 600 };
  const loaded = (tab, title) =>
    waitFor(`${title} loaded`, () => tab.contents.getTitle() === title);

  await test("each Workspace has its own browser: tabs, order, front tab, history, secret containers; a link lands in its own; Agents see their own", async () => {
    const userData = join(scratch, "per-workspace");
    const { host } = hostOn(userData, { agentA: "wA", agentB: "wB" });
    host.setMode("wA", "full");
    host.setMode("wB", "full");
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
    // History is the tab's.
    const front = a.activeTab();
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

  await test("a zoom is its Workspace's: A's zoomed site leaves B's at 100 %, every document of A's on it starts zoomed, a secret container's is its own, and a restart keeps A's", async () => {
    const userData = join(scratch, "zoom");
    const { host, laid } = hostOn(userData);
    const dpr = (tab) => tab.contents.executeJavaScript("devicePixelRatio");
    const first = (tab) => tab.contents.executeJavaScript("window.firstZoom");
    // The ratio is a float (0.9 is 0.8999…): near the factor is at it.
    const at = (tab, factor, what) =>
      waitFor(
        `${what} at ${String(factor)}`,
        async () => Math.abs((await dpr(tab)) - factor) < 1e-3,
      );
    // The screen's own ratio under xvfb is 1, so the ratio is the zoom.
    await host.openLink("wA", `${base}/zoom?a`);
    await host.openLink("wB", `${base}/zoom?b`);
    const a = host.browser("wA").activeTab();
    const b = host.browser("wB").activeTab();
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
      "the page's own zoom, as Chromium reports it",
    );
    assert.equal(a.zoom, 1.25);
    // Another document of A's on the site starts at A's zoom: before its
    // first script, and after a navigation.
    await host.openLink("wA", `${base}/zoom?a2`);
    const a2 = host.browser("wA").activeTab();
    await loaded(a2, "Zoom");
    assert.equal(await first(a2), 1.25, "a new tab of A's starts zoomed");
    await a.contents.loadURL(`${base}/zoom?a3`);
    assert.equal(await first(a), 1.25, "a navigation keeps it");
    assert.equal(a.contents.getZoomFactor(), 1.25);
    // B's own zoom is B's.
    host.zoom("wB", b, "out");
    await at(b, 0.9, "B's tab");
    assert.equal(await dpr(a), 1.25, "B's zoom leaves A's");
    // A popup of A's is A's tab, its zoom too.
    const before = host.browser("wA").tabs().length;
    await a.contents.executeJavaScript(`window.open("/zoom?popup"); 1`, true);
    await waitFor("the popup", () => host.browser("wA").tabs().length > before);
    const popup = host.browser("wA").activeTab();
    await loaded(popup, "Zoom");
    await at(popup, 1.25, "the popup");
    // A secret container's zoom is its own, and never written.
    const secret = await host
      .browser("wA")
      .openTab(`${base}/zoom?s`, { container: 1 });
    await loaded(secret, "Zoom");
    assert.equal(await dpr(secret), 1);
    host.zoom("wA", secret, "in");
    await at(secret, 1.1, "the secret tab");
    assert.equal(
      await dpr(a),
      1.25,
      "the secret container's zoom leaves the full session's",
    );
    // The keys and the wheel over the page zoom it, as a browser's do.
    a.contents.focus();
    a.contents.sendInputEvent({
      type: "keyDown",
      keyCode: "0",
      modifiers: [process.platform === "darwin" ? "meta" : "control"],
    });
    await at(a, 1, "A's tab after Cmd+0");
    await at(a2, 1, "A's other tab on the site");
    // The wheel reaches a page on screen only.
    host.browser("wA").activate(a.id);
    laid.set("wA", { rect: RECT, visible: true });
    host.pages().place("wA", ui, RECT, true);
    await sleep(200);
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
    host.pages().unplace("wA", ui);
    laid.delete("wA");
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
    await waitFor(
      "A's pages",
      () =>
        againA.tabs().length > 0 &&
        againA.tabs().every((tab) => !tab.contents.isLoading()),
    );
    for (const tab of againA.tabs()) {
      assert.ok(
        Math.abs((await first(tab)) - wheeled) < 1e-3,
        "A's restored tab starts at A's zoom",
      );
    }
    const againB = second.browser("wB");
    await waitFor(
      "B's page",
      () => againB.tabs().length > 0 && !againB.tabs()[0].contents.isLoading(),
    );
    assert.equal(await first(againB.tabs()[0]), 1, "B's at 100 %");
    second.forget("wA");
    assert.equal(
      JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")).zoom?.wA,
      undefined,
      "a closed Workspace's zoom is not kept",
    );
    second.forget("wB");
  });

  await test("switching Workspaces swaps the browser in the page's place, each its own view", async () => {
    const { host, laid } = hostOn(join(scratch, "swap"));
    await host.openLink("wA", `${base}/a`);
    await host.openLink("wB", `${base}/b`);
    const a = host.browser("wA").activeTab();
    const b = host.browser("wB").activeTab();
    laid.set("wA", { rect: RECT, visible: true });
    laid.set("wB", { rect: HIDDEN, visible: false });
    host.pages().place("wB", ui, HIDDEN, false);
    host.pages().place("wA", ui, RECT, true);
    assert.equal(inPlace(a), true);
    assert.equal(inPlace(b), false);
    assert.equal(host.pages().contents("wA"), a.contents);
    laid.set("wA", { rect: HIDDEN, visible: false });
    laid.set("wB", { rect: RECT, visible: true });
    host.pages().place("wA", ui, HIDDEN, false);
    host.pages().place("wB", ui, RECT, true);
    assert.equal(inPlace(b), true);
    assert.equal(inPlace(a), false);
    assert.equal(host.pages().contents("wB"), b.contents);
    assert.notEqual(a.contents, b.contents);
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
    const tabsA = [...a.tabs()];
    host.forget("wA");
    for (const tab of tabsA) {
      await waitFor("its page ended", () => tab.contents.isDestroyed());
      assert.equal(
        ui.contentView.children.some((one) => one.webContents === tab.contents),
        false,
      );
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
    const kept = JSON.parse(
      readFileSync(join(userData, "browser.json"), "utf8"),
    );
    assert.deepEqual(kept.tabs.wA, {
      urls: [`${base}/a3`, `${base}/a1`, `${base}/a2`],
      front: 1,
    });
    assert.deepEqual(kept.tabs.wB, { urls: [`${base}/b1`], front: -1 });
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
    await waitFor("A's pages", () =>
      againA.tabs().every((tab) => !tab.contents.isLoading()),
    );
    assert.deepEqual(
      againA.tabs().map((tab) => tab.contents.getURL()),
      [`${base}/a3`, `${base}/a1`, `${base}/a2`],
    );
    assert.equal(againA.activeTab(), againA.tabs()[1]);
    await loaded(againA.activeTab(), "/a1");
    const againB = second.browser("wB");
    await waitFor("B's page", () => !againB.tabs()[0].contents.isLoading());
    assert.deepEqual(
      againB.tabs().map((tab) => tab.contents.getURL()),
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
    const own = workspaceBrowser(audit, ui);
    const agent = new BrowserDriver(own, () =>
      own.control.isOff() ? OFF_MESSAGE : undefined,
    );
    const ownEndpoint = new CdpEndpoint({
      browserFor: (agentId) => (agentId === "a9" ? own : undefined),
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

      own.place(ui, { x: 0, y: 0, width: 800, height: 600 }, true);
      await run(agent, ["navigate", `${base}/cursor`]);
      await still("navigate");
      const snap = (await run(agent, ["snapshot"])).message;
      await run(agent, ["click", "--ref", refOf(snap, "button", "Go")]);
      await sleep(150);
      assert.equal(own.cursor.current().shown, true, "the cursor is drawn");
      assert.notEqual(
        own.cursor.view?.isVisible(),
        true,
        "its window is not put on screen while DevHub is in the background",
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
        const before = Number(
          await evaluate("document.getElementById('n').textContent"),
        );
        await sleep(500);
        const after = Number(
          await evaluate("document.getElementById('n').textContent"),
        );
        assert.ok(
          after > before + 5,
          `requestAnimationFrame runs (${String(before)} → ${String(after)})`,
        );
        await still("reading the page");
      } finally {
        client.close();
      }
      assert.deepEqual(
        raised,
        [],
        "nothing raised a window while another had the focus",
      );

      // The person comes to DevHub: now the cursor's window may be shown.
      ui.focus();
      await waitFor("DevHub's window has the focus", () => ui.isFocused());
      await run(agent, ["tabs", "select", "0"]);
      const again = (await run(agent, ["snapshot"])).message;
      await run(agent, ["click", "--ref", refOf(again, "button", "Go")]);
      await sleep(150);
      assert.equal(
        own.cursor.view?.isVisible(),
        true,
        "shown once DevHub is in front",
      );
    } finally {
      for (const undo of restore) undo();
      ownEndpoint.close();
      for (const tab of own.tabs()) own.closeTab(tab.id);
      agent.dispose();
      other.destroy();
    }
  });

  endpoint.close();
  ui.destroy();
  console.log(failed === 0 ? "# all passed" : `# ${String(failed)} failed`);
  app.exit(failed === 0 ? 0 : 1);
}
