// What the window's document may frame and be granted, in the real app: DevHub's
// own frames alone (`main/shell/externalLinks.ts`, and `index.html`'s
// `frame-src`), no `<webview>` anywhere (`docs/browser.md`), and of the default
// session nothing a page asks for by itself
// (`main/shell/defaultPermissions.ts`).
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
import { DIAGRAMS_PAGE } from "../../src/model/origins.ts";

const run = await newRun();
const { port } = run;
const { check } = run;
const { targets, drawn } = windowOf(port);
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
        for (const [id, src] of [["web", ${JSON.stringify(webUrl)}], ["diagrams", ${JSON.stringify(DIAGRAMS_PAGE)}]]) {
          const frame = document.createElement("iframe");
          frame.id = "probe-" + id;
          frame.src = src;
          document.body.append(frame);
        }
        return true;
      })()`);
      const diagrams = await until("the diagrams frame loaded", async () =>
        (await targets()).find(
          (t) => t.type === "iframe" && t.url.startsWith(DIAGRAMS_PAGE),
        ),
      );
      await sleep(1500);
      assert.equal(asked, 0, "the web page's server was never asked");
      assert.equal(
        (await targets()).some((t) => t.url.startsWith(webUrl)),
        false,
        "no frame shows the web page",
      );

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
