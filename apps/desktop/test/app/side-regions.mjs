// A right area's requests keep working while the window's document loads
// frames and pages of its own: DevHub from
// this checkout on the harness profile (`test/harness/app.mjs`).
//
// The built-in browser opened from a link, a second Workspace's, and a frame
// put in the document (the diagrams frame, an extension's) each load in the
// document without it starting over; main must not take that for the
// document starting over and end every region it had mounted
// (`RegionInstances.restart`), which left the document asking for a right
// area main no longer knew: "there is no side region N in the window",
// raised to the person at every request after.
//
//   scripts/with-xvfb.sh node test/app/side-regions.mjs   (after the build)
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { isShellDocument, startApp, freePort } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-side-"));
const paths = makeProfile(root);
const port = await freePort();

const web = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<title>page ${req.url}</title><p>a page ${req.url}</p>`);
});
await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
const site = `http://127.0.0.1:${String(web.address().port)}`;

const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1400, 900],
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

async function until(what, check, timeout = 30_000) {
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
    (await targets()).find(isShellDocument),
  );
  const doc = await cdp(page.webSocketDebuggerUrl);
  await until("the document drawn", () =>
    doc.evaluate("document.querySelector('[data-region]') !== null"),
  );
  // Every notice the person is shown, as the document hears them; and a
  // mark that is gone if the document ever starts over.
  await doc.evaluate(`(() => {
    window.__seen = [];
    window.__stayed = true;
    window.devhub.notices.onNotices((notices) => {
      for (const one of notices.notices ?? notices)
        window.__seen.push(JSON.stringify(one));
    });
    return true;
  })()`);
  const raised = () =>
    doc.evaluate(`window.__seen.filter((one) => /region/.test(one))`);
  /**
   * Every right area main answers for, by instance: each id asked what it
   * draws (one main ended is never answered, and one it never made is
   * refused; neither is in the list).
   */
  const askEverySide = () =>
    doc.evaluate(`(async () => {
      const ask = async (id) => {
        const side = await Promise.race([
          (async () => {
            const host = window.devhub.pageHost(id);
            // Refused of an id main never made, never answered of one it ended.
            await host.getKnownAddresses(0);
            return new Promise((heard) => host.onPageHost(heard));
          })(),
          new Promise((done) => setTimeout(() => done(undefined), 1500)),
        ]).catch(() => undefined);
        return side === undefined ? undefined : [id, side.workspaceId ?? "?"];
      };
      const ids = Array.from({ length: 60 }, (_, i) => i + 1);
      return (await Promise.all(ids.map(ask))).filter((one) => one !== undefined);
    })()`);

  await check(
    "a link opened in the built-in browser, in two Workspaces, and frames put in the document leave every right area answering",
    async () => {
      /** A Workspace's id, from its Sidebar row. */
      const idOf = (folder) =>
        until(`${basename(folder)}'s row`, () =>
          doc.evaluate(`[...document.querySelectorAll(".sidebar-context-button[data-workspace-id]")]
            .find((b) => b.textContent.trim() === ${JSON.stringify(basename(folder))})?.dataset.workspaceId`),
        );
      // A link opened as a page of the Workspace named: a browser tab is
      // a page of that Workspace's tree, which gives it its port.
      const openIn = (url, workspaceId) =>
        doc.evaluate(
          `window.devhub.openLink(${JSON.stringify(url)}, ${JSON.stringify({ page: workspaceId })}).then(() => true)`,
        );
      app.cli([paths.workspaceA], paths.workspaceA);
      await sleep(1500);
      const workspaceA = await idOf(paths.workspaceA);
      await openIn(`${site}/a`, workspaceA);
      await until("the browser's page", async () =>
        (await targets()).some((t) => t.url === `${site}/a`),
      );
      const before = await askEverySide();
      assert.ok(before.length >= 1, "a right area answers once shown");

      app.cli([paths.workspaceB], paths.workspaceB);
      await sleep(1500);
      const workspaceB = await idOf(paths.workspaceB);
      await openIn(`${site}/b`, workspaceB);
      await until("the second browser's page", async () =>
        (await targets()).some((t) => t.url === `${site}/b`),
      );
      await doc.evaluate(`(() => {
        const frame = document.createElement("iframe");
        frame.src = "devhub-app://diagrams/mermaid-frame.html";
        frame.style.display = "none";
        document.body.append(frame);
        return true;
      })()`);
      await until("the frame loaded", async () =>
        (await targets()).some((t) =>
          t.url.startsWith("devhub-app://diagrams/"),
        ),
      );
      await openIn(`${site}/c`, workspaceB);
      await until("the third page", async () =>
        (await targets()).some((t) => t.url === `${site}/c`),
      );
      await sleep(1000);

      assert.equal(
        await doc.evaluate("window.__stayed === true"),
        true,
        "the document never started over",
      );
      const after = await askEverySide();
      // Every right area answered before still does, by the same instance.
      for (const [id, workspaceId] of before)
        assert.ok(
          after.some(([one, its]) => one === id && its === workspaceId),
          `right area ${String(id)} (${workspaceId}) still answers: ${JSON.stringify(after)}`,
        );
      assert.ok(after.length >= 2, `two right areas: ${JSON.stringify(after)}`);
      assert.deepEqual(await raised(), [], "no region failure raised");
      // Still works: a request of the right area on screen is answered.
      const shown = await doc.evaluate(`(async () => {
        const ids = ${JSON.stringify(after.map(([id]) => id))};
        for (const id of ids) await window.devhub.pageHost(id).getKnownAddresses(0).catch((e) => { throw new Error(id + ": " + e.message); });
        return true;
      })()`);
      assert.equal(shown, true);
      // A right area's message (no answer: a throw in main for it was an
      // uncaught exception, and DevHub ended) for every instance the
      // document had: the app is still there, and still answers.
      await doc.evaluate(`(() => {
        for (const id of ${JSON.stringify([...before, ...after].map(([id]) => id))})
          window.devhub.pageHost(id).startPageHostPages();
        return true;
      })()`);
      await sleep(1500);
      assert.equal(app.child.exitCode, null, "DevHub is still running");
      assert.equal(app.child.signalCode, null, "DevHub is still running");
      assert.ok(
        (await askEverySide()).length >= 2,
        "the right areas still answer",
      );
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
