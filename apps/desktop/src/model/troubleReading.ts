/**
 * The reading of a report DevHub raised by itself (`docs/orchestrator.md`,
 * "困りごと", "A reading before the person is told"):
 * before the person is alerted to a trouble
 * DevHub raised (`origin: "devhub"`, never an agent's), one
 * `quick_text` step reads the report and says, in a few Japanese
 * sentences, why it went wrong. Its answer is added to the report as the
 * step's reading — a guess, said so, never a fact. A reading that fails,
 * says nothing or does not come in time leaves the report as raised.
 *
 * Pure: the question, the answer as kept, the section the report gets.
 */

import { scrubSecrets } from "./secretShapes.js";
import { injected } from "./injectedTexts.js";
import { type Trouble, troubleText } from "./troubles.js";

/** The most of the report the question carries (its start: title, what, evidence). */
export const READING_REPORT_CHARS = 6_000;

/** The most of the answer the report keeps. */
export const READING_REPLY_CHARS = 1_200;

/** The heading of the section a report's reading is added under. */
export const READING_HEADING =
  "## なぜうまくいかなかったか（短い問いの見立て）";

/**
 * The question report `report` is read with (`trouble_reading`): its title
 * and body (`troubleText`), cut to `READING_REPORT_CHARS`, the whole question with any
 * secret its words carry replaced (`scrubSecrets`).
 */
export function troubleReadingPrompt(
  report: Pick<Trouble, "title" | "markdown" | "reason">,
): string {
  const text = `# ${report.title}\n\n${troubleText(report)}`;
  const cut =
    text.length > READING_REPORT_CHARS
      ? `${text.slice(0, READING_REPORT_CHARS)}…`
      : text;
  return scrubSecrets(injected("trouble_reading", { REPORT: cut }));
}

/**
 * The answer as the report keeps it: trimmed, cut to
 * `READING_REPLY_CHARS`, any secret replaced. Undefined: it said nothing —
 * no reading.
 */
export function troubleReadingOf(reply: string): string | undefined {
  const said = reply.trim();
  if (said === "") return undefined;
  const cut =
    said.length > READING_REPLY_CHARS
      ? `${said.slice(0, READING_REPLY_CHARS)}…`
      : said;
  return scrubSecrets(cut);
}

/**
 * The section appended to the report: the reading, quoted, under a heading
 * that names it the `quick_text` step's guess, never a fact.
 */
export function troubleReadingSection(reading: string): string {
  return [
    "",
    "",
    READING_HEADING,
    "",
    "_DevHub の短い問いがこの報告だけを読んで書いた推測です。確かめた事実ではありません。_",
    "",
    ...reading.split("\n").map((line) => (line === "" ? ">" : `> ${line}`)),
  ].join("\n");
}

/** The reading a report carries (`troubleReadingSection`), as it stands in it; "" when none. */
export function readingIn(markdown: string): string {
  const at = markdown.indexOf(`\n\n${READING_HEADING}\n`);
  return at < 0 ? "" : markdown.slice(at);
}
