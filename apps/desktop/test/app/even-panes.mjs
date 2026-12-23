// The panes of a row share its width evenly as panes come and go, and a
// pane that only came and went leaves the row as it was
// (`docs/decisions/layout.md`, "A row is evened as panes come and go"): DevHub from this checkout
// on the harness profile (`test/harness/app.mjs`), a page of the built-in
// browser opened beside a terminal as a link opens it, the seams dragged
// with X's pointer, the widths read off the window. While the panes travel,
// no pane's page is drawn over another's (`docs/pane-motion.md`).
//
//   scripts/with-xvfb.sh node test/app/even-panes.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isShellDocument, startApp, freePort } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-even-"));
const paths = makeProfile(root);
const port = await freePort();

const web = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  res.end(`<title>page ${req.url}</title><p>page ${req.url}</p>`);
});
await new Promise((resolve) => web.listen(0, "127.0.0.1", resolve));
const site = `http://127.0.0.1:${String(web.address().port)}`;

const app = await startApp(paths, {
  port,
  logPath: join(root, "app.log"),
  size: [1600, 900],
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
    await sleep(100);
  }
}

const xdotool = (...args) =>
  execFileSync("xdotool", args, { env: process.env }).toString();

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

// Each frame, every page drawn and the part of it that is seen: its box
// (as its transform has it now) less its clip. Read in a task after the
// frame's callbacks, which write the clip (`window/paneGlide.ts`). A browser
// page's place is not one of them: its view is placed at once.
const SAMPLER = `(() => {
  const m = (window.__evenPanes = { frames: [] });
  const seen = (el) => {
    const b = el.getBoundingClientRect();
    const [top = 0, right = top, bottom = top, left = right] =
      (/inset\\(([^)]*?)(?: round|\\))/.exec(el.style.clipPath)?.[1] ?? "").trim().split(/\\s+/).filter(Boolean).map(Number.parseFloat);
    return [b.left + left, b.top + top, b.right - right, b.bottom - bottom];
  };
  const loop = () => requestAnimationFrame(() => setTimeout(() => {
    m.frames.push([...document.querySelectorAll(".region[data-region='page']:not([data-of='browser'])")]
      .filter((p) => p.closest("[data-hidden]") === null && p.getClientRects().length > 0)
      .map((p) => [p.dataset.of + " " + (p.querySelector("[data-pane]")?.dataset.pane ?? ""), p.getAnimations().length > 0, ...seen(p)]));
    loop();
  }, 0));
  loop();
  return true;
})()`;

try {
  const page = await until("the window's document", async () =>
    (await targets()).find(isShellDocument),
  );
  const doc = await cdp(page.webSocketDebuggerUrl);
  await until("the document drawn", () =>
    doc.evaluate("document.querySelector('[data-region]') !== null"),
  );
  app.cli([paths.workspaceA], paths.workspaceA);
  const workspace = await until("the Workspace's row", () =>
    doc.evaluate(
      `[...document.querySelectorAll(".sidebar-context-button[data-workspace-id]")]
        .find((b) => b.textContent.trim() === "alpha")?.dataset.workspaceId`,
    ),
  );
  app.cli(
    ["--tell", "pane", "tab", "new", "--workspace", paths.workspaceA],
    paths.workspaceA,
  );

  /** A pane command, as the Workspace's tree runs it. */
  const act = (...words) =>
    doc.evaluate(
      `window.devhub.paneAct(${JSON.stringify(workspace)}, ${JSON.stringify(words)}).then(() => true)`,
    );
  /** The panes of the tab on screen, left to right then down: id and size. */
  const panes = () =>
    doc.evaluate(`[...document.querySelectorAll(".pane-edge")]
      .filter((e) => e.closest("[data-hidden]") === null)
      .map((e) => { const b = e.getBoundingClientRect(); return { id: e.dataset.pane, x: b.x, y: b.y, width: Math.round(b.width), height: Math.round(b.height) }; })
      .filter((one) => one.width > 0)
      .sort((a, b) => a.x - b.x || a.y - b.y)`);
  /** Whether a pane is on its way: a late frame leaves it where it was, which is no rest. */
  const moving = () =>
    doc.evaluate(
      `[...document.querySelectorAll(".pane-edge")].some((e) => e.getAnimations().length > 0)`,
    );
  /** The panes once there are `count` and nothing moves. */
  const settled = async (count) => {
    let last = "";
    return until(
      `${String(count)} panes at rest`,
      async () => {
        if (await moving()) return undefined;
        const now = await panes();
        const said = JSON.stringify(now);
        const still = said === last;
        last = said;
        return still && now.length === count ? now : undefined;
      },
      15_000,
    ).catch(async (error) => {
      throw new Error(`${error.message}; the panes: ${last}`);
    });
  };
  const widths = (all) => all.map((one) => one.width);
  const even = (sizes, what) =>
    assert.ok(
      Math.max(...sizes) - Math.min(...sizes) <= 1,
      `${what}: ${sizes.join(", ")}`,
    );
  const near = (sizes, wanted, what) =>
    assert.ok(
      sizes.length === wanted.length &&
        sizes.every((one, i) => Math.abs(one - wanted[i]) <= 1),
      `${what}: ${sizes.join(", ")}, where they were ${wanted.join(", ")}`,
    );
  /** A page opened as a link in the Workspace is: beside the pane with the keys. */
  const openPage = (path) =>
    doc.evaluate(
      `window.devhub.openLink(${JSON.stringify(`${site}${path}`)}, ${JSON.stringify({ page: workspace })}).then(() => true)`,
    );
  /** The seam after pane `index` dragged by `dx` with X's pointer. */
  const drag = async (index, dx) => {
    const seam = await doc.evaluate(`(() => {
      const all = [...document.querySelectorAll(".pane-border")]
        .filter((e) => e.closest("[data-hidden]") === null)
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.height > r.width)
        .sort((a, b) => a.x - b.x);
      const r = all[${String(index)}];
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    const geometry = Object.fromEntries(
      xdotool("getwindowfocus", "getwindowgeometry", "--shell")
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
    const to = (x) =>
      xdotool(
        "mousemove",
        "--sync",
        String(Math.round(Number(geometry.X) + x)),
        String(Math.round(Number(geometry.Y) + seam.y)),
      );
    to(seam.x);
    await sleep(200);
    xdotool("mousedown", "1");
    try {
      for (const part of [0.25, 0.5, 0.75, 1]) {
        await sleep(40);
        to(seam.x + dx * part);
      }
    } finally {
      xdotool("mouseup", "1");
    }
    await sleep(300);
  };

  await settled(1);
  await doc.evaluate(SAMPLER);
  let first;
  await check("three terminals opened in a row are even", async () => {
    await act("split", "right");
    await settled(2);
    await act("split", "right");
    const now = await settled(3);
    console.log(`  ${widths(now).join(", ")}`);
    first = now[0].id;
    even(widths(now), "three terminals");
  });

  await check(
    "a page opened beside one of them and closed, three times over: even with it and without it",
    async () => {
      for (let round = 1; round <= 3; round += 1) {
        await act("focus", first);
        await openPage(`/${String(round)}`);
        const open = await settled(4);
        console.log(`  open ${String(round)}: ${widths(open).join(", ")}`);
        const made = open[1].id;
        await act("close", made);
        const closed = await settled(3);
        console.log(`  close ${String(round)}: ${widths(closed).join(", ")}`);
        even(widths(open), `with the page, time ${String(round)}`);
        even(widths(closed), `without it, time ${String(round)}`);
      }
    },
  );

  await check(
    "sizes the person dragged are back when the page that came is gone",
    async () => {
      await drag(0, 180);
      const dragged = widths(await settled(3));
      console.log(`  dragged: ${dragged.join(", ")}`);
      assert.ok(dragged[0] - dragged[1] > 300, "the seam was dragged");
      await act("focus", first);
      await openPage("/dragged");
      const open = await settled(4);
      even(widths(open), "with the page");
      await act("close", open[1].id);
      near(widths(await settled(3)), dragged, "without it");
    },
  );

  await check(
    "a seam dragged while the page is there: closed, the row is even, no pane left small",
    async () => {
      await act("focus", first);
      await openPage("/widened");
      const open = await settled(4);
      // The page made wide at the cost of the pane it was opened beside.
      await drag(0, -120);
      const widened = await settled(4);
      assert.ok(widths(widened)[0] < widths(open)[0] - 100, "it was dragged");
      await act("close", open[1].id);
      even(widths(await settled(3)), "without it");
    },
  );

  await check(
    "a pane split the other way: only its column's heights are shared, the widths stay",
    async () => {
      const row = widths(await settled(3));
      await act("focus", first);
      await act("split", "down");
      await settled(4);
      await act("split", "down");
      const five = await settled(5);
      const column = five.filter((one) => one.width === five[0].width);
      const left = five.filter((one) => one.x === five[0].x);
      even(
        left.map((one) => one.height),
        "the column's heights",
      );
      assert.equal(left.length, 3, JSON.stringify(five));
      near(
        [left[0].width, ...widths(five.filter((one) => one.x !== five[0].x))],
        row,
        `the row's widths (${String(column.length)} as wide as the first)`,
      );
      await act("close", left[2].id);
      even(
        (await settled(4))
          .filter((one) => one.x === five[0].x)
          .map((one) => one.height),
        "the heights of the two left",
      );
    },
  );

  await check(
    "while they travelled no page was drawn over another",
    async () => {
      const frames = await doc.evaluate("window.__evenPanes.frames");
      let moving = 0;
      const over = [];
      for (const [at, frame] of frames.entries()) {
        if (frame.some((one) => one[1])) moving += 1;
        for (const [i, a] of frame.entries())
          for (const b of frame.slice(i + 1)) {
            const w = Math.min(a[4], b[4]) - Math.max(a[2], b[2]);
            const h = Math.min(a[5], b[5]) - Math.max(a[3], b[3]);
            if (w > 2 && h > 2)
              over.push(
                `frame ${String(at)}: ${a[0]} and ${b[0]} by ${w.toFixed(1)} x ${h.toFixed(1)}`,
              );
          }
      }
      assert.ok(moving > 0, "some frame was seen with a pane on its way");
      assert.deepEqual(
        over.slice(0, 12),
        [],
        `${String(over.length)} overlaps`,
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
