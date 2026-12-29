// What the window's document may frame and be granted, in the real app:
// DevHub from this checkout on the harness profile (`test/harness/app.mjs`).
//
// - A frame put in the document loads only DevHub's own frames: the
//   diagrams frame (`devhub-app://diagrams`) loads; a web page does not (the
//   shell's `will-frame-navigate`, `main/shell/externalLinks.ts`, and its
//   policy's `frame-src`, `index.html`). The web page's server is never
//   asked.
// - No `<webview>` exists in the document or any frame of it: a browser
//   tab's page is a view main lays over the window (`main/browser/tabViews.ts`).
// - The default session grants a page nothing it asks for by itself
//   (`main/shell/defaultPermissions.ts`).
//
//   scripts/with-xvfb.sh node test/app/shell-security.mjs   (after the build)
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  cdp,
  newRun,
  until,
  windowOf,
  originOf,
  sendPage,
} from "../harness/drive.mjs";

const run = await newRun("dh-sec-");
const { port } = run;
const { check } = run;
const { targets, drawn } = windowOf(port);
// The web page a frame must not load: it says when it is asked.
let asked = 0;
const web = createServer((_req, res) => {
  asked += 1;
  sendPage(res, "<title>web</title><p>a web page");
});
const webUrl = `${await originOf(web)}/framed`;

await run.start({
  size: [1200, 800],
});

try {
  const doc = await drawn();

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

      // S2: neither a frame of the document nor the document has a <webview>.
      const frame = await cdp(diagrams.webSocketDebuggerUrl);
      const kind = await frame.evaluate(
        `typeof document.createElement("webview").getWebContentsId`,
      );
      frame.close();
      assert.equal(kind, "undefined", "no webview in a frame of the document");
      assert.equal(
        await doc.evaluate(
          `typeof document.createElement("webview").getWebContentsId`,
        ),
        "undefined",
        "no webview in the document",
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
  await run.threw(error);
} finally {
  run.end();
}
