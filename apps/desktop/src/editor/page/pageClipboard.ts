/**
 * The system clipboard as the page keeps its copy (`docs/clipboard.md`): the
 * engine reads it while a key is handled, so the reading is synchronous
 * (`ClipboardPort`), and main's clipboard, which is the truth, is read again
 * after every write, a paste, and when the page gets the focus.
 */

import type { ClipboardPort } from "../core/registers";
import type { Notice } from "../../model/notice";
import { failureWords } from "../../shell/failure";
import type { EditorPagePorts } from "./controller";
import type { EditorNotices } from "./notices";

/** What the person is told of a use of the system clipboard that failed. */
export const clipboardFailed = (
  use: "read" | "write",
  error: unknown,
): Notice => ({
  key: "clipboard",
  level: "error",
  summary:
    use === "write"
      ? "クリップボードに書き込めませんでした"
      : "クリップボードを読み込めませんでした",
  detail: failureWords(error),
});

export class PageClipboard implements ClipboardPort {
  private copy = "";
  /** Counts what the copy was last asked or set by: an answer to an earlier reading is not its text any more. */
  private latest = 0;

  constructor(
    private readonly system: Pick<
      EditorPagePorts,
      "readClipboard" | "writeClipboard"
    >,
    private readonly report: EditorNotices["report"],
  ) {}

  read(): string {
    return this.copy;
  }

  write(text: string): void {
    this.put(text).catch((error: unknown) => {
      this.report(clipboardFailed("write", error));
    });
  }

  /** Write `text`: read at once as the clipboard's, and settled once the system has it, or refused it. */
  async put(text: string): Promise<void> {
    this.copy = text;
    this.latest += 1;
    await this.system.writeClipboard(text);
    void this.refresh();
  }

  /** A paste's text: the clipboard as the engine reads it. */
  pasted(text: string): void {
    this.copy = text;
    this.latest += 1;
    // The event's data can lag the system clipboard on X11 (it is read
    // asynchronously there): the system's, read again, is the truth.
    void this.refresh();
  }

  /** Read the system clipboard again; settled once the copy is it, or it is said that it cannot be read. */
  async refresh(): Promise<void> {
    const asked = (this.latest += 1);
    try {
      const text = await this.system.readClipboard();
      if (asked === this.latest) this.copy = text;
    } catch (error: unknown) {
      this.report(clipboardFailed("read", error));
    }
  }
}
