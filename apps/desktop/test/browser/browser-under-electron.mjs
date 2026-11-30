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
 */

import assert from "node:assert/strict";
import { createServer, request } from "node:http";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { app, BrowserWindow, WebContentsView, session } = require("electron");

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

const scratch = mkdtempSync(join(tmpdir(), "devhub-browser-test-"));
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
    res.writeHead(200, { "content-type": "text/html" });
    const pages = {
      "/login": `<title>Sign in</title><h1>Sign in</h1><form method=post action=/login><label>User <input name=user></label><label>Password <input name=pw type=password></label><button>Sign in</button></form>`,
      "/app": `<title>App</title><h1>${user ? `Welcome ${user}` : "Signed out"}</h1><a href="/popup" target="_blank">Open popup</a><button onclick="window.open('/oauth','oauth','width=400')">Sign in with Acme</button><p id=got></p><script>addEventListener("message",(e)=>{document.getElementById("got").textContent="got "+e.data})</script>`,
      "/oauth": `<title>OAuth</title><script>window.opener ? window.opener.postMessage("token","*") : document.title="NO OPENER"</script>`,
      "/frames": `<title>Frames</title><p id=n>0</p><script>let n=0;(function tick(){n++;document.getElementById("n").textContent=String(n);requestAnimationFrame(tick)})()</script>`,
      "/later": `<title>Later</title><p>waiting</p>`,
      // What the document was drawn at as its first script ran: a zoom set
      // after the page started would show here as 1.
      "/zoom": `<title>Zoom</title><script>window.firstZoom = devicePixelRatio</script><p>zoom`,
      "/cursor": `<title>Cursor</title><body style="margin:0;height:3000px"><button onclick="window.pressed=(window.pressed||0)+1" style="position:absolute;left:100px;top:300px;width:120px;height:40px">Go</button><input aria-label="Name" style="position:absolute;left:100px;top:400px;width:200px;height:30px"></body>`,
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
app.whenReady().then(main);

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
      `await page.waitForTimeout(400); const at = Date.now(); await page.evaluate(() => 1); return Date.now() - at;`,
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
    browser.control.handBack();
    const waited = (await paused).data.result;
    assert.ok(
      waited >= 600,
      `the action ran after the hand-back (${String(waited)} ms)`,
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
    await sleep(300);
    const tab = shown.tabs()[0];
    const count = () =>
      tab.contents.executeJavaScript("document.querySelectorAll('*').length");
    const before = await count();
    const near = (got, want, what) =>
      assert.ok(
        Math.abs(got.x - want.x) <= 2 && Math.abs(got.y - want.y) <= 2,
        `${what}: ${JSON.stringify(got)} not ${JSON.stringify(want)}`,
      );
    const click = async () => {
      const snap = (await run(agent, ["snapshot"])).message;
      await run(agent, ["click", "--ref", refOf(snap, "button", "Go")]);
      await sleep(150);
    };
    await click();
    let state = shown.cursor.current();
    assert.equal(state.shown, true, "shown while the Agent drives");
    near(state.cursor, { x: 160, y: 320 }, "100%");
    assert.equal(state.presses >= 1, true);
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
    await sleep(100);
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
    await sleep(400);
    await click();
    near(shown.cursor.current().cursor, { x: 240, y: 480 }, "150%");
    // A scroll: the element followed, wherever it went.
    await run(agent, [
      "evaluate",
      "--function",
      "() => window.scrollTo(0, 100)",
    ]);
    await sleep(400);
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
      execFileSync("xdotool", [
        "mousemove",
        String(content.x + 160),
        String(content.y + 320),
      ]);
      await sleep(150);
      execFileSync("xdotool", ["click", "1"]);
      await sleep(400);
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
  const waitFor = async (what, check) => {
    for (let i = 0; i < 100; i += 1) {
      if (await check()) return;
      await sleep(50);
    }
    throw new Error(`never: ${what}`);
  };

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
    app.emit("before-quit");
    for (const tab of [
      ...host.browser("wA").tabs(),
      ...host.browser("wB").tabs(),
    ])
      tab.contents.close();
    await sleep(100);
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
    app.emit("before-quit");
    for (const tab of [...a.tabs(), ...first.browser("wB").tabs()])
      tab.contents.close();
    await sleep(100);
    assert.deepEqual(
      JSON.parse(readFileSync(join(userData, "browser.json"), "utf8")).tabs,
      kept.tabs,
      "quitting kept them as they were",
    );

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

  endpoint.close();
  ui.destroy();
  rmSync(scratch, { recursive: true, force: true });
  console.log(failed === 0 ? "# all passed" : `# ${String(failed)} failed`);
  app.exit(failed === 0 ? 0 : 1);
}
