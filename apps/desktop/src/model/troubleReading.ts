/**
 * The reading of a report DevHub raised by itself (`docs/orchestrator.md`, "A
 * reading before the person is told").
 */

import { quoted } from "./markdownQuote.js";
import { cutTo } from "./cutText.js";
import { scrubSecrets } from "./secretShapes.js";
import { injected } from "./injectedTexts.js";
import { type Trouble, troubleText } from "./troubles.js";

/** Of the report, from its start. */
export const READING_REPORT_CHARS = 6_000;

export const READING_REPLY_CHARS = 1_200;

export const READING_HEADING =
  "## なぜうまくいかなかったか（短い問いの見立て）";

export function troubleReadingPrompt(
  report: Pick<Trouble, "title" | "markdown" | "reason">,
): string {
  const text = `# ${report.title}\n\n${troubleText(report)}`;
  const cut = cutTo(text, READING_REPORT_CHARS);
  return injected("trouble_reading", { REPORT: cut });
}

/** Undefined: it said nothing. */
export function troubleReadingOf(reply: string): string | undefined {
  const said = reply.trim();
  if (said === "") return undefined;
  return scrubSecrets(cutTo(said, READING_REPLY_CHARS));
}

export function troubleReadingSection(reading: string): string {
  return [
    "",
    "",
    READING_HEADING,
    "",
    "_DevHub の短い問いがこの報告だけを読んで書いた推測です。確かめた事実ではありません。_",
    "",
    quoted(reading),
  ].join("\n");
}

/** A report's body as the file has it (`troubleJson`), its reading apart. */
export function readTroubleBody(
  body: string,
): Pick<Trouble, "markdown" | "reading"> {
  const at = body.indexOf(`\n\n${READING_HEADING}\n`);
  return at < 0
    ? { markdown: body }
    : { markdown: body.slice(0, at), reading: body.slice(at) };
}
