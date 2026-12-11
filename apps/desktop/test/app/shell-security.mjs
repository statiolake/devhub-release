// What the window's document may frame and be granted, in the real app:
// DevHub from this checkout on the harness profile (`test/harness/app.mjs`).
//
// - A frame put in the document loads only DevHub's own frames: the
//   diagrams frame (`devhub-app://diagrams`) loads; a web page does not (the
//   shell's `will-frame-navigate`, `main/shell/externalLinks.ts`, and its
//   policy's `frame-src`, `index.html`). The web page's server is never
//   asked.
// - A `<webview>` exists only in the document itself: in a frame of it (the
//   diagrams frame) the element is not one (Electron's own rule, pinned
//   here against an upgrade).
// - The default session grants a page nothing it asks for by itself
//   (`main/shell/defaultPermissions.ts`).
//
//   scripts/with-xvfb.sh node test/app/shell-security.mjs   (after the build)
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-sec-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);

// The web page a frame must not load: it says when it is asked.
let asked = 0;
const web = createServer((_req, res) => {
  asked += 1;
  res.writeHead(200, { "content-type": "text/html" });
  res.end("<title>web</title><p>a web page");
});
await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
const webUrl = `http://127.0.0.1:${String(web.address().port)}/framed`;

const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1200, 800],
});

/** A CDP session on one target. */
async function cdp(url) {
  const ws = new WebSocket(url);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  ws.onmessage = (event) => {
    const m = JSON.parse(event.data);
    const waiting = pending.get(m.id);
    if (waiting === undefined) return;
    pending.delete(m.id);
    if (m.error) waiting.reject(new Error(JSON.stringify(m.error)));
    else waiting.resolve(m.result);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params }));
    });
  return {
    async evaluate(expression) {
      const r = await send("Runtime.evaluate", {
        expression,
        awaitPromise: true,
        returnByValue: true,
      });
      if (r.exceptionDetails)
        throw new Error(JSON.stringify(r.exceptionDetails));
      return r.result.value;
    },
    close: () => ws.close(),
  };
}

const targets = async () =>
  (await fetch(`http://127.0.0.1:${String(port)}/json/list`)).json();

async function until(what, check, timeout = 20_000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const value = await check().catch(() => undefined);
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out: ${what}`);
    await sleep(250);
  }
}

const failures = [];
async function check(name, run) {
  try {
    await run();
    console.log(`ok - ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`not ok - ${name}\n  ${String(error.stack ?? error)}`);
  }
}

try {
  const page = await until("the window's document", async () =>
    (await targets()).find(
      (t) => t.type === "page" && t.url.includes("index.html"),
    ),
  );
  const doc = await cdp(page.webSocketDebuggerUrl);
  await until("the document drawn", () =>
    doc.evaluate("document.querySelector('[data-region]') !== null"),
  );

  await check(
    "a frame in the document loads the diagrams frame and never a web page",
    async () => {
      await doc.evaluate(`(() => {
        for (const [id, src] of [["web", ${JSON.stringify(webUrl)}], ["diagrams", "devhub-app://diagrams/mermaid-frame.html"]]) {
          const frame = document.createElement("iframe");
          frame.id = "probe-" + id;
          frame.src = src;
          document.body.append(frame);
        }
        return true;
      })()`);
      const diagrams = await until("the diagrams frame loaded", async () =>
        (await targets()).find(
          (t) =>
            t.type === "iframe" &&
            t.url.startsWith("devhub-app://diagrams/mermaid-frame.html"),
        ),
      );
      await sleep(1500);
      assert.equal(asked, 0, "the web page's server was never asked");
      assert.equal(
        (await targets()).some((t) => t.url.startsWith(webUrl)),
        false,
        "no frame shows the web page",
      );

      // S2: a frame of the document has no <webview>.
      const frame = await cdp(diagrams.webSocketDebuggerUrl);
      const kind = await frame.evaluate(
        `typeof document.createElement("webview").getWebContentsId`,
      );
      frame.close();
      assert.equal(kind, "undefined", "no webview in a frame of the document");
      // ...while the document has one (the check means something).
      assert.equal(
        await doc.evaluate(
          `typeof document.createElement("webview").getWebContentsId`,
        ),
        "function",
      );
    },
  );

  await check(
    "the default session grants the document nothing it asks for by itself",
    async () => {
      for (const name of ["geolocation", "notifications", "camera"]) {
        const state = await doc.evaluate(
          `navigator.permissions.query({ name: ${JSON.stringify(name)} }).then((s) => s.state)`,
        );
        assert.notEqual(state, "granted", name);
      }
      const asked = await doc.evaluate(`new Promise((done) =>
        navigator.geolocation.getCurrentPosition(() => done("granted"), (e) => done("refused " + e.code), { timeout: 3000 }))`);
      assert.match(asked, /^refused 1$/u, "PERMISSION_DENIED");
    },
  );
  doc.close();
} catch (error) {
  failures.push(String(error));
  console.log(`not ok - ${String(error.stack ?? error)}`);
} finally {
  app.stop();
  web.close();
  if (failures.length === 0)
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  else console.log(`the run's files: ${root}`);
}
if (failures.length > 0) {
  console.log(`${String(failures.length)} failed`);
  process.exit(1);
}
