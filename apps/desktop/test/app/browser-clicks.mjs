// A press on the built-in browser's page reaches the page, through the
// window's own hit-testing, in every state a person reaches it in: DevHub
// from this checkout on the harness profile (`test/harness/app.mjs`).
//
// The input is X's, as a person's mouse gives it (`xdotool`), at the
// window's point: the window system routes it to whatever is there, the
// tab's view over the document (`main/browser/tabViews.ts`) or the
// document's own controls, never into the page itself, which would go round
// whatever sits over it. The page records each press it gets.
//
//   scripts/with-xvfb.sh node test/app/browser-clicks.mjs   (after the build)
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startApp } from "../harness/app.mjs";
import { makeProfile } from "../harness/profile.mjs";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const root = mkdtempSync(join(tmpdir(), "dh-click-"));
const paths = makeProfile(root);
const port = 9400 + Math.floor(Math.random() * 400);

// A page that keeps every press it gets, and says so in its title.
const web = createServer((req, res) => {
  res.writeHead(200, { "content-type": "text/html" });
  if (req.url.startsWith("/opener"))
    return res.end(`<title>opener</title><body style="margin:0;height:100vh">
      <button id=open style="position:fixed;left:10px;top:10px" onclick="window.open('/popup','p','width=300,height=200')">open</button>
      <script>window.presses=[];addEventListener('pointerdown',e=>presses.push([e.clientX|0,e.clientY|0]),true)</script>`);
  if (req.url.startsWith("/popup"))
    return res.end(`<title>popup</title><p>popup</p>`);
  res.end(`<title>page ${req.url}</title>
    <body style="margin:0;height:100vh;background:#def">
    <p>page ${req.url}</p>
    <script>window.presses=[];addEventListener('pointerdown',e=>presses.push([e.clientX|0,e.clientY|0]),true)</script>`);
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
    send,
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
    (await targets()).find(
      (t) => t.type === "page" && t.url.includes("index.html"),
    ),
  );
  const doc = await cdp(page.webSocketDebuggerUrl);
  await until("the document drawn", () =>
    doc.evaluate("document.querySelector('[data-region]') !== null"),
  );

  /**
   * The page at `url` shown in the window now: the box of the page slot its
   * view is laid to. A browser tab is a place of the Workspace's tree, so
   * several pages can be on screen at once, each at its place: the slot is
   * the one shown whose size is the page's (its view is laid to it).
   */
  const shownBox = async (url) => {
    const target = (await targets()).find((t) => t.url === url);
    if (target === undefined) return undefined;
    const session = await cdp(target.webSocketDebuggerUrl);
    const seen = await session.evaluate(
      "[document.visibilityState, innerWidth, innerHeight]",
    );
    session.close();
    if (seen[0] !== "visible") return undefined;
    return doc.evaluate(`(() => {
      const slots = [...document.querySelectorAll(".browser-page-slot")]
        .filter((one) => one.closest("[data-hidden]") === null)
        .map((one) => one.getBoundingClientRect());
      window.__shownSlots = slots.map((r) => [Math.round(r.width), Math.round(r.height)]);
      const r = slots.find((one) => Math.round(one.width) === ${String(seen[1])} && Math.round(one.height) === ${String(seen[2])});
      if (r === undefined || r.width === 0 || r.height === 0) return undefined;
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    })()`);
  };
  /** What the document draws at a point, for the failure's message. */
  const topAt = (x, y) =>
    doc.evaluate(`(() => {
      const e = document.elementFromPoint(${x}, ${y});
      if (e === null) return "nothing";
      const region = e.closest("[data-region]")?.dataset.region ?? "-";
      return e.tagName.toLowerCase() + (e.id ? "#" + e.id : "") + "." + [...e.classList].join(".") + " in " + region;
    })()`);
  /**
   * What the document drew last is on the screen: a mark added now has been
   * presented (Element Timing's `renderTime`), not two
   * `requestAnimationFrame`s, which can pass before the frame is
   * (`test/browser`, `presented`).
   */
  const presented = () =>
    doc.evaluate(`new Promise((done) => {
      const mark = document.createElement("div");
      mark.textContent = "·";
      mark.style.cssText = "position:fixed;left:0;bottom:0;font-size:8px;line-height:8px;pointer-events:none";
      mark.setAttribute("elementtiming", "presented");
      const seen = new PerformanceObserver((list) => {
        if (!list.getEntries().some((one) => one.element === mark && one.renderTime > 0)) return;
        seen.disconnect();
        mark.remove();
        done(true);
      });
      seen.observe({ type: "element" });
      document.body.append(mark);
    })`);
  /** X input, as a person's pointer and keyboard give it. */
  const xdotool = (...args) =>
    execFileSync("xdotool", args, { env: process.env }).toString();
  /** Where the window's content is on the screen. */
  const windowAt = () => {
    const geometry = Object.fromEntries(
      xdotool("getwindowfocus", "getwindowgeometry", "--shell")
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
    return { x: Number(geometry.X), y: Number(geometry.Y) };
  };
  /**
   * A press and release at the window's (x, y), as the mouse gives it: the
   * pointer comes there first, and the press waits for what that move drew
   * to be on the screen, as a person presses what they see.
   */
  const press = async (x, y) => {
    const at = windowAt();
    xdotool(
      "mousemove",
      "--sync",
      String(Math.round(at.x + x)),
      String(Math.round(at.y + y)),
    );
    await presented();
    xdotool("click", "1");
  };
  /** The presses the page at `url` got. */
  const pressesOf = async (url) => {
    const target = (await targets()).find((t) => t.url === url);
    if (target === undefined) return undefined;
    const session = await cdp(target.webSocketDebuggerUrl);
    const presses = await session.evaluate("window.presses ?? null");
    session.close();
    return presses;
  };
  /** The page at `url` is shown, and a press in its middle reaches it. */
  const pressReaches = async (url, what) => {
    const box = await until(`${what}: the page shown`, () =>
      shownBox(url),
    ).catch(async (error) => {
      // What the document has of every page and every browser place.
      throw new Error(
        `${error.message}; slots ${await doc.evaluate("JSON.stringify(window.__shownSlots ?? null)")}; places ${await doc.evaluate(`JSON.stringify([...document.querySelectorAll(".region[data-of='browser']")].map((one) => [one.hasAttribute("data-hidden"), Math.round(one.getBoundingClientRect().width)]))`)}; pages ${await doc.evaluate(`JSON.stringify([...document.querySelectorAll(".region[data-region='page']")].map((one) => [one.dataset.of, one.hasAttribute("data-hidden"), one.style.width]))`)}`,
      );
    });
    const x = Math.round(box.x + box.width / 2);
    const y = Math.round(box.y + box.height / 2);
    const before = (await pressesOf(url))?.length ?? 0;
    await press(x, y);
    const got = await until(
      `${what}: the press reached the page`,
      async () => ((await pressesOf(url))?.length ?? 0) > before,
      4_000,
    ).catch(async (error) => {
      throw new Error(
        `${error.message}; at (${x}, ${y}) the document has ${await topAt(x, y)}, slots ${await doc.evaluate("JSON.stringify(window.__shownSlots ?? null)")}`,
      );
    });
    assert.ok(got);
  };
  /**
   * The id of the Workspace whose Sidebar row reads `name`: a link opened
   * with no Workspace of its own goes to Scratch (`linkRoute.ts`), so a link
   * is opened as one clicked in that Workspace's page.
   */
  const workspaceOf = (name) =>
    until(`${name}'s row`, () =>
      doc.evaluate(`[...document.querySelectorAll(".sidebar-context-button[data-workspace-id]")]
        .find((b) => b.textContent.trim() === ${JSON.stringify(name)})?.dataset.workspaceId`),
    );
  let workspace;
  const open = async (url) => {
    await doc.evaluate(
      `window.devhub.openLink(${JSON.stringify(url)}, ${JSON.stringify({ page: workspace })}).then(() => true)`,
    );
    await until(`${url} loaded`, async () =>
      (await targets()).some((t) => t.url === url),
    );
    await sleep(500);
  };

  await check("the first page opened in a Workspace", async () => {
    app.cli([paths.workspaceA], paths.workspaceA);
    workspace = await workspaceOf("alpha");
    await sleep(1500);
    await open(`${site}/a`);
    await pressReaches(`${site}/a`, "first open");
  });

  await check("a second tab", async () => {
    await open(`${site}/a2`);
    await pressReaches(`${site}/a2`, "second tab");
  });

  await check("another Workspace's page, and back", async () => {
    app.cli([paths.workspaceB], paths.workspaceB);
    workspace = await workspaceOf("beta");
    await sleep(1500);
    await open(`${site}/b`);
    await pressReaches(`${site}/b`, "Workspace B");
    app.cli([paths.workspaceA], paths.workspaceA);
    workspace = await workspaceOf("alpha");
    await sleep(1500);
    // The link again: A's tab showing it is brought forward, not opened anew.
    await open(`${site}/a2`);
    await pressReaches(`${site}/a2`, "back to A");
  });

  await check("after the pointer rested on a divider and left it", async () => {
    const divider = await doc.evaluate(`(() => {
      const d = document.querySelector(".pane-border, .sidebar-resize-handle");
      if (d === null) return undefined;
      const r = d.getBoundingClientRect();
      return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
    })()`);
    if (divider !== undefined) {
      await doc.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: divider.x,
        y: divider.y,
      });
      await sleep(200);
    }
    await pressReaches(`${site}/a2`, "after a divider's hover");
  });

  await check(
    "after a divider was dragged, and after a drag the window's blur ended",
    async () => {
      /** The first divider drawn: where its middle is. */
      const grab = () =>
        doc.evaluate(`(() => {
        const d = [...document.querySelectorAll(".pane-border, .sidebar-resize-handle")]
          .map((e) => e.getBoundingClientRect())
          .find((r) => r.width > 0 && r.height > 0);
        return d === undefined ? undefined : { x: d.x + d.width / 2, y: d.y + d.height / 2 };
      })()`);
      const shielded = () =>
        doc.evaluate(
          "[...document.body.classList].filter((one) => one.startsWith('is-resizing'))",
        );
      // What the document heard of each drag, for a failure's message: its
      // pointer events and focus, and the shield's class as it changed.
      await doc.evaluate(`(() => {
        const heard = (window.__dragHeard = []);
        const t0 = performance.now();
        const at = () => Math.round(performance.now() - t0);
        const name = (e) => e instanceof Element ? e.tagName.toLowerCase() + "." + [...e.classList].join(".") : String(e?.constructor?.name);
        for (const type of ["pointerover", "pointerdown", "pointermove", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture", "blur", "focus"])
          window.addEventListener(type, (e) => heard.push(at() + " " + type + " " + name(e.target) + (e.clientX === undefined ? "" : " (" + e.clientX + "," + e.clientY + ")")), true);
        new MutationObserver(() => heard.push(at() + " body " + [...document.body.classList].filter((c) => c.startsWith("is-resizing")).join(" "))).observe(document.body, { attributes: true, attributeFilter: ["class"] });
        return true;
      })()`);
      /**
       * The mouse, as a person's: a move while the button is held carries
       * it (`button` and `buttons`), as every motion event of a real drag
       * does. A move sent as no button held is a hover: Chromium ends the
       * press's pointer capture on it, and the divider lets go.
       */
      const mouse = (type, x, y, held) =>
        doc.send("Input.dispatchMouseEvent", {
          type,
          x,
          y,
          button: type === "mouseMoved" && !held ? "none" : "left",
          buttons: held ? 1 : 0,
          clickCount: type === "mouseMoved" ? 0 : 1,
        });
      /**
       * A divider taken and moved by `dx`: the pointer on it, drawn lit
       * under it before the press (a person presses what they see), then
       * one move. The divider follows the pointer, and the pages are
       * shielded from the drag; a failure says what the document heard.
       */
      const drag = async (dx) => {
        const from = await until("a divider", grab);
        const heardBefore = await doc.evaluate("window.__dragHeard.length");
        await mouse("mouseMoved", from.x, from.y, false);
        await presented();
        await mouse("mousePressed", from.x, from.y, true);
        await mouse("mouseMoved", from.x + dx, from.y, true);
        const shield = await shielded();
        const now = await grab();
        if (
          shield.length === 0 ||
          now === undefined ||
          Math.abs(now.x - (from.x + dx)) > 1
        ) {
          const heard = await doc.evaluate(
            `JSON.stringify(window.__dragHeard.slice(${String(heardBefore)}))`,
          );
          assert.fail(
            `the drag shields the pages and the divider follows: pressed at (${String(from.x)}, ${String(from.y)}) on ${await topAt(from.x, from.y)}, moved by ${String(dx)}; the shield ${JSON.stringify(shield)}, the divider at ${JSON.stringify(now)}; the document heard ${heard}`,
          );
        }
        return { x: from.x + dx, y: from.y };
      };
      const end = await drag(-30);
      await mouse("mouseReleased", end.x, end.y, false);
      await until("the shield gone after the release", async () =>
        (await shielded()).length === 0 ? true : undefined,
      );
      await pressReaches(`${site}/a2`, "after a divider's drag");
      // A drag the window's blur interrupts (the release never comes).
      const held = await drag(20);
      await doc.evaluate("window.dispatchEvent(new Event('blur')), true");
      await until("the shield gone after the blur", async () =>
        (await shielded()).length === 0 ? true : undefined,
      );
      await mouse("mouseReleased", held.x, held.y, false);
      await pressReaches(`${site}/a2`, "after a drag the blur ended");
    },
  );

  await check("after a frame loaded in the document", async () => {
    await doc.evaluate(`(() => {
      const f = document.createElement("iframe");
      f.src = "devhub-app://diagrams/mermaid-frame.html";
      f.style.display = "none";
      document.body.append(f);
      return true;
    })()`);
    await sleep(1000);
    await pressReaches(`${site}/a2`, "after a frame load");
  });

  /** The middle of the first element `selector` matches (and `text` reads). */
  const middleOf = (selector, text, over) =>
    doc.evaluate(`(() => {
      const over = ${JSON.stringify(over ?? null)};
      const e = [...document.querySelectorAll(${JSON.stringify(selector)})]
        // Not in a region put away: it keeps its layout, drawn under.
        .filter((one) => one.closest("[data-hidden]") === null && one.getBoundingClientRect().width > 0)
        // In the place over \`over\` (a page's box), when one is named.
        .filter((one) => {
          if (over === null) return true;
          const r = one.closest(".region")?.getBoundingClientRect();
          const x = over.x + over.width / 2;
          const y = over.y + over.height / 2;
          return r !== undefined && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
        })
        .find((one) => ${JSON.stringify(text ?? null)} === null || one.textContent.trim() === ${JSON.stringify(text ?? null)} || one.getAttribute("aria-label")?.startsWith(${JSON.stringify(text ?? null)}));
      if (e === undefined) return undefined;
      const r = e.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) return undefined;
      return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
    })()`);
  /** A real press on what `selector` (and `text`) names. */
  const pressOn = async (what, selector, text, over) => {
    const at = await until(what, () => middleOf(selector, text, over));
    await press(at.x, at.y);
  };
  /** Something `selector` names is drawn (the document keeps some hidden). */
  const shownIn = (selector) =>
    doc.evaluate(
      `[...document.querySelectorAll(${JSON.stringify(selector)})].some((e) => e.closest("[data-hidden]") === null && e.getBoundingClientRect().width > 0)`,
    );
  /** Esc, as the person presses it: to whatever has the keys. */
  const escape = () => xdotool("key", "Escape");

  await check("a toast over the page, then closed", async () => {
    // A failure the document did not catch is a toast (`raiseFailure`).
    await doc.evaluate(
      "void Promise.reject(new Error('a toast over the page')), true",
    );
    await until("the toast", () => shownIn(".toast"));
    // Where the window leaves it no room beside the page, it stands over
    // it, in the float layer, and the page is its still
    // (`toasts/besidePages.ts`, `window/floats.ts`): the toast is drawn and
    // pressed, and the page takes presses once it is gone.
    await pressOn("the toast's close", ".toast-close");
    await until("the toast gone", async () => !(await shownIn(".toast")));
    await pressReaches(`${site}/a2`, "after the toast closed");
  });

  // DevHub's menus are native ones main puts up (`contextMenu.ts`): over
  // everything, and holding X's pointer and keys while up. So this one is
  // dismissed with X's Esc and the page pressed through X: a menu still up
  // would take that press.
  await check("a menu over the page, then dismissed", async () => {
    await pressOn("the new-tab menu's button", ".browser-new-more");
    await sleep(700);
    escape();
    await sleep(400);
    const box = await until("the page shown", () => shownBox(`${site}/a2`));
    const window = Object.fromEntries(
      xdotool("getwindowfocus", "getwindowgeometry", "--shell")
        .trim()
        .split("\n")
        .map((line) => line.split("=")),
    );
    const url = `${site}/a2`;
    const before = (await pressesOf(url))?.length ?? 0;
    xdotool(
      "mousemove",
      "--sync",
      String(Math.round(Number(window.X) + box.x + box.width / 2)),
      String(Math.round(Number(window.Y) + box.y + box.height / 2)),
      "click",
      "1",
    );
    await until(
      "an X press on the page after the menu reached it",
      async () => ((await pressesOf(url))?.length ?? 0) > before,
      4_000,
    );
  });

  await check("a popover over the page, then dismissed", async () => {
    await pressOn("the notifications button", ".title-bar-notifications");
    await until("the notifications sheet", () => shownIn("[role=dialog]"));
    escape();
    await until(
      "the sheet gone",
      async () => !(await shownIn("[role=dialog]")),
    ).catch(async (error) => {
      throw new Error(
        `${error.message}; drawn: ${await doc.evaluate(`JSON.stringify([...document.querySelectorAll("[role=dialog]")].filter((e) => e.closest("[data-hidden]") === null && e.getBoundingClientRect().width > 0).map((e) => e.className + " " + (e.getAttribute("aria-label") ?? "")))`)}, keys at ${await doc.evaluate("document.activeElement?.tagName + '.' + document.activeElement?.className")}`,
      );
    });
    await pressReaches(`${site}/a2`, "after the popover");
  });

  await check(
    "a comment picked on the page, the page still pressed",
    async () => {
      const box = await until("the page shown", () => shownBox(`${site}/a2`));
      // Its own place's: another tab of the browser is on screen beside it.
      await pressOn("the pick button", "button", "要素にコメント", box);
      await until("picking", () => shownIn(".browser-comments-picking"));
      const before = (await pressesOf(`${site}/a2`))?.length ?? 0;
      // A pick: DevHub's, not the page's. The page is lower now: what the
      // pane says about picking is drawn above it.
      const picked = await until("the page shown while picking", () =>
        shownBox(`${site}/a2`),
      );
      await press(Math.round(picked.x + 40), Math.round(picked.y + 20));
      // Its pin is the page's overlay's, drawn only over a page an Agent
      // operates (`pageOverlay/`): what the person picked is in the drawer.
      await until("a comment in the drawer", () =>
        shownIn(".browser-comments li, .browser-comment"),
      ).catch(async (error) => {
        const page = ((await pressesOf(`${site}/a2`))?.length ?? 0) - before;
        throw new Error(
          `${error.message}; the page itself got ${String(page)} press(es) while the drawer said it was picking`,
        );
      });
      escape();
      await until(
        "picking stopped",
        async () => !(await shownIn(".browser-comments-picking")),
      );
      await pressReaches(`${site}/a2`, "with a comment on it");
    },
  );

  // The right area's own tabs are gone: a tab of the Workspace's tree
  // with something else in front of the page, then back.
  await check("another tab of the tree was in front first", async () => {
    const act = (words) =>
      doc.evaluate(
        `window.devhub.paneAct(${JSON.stringify(workspace)}, ${JSON.stringify(words)}).then(() => true)`,
      );
    await act(["tab", "new", "--focus"]);
    await until(
      "the page put away",
      async () => (await shownBox(`${site}/a2`)) === undefined,
    );
    await act(["tab", "prev"]);
    await pressReaches(`${site}/a2`, "after another tab was in front");
  });

  await check("a popup opened by the page, and its opener after", async () => {
    await open(`${site}/opener`);
    await pressReaches(`${site}/opener`, "the opener");
  });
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
