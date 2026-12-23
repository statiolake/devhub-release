#!/usr/bin/env node
// A stand-in Claude CLI in stream-json mode, for the harness's
// conversations (`test/perf/load.mjs`). Never a model: it answers the handshake, and each
// message it is sent is answered with one streamed paragraph — the message
// opened, its text grown by a delta every STEP ms (a word or two each, some
// of them starting a new line or a list item), then the whole message and the
// turn's result. A `devhub:` Markdown link in the message is said back at
// the answer's end, so a scenario has a link to click.
import { randomUUID } from "node:crypto";
import { claudeWire, usageOf } from "./claudeWire.mjs";

const wire = claudeWire({
  session: "00000000-0000-4000-8000-00000000057a",
  model: "fake",
});
const STEP = Number(process.env.FAKE_STEP_MS ?? "60");
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const ANSWER = [
  "The ",
  "workspace ",
  "has ",
  "three ",
  "folders ",
  "under ",
  "`src`. ",
  "Each ",
  "one ",
  "holds ",
  "six ",
  "modules.\n\n",
  "- ",
  "`core` ",
  "doubles ",
  "and ",
  "shifts\n",
  "- ",
  "`ui` ",
  "does ",
  "the ",
  "same\n",
  "- ",
  "`util` ",
  "too\n\n",
  "Nothing ",
  "else ",
  "needs ",
  "doing.",
];

/** The answer to `text`: ANSWER, then the `devhub:` links it names. */
function answerTo(text) {
  const links = text.match(/\[[^\]]*\]\(devhub:[^)\s]+\)/g) ?? [];
  return links.length === 0
    ? ANSWER
    : [...ANSWER, "\n\nSee ", ...links.map((link) => `${link} `)];
}

async function turn(answer) {
  const id = `msg_${randomUUID()}`;
  await sleep(STEP);
  wire.opened(id);
  wire.blockOpened({ type: "text", text: "" });
  for (const piece of answer) {
    await sleep(STEP);
    wire.blockGrown({ type: "text_delta", text: piece });
  }
  wire.blockClosed();
  const text = answer.join("");
  wire.assistant(id, [{ type: "text", text }]);
  wire.closed("end_turn", 40);
  wire.result(text, usageOf(100, 0, 0, 40));
}

let queue = Promise.resolve();
wire.listen({
  message: (text) => {
    queue = queue.then(() => turn(answerTo(text)));
  },
});
