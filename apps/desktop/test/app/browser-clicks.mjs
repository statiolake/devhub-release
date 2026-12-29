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
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import {
  cdp,
  newRun,
  pointAt,
  until,
  windowOf,
  windowPlace,
  xdotool,
  originOf,
} from "../harness/drive.mjs";
import { presented } from "../harness/onScreen.mjs";

const run = await newRun("dh-click-");
const { paths, port } = run;
const { check } = run;
const { targets, drawn, workspaceNamed, paneAct, openLink } = windowOf(port);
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
const site = await originOf(web);

const app = await run.start();

try {
  const doc = await drawn();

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
   * A press and release at the window's (x, y), as the mouse gives it: the
   * pointer comes there first, and the press waits for what that move drew
   * to be on the screen, as a person presses what they see.
   */
  const press = async (x, y) => {
    pointAt(x, y);
    await doc.evaluate(presented());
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
  /** What `presses` does reaches the page at `url`. */
  const reaches = async (url, what, presses) => {
    const before = (await pressesOf(url))?.length ?? 0;
    await presses();
    return until(
      `${what}: the press reached the page`,
      async () => ((await pressesOf(url))?.length ?? 0) > before,
      4_000,
    );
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
    const got = await reaches(url, what, () => press(x, y)).catch(
      async (error) => {
        throw new Error(
          `${error.message}; at (${x}, ${y}) the document has ${await topAt(x, y)}, slots ${await doc.evaluate("JSON.stringify(window.__shownSlots ?? null)")}`,
        );
      },
    );
    assert.ok(got);
  };
  let workspace;
  /** A pane command, as the Workspace's tree runs it. */
  const act = (words) => paneAct(workspace, words);
  const open = async (url) => {
    await openLink(url, workspace);
    await until(`${url} loaded`, async () =>
      (await targets()).some((t) => t.url === url),
    );
    await sleep(500);
  };

  await check("the first page opened in a Workspace", async () => {
    app.cli([paths.workspaceA], paths.workspaceA);
    workspace = await workspaceNamed("alpha");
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
    workspace = await workspaceNamed("beta");
    await sleep(1500);
    await open(`${site}/b`);
    await pressReaches(`${site}/b`, "Workspace B");
    app.cli([paths.workspaceA], paths.workspaceA);
    workspace = await workspaceNamed("alpha");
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
    "a divider dragged while the page has the keys: it follows the mouse, stays where it is let go, and the page has them again",
    async () => {
      const url = `${site}/a2`;
      /** Where the middle of the first divider `selector` draws is. */
      const middle = (selector) =>
        doc.evaluate(`(() => {
        const d = [...document.querySelectorAll(${JSON.stringify(selector)})]
          .filter((e) => e.closest("[data-hidden]") === null)
          .map((e) => e.getBoundingClientRect())
          .find((r) => r.width > 0 && r.height > 0);
        return d === undefined ? undefined : { x: d.x + d.width / 2, y: d.y + d.height / 2 };
      })()`);
      // What the document heard of each drag, for a failure's message: its
      // pointer events and focus.
      await doc.evaluate(`(() => {
        const heard = (window.__dragHeard = []);
        const name = (e) => e instanceof Element ? e.tagName.toLowerCase() + "." + [...e.classList].join(".") : String(e?.constructor?.name);
        for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel", "gotpointercapture", "lostpointercapture", "blur", "focus"])
          window.addEventListener(type, (e) => heard.push(Math.round(performance.now()) + " " + type + " " + name(e.target) + (e.clientX === undefined ? "" : " (" + e.clientX + "," + e.clientY + ")")), true);
        return true;
      })()`);
      const pageSays = async (expression) => {
        const target = (await targets()).find((t) => t.url === url);
        const session = await cdp(target.webSocketDebuggerUrl);
        const said = await session.evaluate(expression);
        session.close();
        return said;
      };
      // A terminal beside the page: the tree's seam is between them.
      const places = () =>
        doc.evaluate(
          `[...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page[data-pane]")].map((e) => e.dataset.pane)`,
        );
      const were = await places();
      await act(["split", "right", "--focus"]);
      const beside = await until("a terminal beside the page", async () =>
        (await places()).find((one) => !were.includes(one)),
      );
      await until("the tree's seam", () => middle(".pane-border"));
      // More than once: what the press does to the focus is a race. And
      // with a document that is busy from the press on: it hears the last
      // move and the release one after the other.
      for (const selector of [".pane-border", ".sidebar-resize-handle"])
        for (const [dx, busy] of [
          [40, false],
          [-30, false],
          [30, false],
          [-40, false],
          [40, true],
          [-40, true],
        ]) {
          await pressReaches(url, `before ${selector} is dragged`);
          await until("the page has the keys", () =>
            pageSays("document.hasFocus()"),
          );
          const presses = (await pressesOf(url)).length;
          const from = await middle(selector);
          const at = windowPlace();
          const to = (x) =>
            xdotool(
              "mousemove",
              "--sync",
              String(Math.round(at.x + x)),
              String(Math.round(at.y + from.y)),
            );
          to(from.x);
          await doc.evaluate(presented());
          const heardBefore = await doc.evaluate("window.__dragHeard.length");
          const follows = async (when) => {
            const now = await until(
              `${selector} ${when}`,
              async () => {
                const seen = await middle(selector);
                return Math.abs(seen.x - (from.x + dx)) <= 1 ? seen : undefined;
              },
              2_000,
            ).catch(() => undefined);
            if (now !== undefined) return;
            assert.fail(
              `${selector} pressed at ${String(from.x)} and moved by ${String(dx)}${busy ? ", the document busy," : ""} is at ${String((await middle(selector)).x)} ${when}; the document heard ${await doc.evaluate(`JSON.stringify(window.__dragHeard.slice(${String(heardBefore)}))`)}`,
            );
          };
          if (busy)
            await doc.evaluate(
              `document.addEventListener("pointerdown", () => setTimeout(() => { const until = performance.now() + 500; while (performance.now() < until); }), { once: true, capture: true }), true`,
            );
          xdotool("mousedown", "1");
          try {
            for (const part of [0.25, 0.5, 0.75, 1]) {
              if (!busy) await sleep(30);
              to(from.x + dx * part);
            }
            if (!busy) await follows("while it is held");
          } finally {
            xdotool("mouseup", "1");
          }
          await sleep(busy ? 800 : 300);
          await follows("once let go");
          assert.equal(
            (await pressesOf(url)).length,
            presses,
            "the page heard nothing of the drag",
          );
          await until("the page has the keys again", () =>
            pageSays("document.hasFocus()"),
          ).catch(async (error) => {
            throw new Error(
              `${error.message}: ${selector} moved by ${String(dx)}${busy ? ", the document busy" : ""}; the window's document ${(await doc.evaluate("document.hasFocus()")) ? "has" : "has not"} the focus, at ${await doc.evaluate("document.activeElement?.tagName + '.' + document.activeElement?.className")}; it heard ${await doc.evaluate(`JSON.stringify(window.__dragHeard.slice(${String(heardBefore)}))`)}`,
            );
          });
        }
      await act(["close", beside]);
      await until(
        "the terminal gone",
        async () => (await middle(".pane-border")) === undefined,
      );
      await pressReaches(url, "after a divider's drag");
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

  await check(
    "the address pressed while the page has the keys takes them, each time",
    async () => {
      const url = `${site}/a2`;
      // More than once: main says the page let go of the keys before or
      // after the press reaches the document.
      for (let time = 1; time <= 5; time += 1) {
        await pressReaches(url, `before the address is pressed (${time})`);
        const at = await until("the address", () =>
          middleOf(".browser-address input"),
        );
        await press(at.x, at.y);
        await sleep(300);
        xdotool("type", "zz");
        await until(`press ${time}: what is typed is in the address`, () =>
          doc.evaluate(
            `document.activeElement?.closest(".browser-address") != null && document.activeElement.value.includes("zz")`,
          ),
        );
        xdotool("key", "Escape");
      }
    },
  );
  /**
   * A real press on what `selector` (and `text`) names, once it has come to
   * rest: it is where it was a moment ago. A person presses what they see,
   * and a notice over a page is seen once the page is its still.
   */
  const pressOn = async (what, selector, text, over) => {
    let was;
    const at = await until(what, async () => {
      const now = await middleOf(selector, text, over);
      const rests = now !== undefined && now.x === was?.x && now.y === was.y;
      was = now;
      return rests ? now : undefined;
    });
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
    const url = `${site}/a2`;
    await reaches(url, "an X press on the page after the menu", () => {
      pointAt(box.x + box.width / 2, box.y + box.height / 2, "click", "1");
    });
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

  // What the window's ground says where no page is shown is pressed too.
  await check("a Workspace that could not be opened is closed", async () => {
    await doc.evaluate(
      `void window.devhub.openBranchWorkspace(${JSON.stringify({ kind: "local", path: paths.workspaceA })}, "no..branch", true), true`,
    );
    const close = "ワークスペースを閉じる";
    await pressOn("its close button", ".surface button", close);
    await until(
      "it is gone",
      async () => (await middleOf(".surface button", close)) === undefined,
      4_000,
    );
  });
  doc.close();
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
