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
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { basename } from "node:path";
import {
  newRun,
  until,
  windowOf,
  originOf,
  sendPage,
} from "../harness/drive.mjs";

const run = await newRun("dh-side-");
const { paths, port } = run;
const { check } = run;
const { targets, drawn, workspaceNamed, openLink } = windowOf(port);
const web = createServer((req, res) => {
  sendPage(res, `<title>page ${req.url}</title><p>a page ${req.url}</p>`);
});
const site = await originOf(web);

const app = await run.start();

try {
  const doc = await drawn();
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
            await host.getKnownAddresses(1);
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
      app.cli([paths.workspaceA], paths.workspaceA);
      await sleep(1500);
      const workspaceA = await workspaceNamed(basename(paths.workspaceA));
      await openLink(`${site}/a`, workspaceA);
      await until("the browser's page", async () =>
        (await targets()).some((t) => t.url === `${site}/a`),
      );
      const before = await askEverySide();
      assert.ok(before.length >= 1, "a right area answers once shown");

      app.cli([paths.workspaceB], paths.workspaceB);
      await sleep(1500);
      const workspaceB = await workspaceNamed(basename(paths.workspaceB));
      await openLink(`${site}/b`, workspaceB);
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
      await openLink(`${site}/c`, workspaceB);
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
        for (const id of ids) await window.devhub.pageHost(id).getKnownAddresses(1).catch((e) => { throw new Error(id + ": " + e.message); });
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
  await run.threw(error);
} finally {
  run.end();
}
