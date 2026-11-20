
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
const { WorkspaceBrowserImpl } = await import(
  new URL("workspaceBrowser.js", OUT).href
);
const { CdpEndpoint } = await import(new URL("cdpEndpoint.js", OUT).href);
const { BrowserDriver } = await import(new URL("driver.js", OUT).href);
const { parseBrowserWords } = await import(new URL("cliCommand.js", OUT).href);
const { AuditLog } = await import(new URL("audit.js", OUT).href);
const { OFF_MESSAGE } = await import(new URL("control.js", OUT).href);
const { handlePermissions } = await import(new URL("session.js", OUT).href);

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
        timer = setTimeout(() => reject(new Error("timed out after 30s")), 30_000);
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

/** A Workspace's browser, as the host makes one, in the kept test profile. */
function workspaceBrowser(audit, window, on = true) {
  let incognito = 0;
  const browser = new WorkspaceBrowserImpl({
    workspaceId: "w1",
    session: session.fromPartition("persist:devhub-browser-test"),
    incognitoSession: () =>
      session.fromPartition(`devhub-incognito-test-${String(++incognito)}`),
    audit,
    agentsOn: on,
    parkIn: () => window,
    changed: () => undefined,
    external: () => undefined,
    keys: () => undefined,
    personInput: () => {
      browser.control.personInput();
    },
  });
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
    const answer = await run(driver, ["run", "-"], script);
    assert.equal(answer.data.result.heading, "Welcome bob");
    assert.equal(answer.data.result.got, "got token");
    assert.equal(answer.data.result.title, "App");
    assert.match(answer.data.result.noWait, /no element matches getByText\('Never there'\) now\. DevHub's browser does not wait/u);
    assert.match(answer.message, /### Console\npopup at http:\/\/127\.0\.0\.1:\d+\/oauth/u);
    const lines = readFileSync(auditPath, "utf8").trim().split("\n").map((one) => JSON.parse(one));
    assert.ok(!JSON.stringify(lines).includes("s3cret-pw"), "typed text stays out of the log");
    assert.equal(lines.filter((one) => one.road === "cli" && one.action === "run").length, 1);
    const fills = lines.filter((one) => one.road === "script" && one.action === "locator.fill");
    assert.deepEqual(fills.map((one) => one.textLength), [3, 9]);
    assert.ok(lines.some((one) => one.road === "script" && one.action === "locator.click" && one.target.includes("Sign in")));
    // The script's API holds to the allowlist like every road.
    await assert.rejects(
      run(driver, ["run", "-"], `await page.goto("file:///etc/passwd");`),
      /page\.goto: file:\/\/\/etc\/passwd is not a page an agent may open/u,
    );
  });

  await test("a script: refused whole when switched off, paused by a take-over, stopped at once by the switch", async () => {
    browser.control.switchOff();
    await assert.rejects(run(driver, ["run", "-"], `return 1;`), /switched off for agents/u);
    browser.control.switchOn();

    const paused = run(
      driver,
      ["run", "-"],
      `await page.waitForTimeout(400); const at = Date.now(); await page.evaluate(() => 1); return Date.now() - at;`,
    );
    await sleep(100);
    browser.control.takeOver();
    let settled = false;
    void paused.then(() => (settled = true), () => (settled = true));
    await sleep(1200);
    assert.equal(settled, false, "the script waits at its next action while the person has the browser");
    browser.control.handBack();
    const waited = (await paused).data.result;
    assert.ok(waited >= 600, `the action ran after the hand-back (${String(waited)} ms)`);

    for (const script of [`await page.waitForTimeout(20000); return "finished";`, `for (;;) {}`]) {
      const started = Date.now();
      const running = run(driver, ["run", "-"], script);
      await sleep(300);
      browser.control.switchOff();
      await assert.rejects(running, /stopped: the person has this workspace's browser switched off/u);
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
    for (const one of [kept, incognito]) handlePermissions(one, ask, () => undefined);
    for (const [name, profile] of [["kept", kept], ["incognito", incognito]]) {
      const view = new WebContentsView({ webPreferences: { session: profile, sandbox: true } });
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
      assert.ok(asked.slice(before).includes("media"), `${name}: the camera asked (${asked.join(", ")}; it answered ${camera})`);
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
    await assert.rejects(run(agent, ["tabs", "new", `${base}/later`]), /switched off for agents/u);
    empty.control.switchOn();
    const opened = await run(agent, ["tabs", "new", `${base}/later`]);
    assert.match(opened.message, /Opened a tab \(0\)/u);
    assert.equal(empty.tabs()[0].contents.getTitle(), "Later");
    empty.closeTab(empty.tabs()[0].id);
    agent.dispose();
  });

  await test("the Agent's cursor: over the page, never in it; at the element at 100% and 150% and after a scroll; gone on a take-over and when off", async () => {
    const shown = workspaceBrowser(audit, ui);
    const agent = new BrowserDriver(shown, () => (shown.control.isOff() ? OFF_MESSAGE : undefined));
    shown.place(ui, { x: 0, y: 0, width: 800, height: 600 }, true);
    await run(agent, ["navigate", `${base}/cursor`]);
    await sleep(300);
    const tab = shown.tabs()[0];
    const count = () => tab.contents.executeJavaScript("document.querySelectorAll('*').length");
    const before = await count();
    const near = (got, want, what) =>
      assert.ok(Math.abs(got.x - want.x) <= 2 && Math.abs(got.y - want.y) <= 2, `${what}: ${JSON.stringify(got)} not ${JSON.stringify(want)}`);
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
    await run(agent, ["type", "--ref", refOf(snap, "textbox", "Name"), "--text", "hello"]);
    await sleep(100);
    state = shown.cursor.current();
    assert.equal(state.typing, true, "a caret while it types");
    assert.equal(state.box?.label, 'textbox "Name"');
    near(state.cursor, { x: 200, y: 415 }, "the field");
    // Key by key, punctuation included (its char code is another key's).
    await run(agent, ["type", "--ref", refOf(snap, "textbox", "Name"), "--text", "me@acme.test", "--slowly"]);
    assert.equal(
      await tab.contents.executeJavaScript("document.querySelector('input').value"),
      "hellome@acme.test",
    );
    // 150%: the page's CSS pixels scaled into the view's.
    tab.contents.setZoomFactor(1.5);
    await sleep(400);
    await click();
    near(shown.cursor.current().cursor, { x: 240, y: 480 }, "150%");
    // A scroll: the element followed, wherever it went.
    await run(agent, ["evaluate", "--function", "() => window.scrollTo(0, 100)"]);
    await sleep(400);
    near(shown.cursor.current().cursor, { x: 240, y: 330 }, "after a scroll of 100 CSS px at 150%");
    // Nothing of it in the page: its own view, over the tab's.
    assert.equal(await count(), before, "no element added to the page");
    // Its own window, a child of the app's, not a view in it.
    assert.ok(ui.getChildWindows().length >= 1, "a window of its own over the tab");
    assert.equal(await tab.contents.executeJavaScript("typeof window.draw"), "undefined");
    // Click-through: the person's press goes to the page, under the cursor,
    // and is a take-over. A real pointer, through X, where there is one.
    if (process.platform === "linux") {
      tab.contents.setZoomFactor(1);
      await run(agent, ["evaluate", "--function", "() => window.scrollTo(0, 0)"]);
      await click();
      assert.equal(shown.cursor.current().shown, true, "the cursor is up");
      const agentPresses = await tab.contents.executeJavaScript("window.pressed");
      const content = ui.getContentBounds();
      const { execFileSync } = require("node:child_process");
      execFileSync("xdotool", ["mousemove", String(content.x + 160), String(content.y + 320)]);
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
    tab.contents.setZoomFactor(1);
    shown.unplace(ui);
    agent.dispose();
    shown.dispose();
  });

  endpoint.close();
  ui.destroy();
  rmSync(scratch, { recursive: true, force: true });
  console.log(failed === 0 ? "# all passed" : `# ${String(failed)} failed`);
  app.exit(failed === 0 ? 0 : 1);
}
