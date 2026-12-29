// The keys and an extension page's web frame (`docs/extensions.md`, "Web
// frames"): DevHub from this checkout on the harness profile
// (`test/harness/app.mjs`), with an extension of this file's own whose page is
// one frame, installed before the start as Settings installs one.
//
// The frame is a document of its own, in a process of its own: a key typed
// in it goes to its widget, and a press in it is not the window's document's
// to hear. So what is judged here is the way there, and every key and press
// is X's, as a person's keyboard and mouse give them (`xdotool`). One given
// by CDP says nothing: `Input.dispatchKeyEvent` passes main's
// `before-input-event` by, where DevHub's chords are read. CDP only reads:
// the window's document, and the frame, whose script keeps what it is given.
//
// - The page opened by its command has the keys in its frame, and a letter
//   typed is the frame's.
// - DevHub's chords work from there and none of their keys reaches the
//   frame: to the pane beside it and back, the command line (what is typed
//   right after `<D-q>:` is the line's too), the pane closed.
// - `<Esc><Esc>` gives the keys back to the page, `<CR>` goes in again.
// - `page.reveal` brings the page back from another tab, with the keys in its
//   frame, the same document as before: it was off screen, never closed. While
//   it was, its document said so (`document.hidden`) and it could not take the
//   keys.
// - A press in the frame makes its pane the focused one; so does a press in
//   an HTML preview, a frame that runs no script, in the Editor's Markdown
//   preview.
//
//   scripts/with-xvfb.sh node test/app/extension-frame-keys.mjs   (after the build)
import {
  COMMAND_LINE,
  COMMAND_LINE_FIELD,
  PLAIN_SPACES,
} from "../harness/onScreen.mjs";
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { appendFileSync, cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { asked } from "../../out/main/extensions/approval.js";
import {
  EXTENSION_ASSET,
  installExtension,
} from "../../out/main/extensions/install.js";
import { ExtensionLock } from "../../out/main/extensions/lock.js";
import { makeTgz } from "../../src/main/extensions/tgz.fixture.ts";
import { sha256Hex } from "../../src/model/sha256.ts";
import {
  key,
  newRun,
  pointAt,
  type,
  until,
  windowOf,
  xdotool,
} from "../harness/drive.mjs";

const run = await newRun("dh-frame-", { firstEnds: true });
const { root, paths, port } = run;
const { check } = run;
const { inDocument, inTarget } = windowOf(port);
const REPOSITORY = "example/frames";
const TAG = "v1.0.0";

/**
 * The extension: a page that is one frame, and a command that reveals it.
 * The frame keeps the letters typed in it, its `<Esc>`s and its presses.
 */
const ASSET = makeTgz([
  {
    name: "manifest.json",
    body: JSON.stringify({
      name: "frames",
      title: "Frames",
      version: TAG.slice(1),
      apiVersion: 5,
      activation: [],
      command: { palette: [{ id: "reveal", title: "Frames: Reveal" }] },
      page: { title: "Frames" },
      parts: { ui: { main: "dist/ui.js", capabilities: ["page"] } },
    }),
  },
  { name: "dist/", type: "5", mode: 0o755 },
  {
    name: "dist/ui.js",
    body: `let page;
export function activate(ctx) {
  ctx.pages.onOpen((opened) => {
    page = opened;
    page.render([{ type: "frame", id: "typed", source: { page: "index.html" } }]);
  });
  ctx.commands.register("reveal", () => {
    page.reveal();
  });
}
`,
  },
  { name: "page/", type: "5", mode: 0o755 },
  {
    name: "page/index.html",
    body: `<!doctype html>
<title>typed</title>
<body style="margin:0;height:100vh">
<p>typed: <output></output></p>
<script>
  window.got = { letters: "", escapes: 0, presses: 0 };
  addEventListener("keydown", (event) => {
    if (event.key.length === 1) got.letters += event.key;
    if (event.key === "Escape") got.escapes += 1;
    document.querySelector("output").textContent = got.letters;
  });
  addEventListener("pointerdown", () => (got.presses += 1));
</script>
`,
  },
]);

/**
 * `ASSET` installed under `root` and allowed, by what Settings ▸ Extensions
 * runs (`main/extensions/install.ts`), from a `gh` that answers for the
 * release: DevHub loads an extension installed and allowed already without
 * asking GitHub.
 */
async function installed(root) {
  const said = (value) =>
    Promise.resolve({
      code: 0,
      stdout: value === undefined ? "" : JSON.stringify(value),
      stderr: "",
    });
  const gh = (args) => {
    if (args[0] === "api")
      return said({ tag_name: TAG, draft: false, immutable: true });
    if (args[1] === "download") {
      writeFileSync(
        join(args[args.indexOf("--dir") + 1], EXTENSION_ASSET),
        ASSET,
      );
      return said();
    }
    assert.equal(args[1], "verify-asset");
    return said({
      verificationResult: {
        statement: {
          subject: [
            {
              name: EXTENSION_ASSET,
              digest: { sha256: sha256Hex(readFileSync(args[3])) },
            },
          ],
          predicateType: "https://in-toto.io/attestation/release/v0.1",
          predicate: { repository: REPOSITORY, tag: TAG },
        },
      },
    });
  };
  const lock = new ExtensionLock(join(root, "lock.json"));
  const { manifest } = await installExtension(
    { root, lock, gh, others: () => [] },
    { repository: REPOSITORY, tag: TAG },
  );
  lock.recordApproval(REPOSITORY, asked(manifest));
}

const extensions = join(root, "extensions");
await installed(extensions);
appendFileSync(
  paths.settings,
  `\n[extensions."${REPOSITORY}"]\nversion = "${TAG}"\n`,
);
writeFileSync(
  join(paths.workspaceA, "preview.md"),
  "# Preview\n\n```html\n<p>a page of its own</p>\n```\n",
);
const app = await run.start({
  size: [1200, 800],
  seed: (userData) =>
    cpSync(extensions, join(userData, "extensions"), { recursive: true }),
});

const FRAME = ".page-host-page iframe";
const PREVIEW = ".devhub-editor-preview iframe";

/** Where the window's document has the keys, and what is on screen. */
const STATE = `(() => {
  const at = document.activeElement;
  const shown = [...document.querySelectorAll(".region[data-region='page']:not([data-hidden]) .pane-page")];
  const line = document.querySelector(${JSON.stringify(COMMAND_LINE)});
  const field = line?.querySelector(${JSON.stringify(COMMAND_LINE_FIELD)});
  // The line typed in: the one the field shows (those above are history).
  const box = field?.getBoundingClientRect();
  const typed = [...(field?.querySelectorAll(".view-line") ?? [])].find((one) => {
    const at = one.getBoundingClientRect();
    return at.top >= box.top - 1 && at.bottom <= box.bottom + 1;
  });
  const preview = document.querySelector(${JSON.stringify(PREVIEW)});
  return {
    // What has the document's focus, and the kind of page it is in.
    on: at === null ? null : at.tagName.toLowerCase() + "." + (at.getAttribute("class") ?? ""),
    within: at?.closest(".pane-page")?.dataset.of ?? null,
    frame: at !== null && at.matches(${JSON.stringify(FRAME)}),
    page: at !== null && at.matches(".page-host-page"),
    // The panes on screen, and the focused one, by the tree.
    shown: shown.map((one) => one.dataset.of),
    chosen: shown.filter((one) => one.dataset.focused !== undefined).map((one) => ({ of: one.dataset.of, pane: one.dataset.pane })),
    preview: preview === null || preview.getBoundingClientRect().width === 0 ? null : preview.closest(".pane-page")?.dataset.pane,
    line: line === null ? null : {
      keys: field.contains(at),
      text: (typed?.textContent ?? "")${PLAIN_SPACES},
    },
  };
})()`;

/** What the page's frame was given, and whether the keys are in it. */
const inFrame = (expression) =>
  inTarget(
    (t) => t.type === "iframe" && t.url.startsWith("devhub-frame://"),
    expression,
  );
const frame = () =>
  inFrame(
    "({ ...window.got, keys: document.hasFocus(), hidden: document.hidden })",
  );

/** The document and the frame once `is` holds of them; one that never comes says both. */
const sees = (what, is, timeout = 15_000) => {
  let now;
  return until(
    what,
    async () => {
      now = { ...(await inDocument(STATE)), inFrame: await frame() };
      return now.shown !== undefined && is(now) && now;
    },
    timeout,
    async () => `now ${JSON.stringify(now)}`,
  );
};

/** The one focused pane on screen is a page of the kind `of`. */
const chosen = (now, of) => now.chosen.length === 1 && now.chosen[0].of === of;
const inTheFrame = (now) =>
  now.frame && now.inFrame?.keys === true && chosen(now, "page");
const inATerminal = (now) =>
  now.within === "terminal" && chosen(now, "terminal");

/** A letter typed now is the frame's, and the last it was given. */
async function typedInTheFrame(letter) {
  const { letters } = (await sees("the keys in the frame", inTheFrame)).inFrame;
  type(letter);
  await sees(
    `${letter} in the frame`,
    (now) => now.inFrame?.letters === letters + letter,
  );
}

/** `<D-q>:`, `line` typed in it, and `<CR>`. */
async function typedLine(line) {
  key("super+q", "colon");
  await sees("the command line, with the keys", (now) => now.line?.keys);
  type(line);
  await sees(`${line} in the line`, (now) => now.line?.text === line);
  key("Return");
  await sees("the line closed", (now) => now.line === null);
}

/** A press in the middle of what is on screen of the element `selector` names. */
async function press(selector) {
  const at = await inDocument(`(() => {
    const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();
    return {
      x: (Math.max(0, box.left) + Math.min(innerWidth, box.right)) / 2,
      y: (Math.max(0, box.top) + Math.min(innerHeight, box.bottom)) / 2,
    };
  })()`);
  pointAt(at.x, at.y);
  // What the move drew is on screen before the press, as a person sees it.
  await sleep(300);
  xdotool("click", "1");
}

try {
  const A = paths.workspaceA;
  app.cli([A], root);
  app.newTab(A);
  await sees("the Workspace's terminal, with the keys", inATerminal, 30_000);

  await check(
    "the page opened by its command has the keys in its frame, and a letter typed is the frame's",
    async () => {
      await typedLine(`show_page:${REPOSITORY}`);
      const now = await sees("the keys in the frame", inTheFrame, 30_000);
      assert.deepEqual(now.shown.toSorted(), ["page", "terminal"]);
      assert.equal(now.inFrame.letters, "");
      await typedInTheFrame("a");
      await typedInTheFrame("b");
    },
  );

  await check(
    "a pane chord works from the frame, and brings the keys back into it",
    async () => {
      const before = (await frame()).letters;
      key("super+q", "h");
      const now = await sees("the keys in the terminal", inATerminal);
      assert.equal(now.inFrame.letters, before, "the frame was given a chord");
      key("super+q", "l");
      await typedInTheFrame("c");
    },
  );

  await check(
    "the command line opens from the frame with the keys, and closes back into it",
    async () => {
      const before = (await frame()).letters;
      key("super+q", "colon");
      await sees("the command line, with the keys", (now) => now.line?.keys);
      type("xyz");
      const now = await sees(
        "xyz in the line",
        (seen) => seen.line?.text === "xyz",
      );
      assert.equal(
        now.inFrame.letters,
        before,
        "the frame was given what was typed in the line",
      );
      key("ctrl+c");
      await sees("the line closed", (seen) => seen.line === null);
      await typedInTheFrame("d");
    },
  );

  await check(
    "<Esc><Esc> gives the keys back to the same page, and <CR> goes in again",
    async () => {
      const before = (await frame()).escapes;
      key("Escape", "Escape");
      const now = await sees(
        "the keys on the page",
        (seen) => seen.page && !seen.inFrame?.keys && chosen(seen, "page"),
      );
      assert.equal(
        now.inFrame.escapes,
        before + 1,
        "the first <Esc> alone is the frame's",
      );
      key("Return");
      await typedInTheFrame("e");
    },
  );

  await check(
    "page.reveal shows the page from another tab, with the keys in its frame",
    async () => {
      const { letters } = await frame();
      key("super+q", "h");
      await sees("the keys in the terminal", inATerminal);
      key("super+q", "C");
      await sees(
        "a tab with a terminal alone",
        (now) =>
          inATerminal(now) && now.shown.length === 1 && now.inFrame.hidden,
      );
      // Off screen it hears nothing and takes nothing, asked by its own
      // script too.
      await inFrame("window.focus()");
      await sleep(300);
      type("z");
      const away = await sees("the keys still in the terminal", inATerminal);
      assert.equal(away.inFrame.letters, letters, "a hidden frame had a key");
      await typedLine(`ext:${REPOSITORY}:reveal`);
      const back = await sees(
        "the page on screen",
        (now) =>
          inTheFrame(now) && now.shown.length === 2 && !now.inFrame.hidden,
      );
      assert.equal(back.inFrame.letters, letters, "the frame was loaded again");
      await typedInTheFrame("f");
    },
  );

  await check(
    "a press in the frame makes its pane the focused one, with the keys in it",
    async () => {
      key("super+q", "h");
      const before = await sees("the keys in the terminal", inATerminal);
      await press(FRAME);
      const now = await sees("the page's pane chosen", inTheFrame);
      assert.equal(now.inFrame.presses, before.inFrame.presses + 1);
      await typedInTheFrame("g");
    },
  );

  await check("the pane is closed by its chord, from the frame", async () => {
    key("super+q", "x");
    await sees(
      "the terminal alone, with the keys, and the frame gone",
      (now) =>
        inATerminal(now) && now.shown.length === 1 && now.inFrame === undefined,
    );
  });

  await check(
    "a press in an HTML preview makes its pane the focused one, and a pane chord works from it",
    async () => {
      app.cli(["preview.md"], A);
      const editor = await sees(
        "the file in the Editor, with the keys",
        (now) => now.within === "editor" && chosen(now, "editor"),
        30_000,
      );
      await typedLine("toggle_markdown_preview");
      const beside = await sees(
        "the preview's frame beside it",
        (now) =>
          typeof now.preview === "string" &&
          chosen(now, "editor") &&
          now.chosen[0].pane !== now.preview,
        30_000,
      );
      await press(PREVIEW);
      await sees(
        "the preview's pane chosen",
        (now) => now.chosen[0]?.pane === beside.preview,
      );
      key("super+q", "h");
      await sees(
        "the Editor's pane chosen",
        (now) => now.chosen[0]?.pane === editor.chosen[0].pane,
      );
    },
  );

  // Last, the one check with a time limit in it: main holds these keys for the
  // line for `LANDING_BOUND_MS` at the most (`main/shell/heldKeys.ts`).
  await check(
    "what is typed right after the command line's chord in the frame is the line's",
    async () => {
      await typedLine(`show_page:${REPOSITORY}`);
      await sees("the page again, with the keys", inTheFrame, 30_000);
      xdotool("key", "--delay", "0", "super+q", "colon", "x", "y", "z");
      const now = await sees(
        "xyz in the line",
        (seen) => seen.line?.keys && seen.line.text === "xyz",
      );
      assert.equal(now.inFrame.letters, "", "the frame was given one of them");
    },
  );
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
