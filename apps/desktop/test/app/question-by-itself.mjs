// A question that comes up by itself takes nothing the person was already doing
// (`docs/window-and-pages.md`, "The keyboard"). The case is the trust question,
// in a folder nobody has trusted yet; keys are X's (`xdotool`).
import { setTimeout as sleep } from "node:timers/promises";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { folderTrustPath } from "../harness/app.mjs";
import { key, newRun, until, windowOf, xdotool } from "../harness/drive.mjs";
import { treeShown, COMPOSER_FIELD } from "../harness/onScreen.mjs";

const run = await newRun({
  firstEnds: true,
  seen: async () => JSON.stringify(await now()),
});
const { root, paths, port } = run;
const { check } = run;
const { inDocument } = windowOf(port);
let trustFile;
const app = await run.start({
  size: [1200, 800],
  seed: (userData) => {
    trustFile = folderTrustPath(userData);
  },
});

const READ = `(() => {
  const list = document.querySelector(".trust-review-list");
  const agent = document.querySelector(".region[data-of='agent']:not([data-hidden])");
  const composer = agent?.querySelector("${COMPOSER_FIELD}") ?? null;
  return {
    up: list !== null,
    waits: list?.closest("[data-waits]") != null,
    // On its content, where no key is an answer: not on a button of it.
    onContent: list !== null && list === document.activeElement,
    // The answer the keyboard is on, in the button's words.
    onAnswer: document.activeElement?.closest("[data-answer]")?.textContent,
    picker: document.querySelector("section.picker") !== null,
    page: agent?.dataset.regionKey,
    composing: composer !== null && composer === document.activeElement,
    draft: composer?.value,
  };
})()`;
const now = async () => (await inDocument(READ)) ?? {};
const trusted = () =>
  existsSync(trustFile)
    ? JSON.parse(readFileSync(trustFile, "utf8")).units.map(({ unit }) =>
        unit.path.slice(root.length),
      )
    : [];

/** Type \`words\` over and over while \`during\` is done. How many times. */
async function typingOnAndOn(words, during) {
  let typing = true;
  let times = 0;
  const typed = (async () => {
    while (typing) {
      await new Promise((resolve, reject) => {
        const one = spawn("xdotool", ["type", "--delay", "50", words], {
          env: process.env,
          stdio: "ignore",
        });
        one.once("exit", resolve);
        one.once("error", reject);
      });
      times += 1;
    }
  })();
  try {
    await during();
  } finally {
    typing = false;
    await typed;
  }
  return times;
}

async function open(folder) {
  app.cli([folder], root);
  await until(`the tree of ${folder}`, () =>
    inDocument(
      `document.querySelector(${JSON.stringify(treeShown(folder))}) !== null`,
    ),
  );
}

async function startAgent() {
  key("super+q");
  key("c");
  await until("the picker", () =>
    inDocument(
      `document.activeElement?.closest("section.picker") != null && document.activeElement.tagName === "INPUT"`,
    ),
  );
  xdotool("type", "--delay", "20", "Agent: Fake");
  await sleep(400);
  key("Return");
}

const TRUSTS_IT = "このフォルダを信頼";

async function trustIt() {
  const before = trusted();
  await until("the question to have the keyboard", async () => {
    const seen = await now();
    return !seen.waits && seen.onContent;
  });
  key("space");
  key("Return");
  await sleep(300);
  const strayed = await now();
  assert.ok(strayed.up, "a stray Space or Return answered it");
  assert.ok(strayed.onContent, "a stray Space or Return moved the keyboard");
  assert.deepEqual(trusted(), before);
  await until("the keyboard on the button that trusts it", async () => {
    key("Tab");
    return (await now()).onAnswer === TRUSTS_IT;
  });
  key("space");
  await until("the question answered", async () => !(await now()).up);
}

const A = paths.workspaceA;
const B = paths.workspaceB;
const WORDS = "hello there\n";
try {
  await open(B);
  await open(A);

  await check(
    "the person's own start: no key of what they type answers",
    async () => {
      await startAgent();
      await typingOnAndOn(WORDS, async () => {
        await until("the trust question", async () => (await now()).up);
        await sleep(1500);
      });
      const after = await now();
      assert.ok(after.up, "a Return of the message answered it");
      assert.equal(after.onAnswer, undefined, "the keyboard is on an answer");
      assert.ok(!after.picker, "a key pressed what was on screen before");
      assert.deepEqual(trusted(), []);
      await trustIt();
      assert.deepEqual(trusted(), [A.slice(root.length)]);
      await until(
        "the new Agent's composer",
        async () => (await now()).composing,
      );
    },
  );

  await check(
    "one that comes up while they write to an Agent: the words stay there",
    async () => {
      const before = await now();
      assert.equal(before.draft, "");
      let started;
      const times = await typingOnAndOn(WORDS, async () => {
        started = app.cliEnded(
          [
            ...["--tell", "agent", "new", "--workspace", B],
            ...["--profile", "fake", "--unmanaged"],
          ],
          root,
          { timeout: 120_000 },
        );
        await until("the trust question", async () => (await now()).up);
        const came = await now();
        assert.ok(came.waits, "it has the keyboard as it comes up");
        await sleep(1500);
      });
      const after = await now();
      assert.ok(after.up, "a Return of the message answered it");
      assert.equal(after.onAnswer, undefined, "the keyboard is on an answer");
      assert.deepEqual(trusted(), [A.slice(root.length)]);
      assert.equal(after.page, before.page);
      assert.equal(
        after.draft,
        WORDS.repeat(times),
        "the words are not all there",
      );
      await trustIt();
      assert.equal(trusted().length, 2);
      const { code, err } = await started;
      assert.equal(code, 0, err);
    },
  );

  await check(
    "a start where it is trusted: the first message is the new Agent's",
    async () => {
      const before = await now();
      await startAgent();
      xdotool("type", "--delay", "50", WORDS);
      await until("the new Agent", async () => {
        const seen = await now();
        return seen.composing && seen.page !== before.page;
      });
      await until("the words", async () => (await now()).draft === WORDS);
    },
  );
} catch (error) {
  await run.threw(error);
} finally {
  run.end();
}
