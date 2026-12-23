/**
 * The system clipboard as the page keeps its copy (`docs/clipboard.md`): the
 * engine reads it while a key is handled, so the reading is synchronous
 * (`ClipboardPort`), and main's clipboard, which is the truth, is read again
 * after every write, a paste, and when the page gets the focus.
 */

import type { ClipboardPort } from "../core/registers";
import type { EditorPagePorts } from "./controller";

export class PageClipboard implements ClipboardPort {
  private copy = "";
  /** Counts what the copy was last asked or set by: an answer to an earlier reading is not its text any more. */
  private latest = 0;

  constructor(
    private readonly system: Pick<
      EditorPagePorts,
      "readClipboard" | "writeClipboard"
    >,
  ) {}

  read(): string {
    return this.copy;
  }

  write(text: string): void {
    void this.put(text);
  }

  /** Write `text`: read at once as the clipboard's, and settled once the system has it. */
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

  /** Read the system clipboard again; settled once the copy is it. */
  async refresh(): Promise<void> {
    const asked = (this.latest += 1);
    const text = await this.system.readClipboard();
    if (asked === this.latest) this.copy = text;
  }
}
