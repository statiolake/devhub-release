// A right area's requests keep working while the window's document loads frames
// and pages of its own. Each loads in the document without it starting over;
// main taking that for the document starting over would end every region it had
// mounted (`RegionInstances.restart`), and leave the document asking for a
// right area main no longer knows.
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
import { DIAGRAMS_PAGE } from "../../src/model/origins.ts";

const run = await newRun();
const { paths, port } = run;
const { check } = run;
const { targets, drawn, workspaceNamed, openLink } = windowOf(port);
const web = createServer((req, res) => {
  sendPage(res, `<title>page ${req.url}</title><p>a page ${req.url}</p>`);
});
const site = await originOf(web);

const ANY_PAGE = "00000000-0000-4000-8000-000000000001";
const app = await run.start();

try {
  const doc = await drawn();
  // The mark is gone if the document ever starts over.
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
  /** Every right area main answers for, by instance. */
  const askEverySide = () =>
    doc.evaluate(`(async () => {
      const ask = async (id) => {
        const side = await Promise.race([
          (async () => {
            const host = window.devhub.pageHost(id);
            // Refused of an id main never made, never answered of one it ended.
            await host.getKnownAddresses("${ANY_PAGE}");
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
        frame.src = ${JSON.stringify(DIAGRAMS_PAGE)};
        frame.style.display = "none";
        document.body.append(frame);
        return true;
      })()`);
      await until("the frame loaded", async () =>
        (await targets()).some((t) => t.url.startsWith(DIAGRAMS_PAGE)),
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
      for (const [id, workspaceId] of before)
        assert.ok(
          after.some(([one, its]) => one === id && its === workspaceId),
          `right area ${String(id)} (${workspaceId}) still answers: ${JSON.stringify(after)}`,
        );
      assert.ok(after.length >= 2, `two right areas: ${JSON.stringify(after)}`);
      assert.deepEqual(await raised(), [], "no region failure raised");
      const shown = await doc.evaluate(`(async () => {
        const ids = ${JSON.stringify(after.map(([id]) => id))};
        for (const id of ids) await window.devhub.pageHost(id).getKnownAddresses("${ANY_PAGE}").catch((e) => { throw new Error(id + ": " + e.message); });
        return true;
      })()`);
      assert.equal(shown, true);
      // A message has no answer: a throw in main for it is an uncaught
      // exception, and ends DevHub.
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
