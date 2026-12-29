// The title bar's Back and Forward, pressed as a person presses them:
// DevHub from this checkout on the
// harness profile (`test/harness/app.mjs`), a folder opened, a file opened
// beside its terminal (the keys in the Editor), a second tab, another
// Workspace, a tab closed — and after each, the real button clicked with
// the pointer (X input through `xdotool`) for as long as it is enabled.
// The rule under test is the one definition in `AppModel.samePlace`:
// **an arrow is enabled exactly when pressing it changes the place on
// screen, and every press does.** A press that leaves the window showing
// what it showed fails here, as does a walk back and forward again that
// does not end where it began.
//
//   scripts/with-xvfb.sh node test/app/history-back.mjs   (after the build)
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { trustUnder } from "../harness/app.mjs";
import { key, newRun, pointAt, until, windowOf } from "../harness/drive.mjs";
import { treeShown } from "../harness/onScreen.mjs";

const run = await newRun("dh-back-");
const { root, paths, port } = run;
const { check } = run;
const { inDocument } = windowOf(port);
const app = await run.start({
  size: [1200, 800],
  // Everything under the run's root trusted, as Settings ▸ Trust would
  // have it: the Agent starts without asking (as `quit-fuzz.mjs` does).
  seed: (userData) => {
    trustUnder(userData, root);
  },
});

/**
 * The place on screen, as the document draws it: the areas that are shown
 * (a Workspace's tree, and the page of each pane of the tab on screen),
 * and the two arrows.
 */
const READ = `(() => {
  const arrow = (label) => {
    const button = document.querySelector("button[aria-label='" + label + "']");
    if (button === null) return undefined;
    const box = button.getBoundingClientRect();
    return {
      enabled: !button.disabled,
      x: box.x + box.width / 2,
      y: box.y + box.height / 2,
    };
  };
  return {
    place: [...document.querySelectorAll(".region:not([data-hidden])")]
      .map((region) => region.dataset.regionKey)
      // The Editor's own region draws nothing: its windows are pages.
      .filter((key) => key !== undefined && key !== "sidebar" && !key.startsWith("editor:"))
      .sort()
      .join(" "),
    back: arrow("戻る"),
    forward: arrow("進む"),
  };
})()`;

/** The screen once it has stopped moving: two readings alike. */
async function settled() {
  let last = await inDocument(READ);
  for (let tries = 0; tries < 40; tries += 1) {
    await sleep(300);
    const now = await inDocument(READ);
    if (
      now !== undefined &&
      last !== undefined &&
      now.back !== undefined &&
      JSON.stringify(now) === JSON.stringify(last)
    )
      return now;
    last = now;
  }
  throw new Error("the window never settled");
}

/**
 * One arrow pressed for as long as it is enabled: each press must change
 * the place on screen. The places it went through.
 */
async function walk(direction) {
  const places = [];
  for (let presses = 0; ; presses += 1) {
    assert.ok(
      presses < 20,
      `${direction} never ran out: ${places.join(" → ")}`,
    );
    const before = await settled();
    const arrow = before[direction];
    if (!arrow.enabled) return places;
    pointAt(arrow.x, arrow.y, "click", "1");
    await sleep(600);
    const after = await settled();
    assert.notEqual(
      after.place,
      before.place,
      `${direction} was enabled and pressing it changed nothing on screen (${before.place}), after ${places.join(" → ")}`,
    );
    places.push(after.place);
  }
}

/** Back to the end and Forward to the end: every press moves, and the walk ends where it began. */
async function backAndForward(name, least) {
  await check(name, async () => {
    const start = await settled();
    assert.ok(start.back.enabled, "Back is not enabled");
    const back = await walk("back");
    assert.ok(
      back.length >= least,
      `Back went through ${String(back.length)} places, fewer than ${String(least)}: ${back.join(" → ")}`,
    );
    const forward = await walk("forward");
    assert.equal(forward.length, back.length, "Forward's steps are not Back's");
    assert.equal((await settled()).place, start.place);
  });
}

const shows = (selector) =>
  inDocument(
    `[...document.querySelectorAll(${JSON.stringify(selector)})].some((el) => el.getBoundingClientRect().width > 0)`,
  );
const TERMINAL = ".region[data-of='terminal']:not([data-hidden])";
const pages = async () =>
  (await settled()).place.split(" ").filter((key) => key.startsWith("page:"))
    .length;

try {
  const A = paths.workspaceA;
  const B = paths.workspaceB;
  writeFileSync(join(A, "back.txt"), "one\n");
  // Scratch starts with nothing: its terminal, as the person starts one.
  app.cli(["--tell", "pane", "tab", "new", "--workspace", "scratch"], root);
  await until("the window's first terminal", () => shows(TERMINAL));

  // A folder opened, and its terminal started: one place, not two.
  app.cli([A], root);
  await until("A's tree", () => shows(treeShown(A)));
  app.newTab(A);
  await until("A's terminal", () => shows(TERMINAL));
  await backAndForward("a folder just opened: one press of Back leaves it", 1);

  // A file opened from it: the Editor beside the terminal, with the keys.
  app.cli(["back.txt"], A);
  await until("the Editor", () =>
    shows(".region[data-of='editor']:not([data-hidden]) .view-lines"),
  );
  await sleep(1500);
  await backAndForward("with the keys in the Editor beside the terminal", 1);

  // A second tab (\`Cmd+Q C\`, the same), from the Editor.
  key("super+q");
  key("C");
  await until(
    "the second tab alone on screen",
    async () => (await pages()) === 1,
  );
  await backAndForward(
    "from a second tab: the first tab, then out of the folder",
    2,
  );

  // Another Workspace, and back through both tabs of the first, twice.
  app.cli([B], root);
  await until("B's tree", () => shows(treeShown(B)));
  app.newTab(B);
  await until("B's terminal", () => shows(TERMINAL));
  await backAndForward("from another Workspace", 3);

  // One press back is the first Workspace's second tab; closed
  // (`Cmd+Q x`), it is no place any more, and what is left of the history
  // still moves at every press.
  await check(
    "after a tab is closed: every enabled press still moves",
    async () => {
      const from = await settled();
      pointAt(from.back.x, from.back.y, "click", "1");
      await until(
        "A's second tab",
        async () => shows(treeShown(A)) && (await pages()) === 1,
      );
      key("super+q");
      key("x");
      await until("A's first tab", async () => (await pages()) === 2);
      const back = await walk("back");
      assert.ok(back.length >= 1, "Back went nowhere");
      await walk("forward");
      await walk("back");
    },
  );
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
