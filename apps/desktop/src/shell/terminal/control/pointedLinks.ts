/**
 * The links of the terminal's output (docs/terminal-mode.md, "Links"): the
 * one under the pointer, underlined, and the ones a click or a chord opens.
 * What a link is, and which cells it covers, is `links.ts`'s; what only
 * main knows of the words (whether a path is a file, which repository an
 * Issue reference is of) is asked of it as the pointer comes over them.
 */

import { sameJson } from "../../../model/jsonValue";
import { pointerShape } from "../../grid/pointer";
import { failureWords } from "../../failure";
import { terminalHintSource } from "../../statusBar/hintSource";
import { setStatusHint } from "../../statusBar/registry";
import type { TerminalLinkWire } from "../../../ipc/terminalSurface";
import type { Wording } from "../../../model/notice";
import type { ControlToPage } from "../../../ipc/terminalControl";
import type { IssueContext } from "../../../model/issueReferences";
import { commandHeld } from "../../../model/keyPress";
import { surfaceBridge } from "../surfaceBridge";
import type { TerminalDisplay } from "./display";
import {
  linkSpan,
  plainIssueAt,
  plainPathAt,
  plainUrlAt,
  type CellLink,
  type PathSpanCells,
} from "./links";
import type { TerminalMarks } from "./marks";
import type { Cell, Rows } from "./selection";

/** A cell the pointer is over; `plain`: with Cmd held, plain text's links too. */
type HoverAt = Cell & { readonly plain: boolean };

export class PointedLinks {
  readonly #surfaceKey: string;
  readonly #grids: HTMLElement;
  readonly #display: TerminalDisplay;
  readonly #marks: TerminalMarks;
  /** What the terminal answers. */
  readonly #say: (said: Wording) => void;
  #hoverAt: HoverAt | undefined;
  /**
   * What an Issue reference of the output is resolved against, as main
   * said (`terminalIssueContext`): asked as the pointer comes over text
   * with Cmd held, forgotten when it leaves the cells, so a repository
   * cloned since is known.
   */
  #issueContext: IssueContext | undefined;
  #issueAsked: Promise<void> | undefined;
  /**
   * The words of the output main said name a file (`terminalFileThere`),
   * by their spelling: asked as the pointer comes over one with Cmd held,
   * forgotten when it leaves the cells, so a file made since is found. One at
   * a time and not remembered, so there is no batch of them to ask
   * (`AskedInBatches`), and one that could not be asked is asked again.
   */
  readonly #files = new Map<string, boolean | Promise<void>>();

  constructor(
    surfaceKey: string,
    grids: HTMLElement,
    display: TerminalDisplay,
    marks: TerminalMarks,
    say: (said: Wording) => void,
  ) {
    this.#surfaceKey = surfaceKey;
    this.#grids = grids;
    this.#display = display;
    this.#marks = marks;
    this.#say = say;
  }

  /** The Issue or pull request reference under `at`, as a link to it. */
  #issueAt(r: Rows, at: Cell): CellLink | undefined {
    if (this.#issueContext !== undefined)
      return plainIssueAt(r, at, this.#issueContext);
    this.#issueAsked ??= surfaceBridge()
      .terminalIssueContext(this.#surfaceKey)
      .then((context) => {
        if (this.#issueAsked === undefined) return;
        this.#issueContext = context;
        if (this.#hoverAt !== undefined) this.setHover(this.#hoverAt);
      })
      .catch((error: unknown) => {
        this.#issueAsked = undefined;
        this.#say({
          summary: "この Issue の参照を調べられませんでした。",
          detail: failureWords(error),
        });
      });
    return undefined;
  }

  /** The rows drawn, when `at` is one of their cells. */
  #rowsAt(at: Cell) {
    const r = this.#display.rows();
    return r !== undefined &&
      this.#display.inside(at) &&
      at.x < r.width &&
      at.y < r.height
      ? r
      : undefined;
  }

  #linkAt(at: Cell, plain: boolean): CellLink | undefined {
    const r = this.#rowsAt(at);
    if (r === undefined) return undefined;
    const { view } = this.#display;
    const ids = view.linkIds;
    const osc =
      ids === undefined
        ? undefined
        : linkSpan(
            r,
            (x, y) => ids[y * r.width + x] ?? 0,
            (id) => view.linkUris.get(id),
            at,
          );
    if (osc !== undefined || !plain) return osc;
    return plainUrlAt(r, at) ?? this.#issueAt(r, at);
  }

  /** The file path under `at` that main said is a file. */
  #fileAt(at: Cell): PathSpanCells | undefined {
    const r = this.#rowsAt(at);
    if (r === undefined) return undefined;
    const span = plainPathAt(r, at);
    if (span === undefined) return undefined;
    const files = this.#files;
    const known = files.get(span.path);
    if (known === undefined) {
      const asked: Promise<void> = surfaceBridge()
        .terminalFileThere(this.#surfaceKey, span.path)
        .then((there) => {
          if (files.get(span.path) !== asked) return;
          files.set(span.path, there);
          if (there && this.#hoverAt !== undefined)
            this.setHover(this.#hoverAt);
        })
        .catch((error: unknown) => {
          files.delete(span.path);
          this.#say({
            summary: "このパスがファイルか調べられませんでした。",
            detail: failureWords(error),
          });
        });
      files.set(span.path, asked);
    }
    return known === true ? span : undefined;
  }

  /** Follow a link of the output; `over`: as a glance over this pane. */
  #followLink(link: TerminalLinkWire, over: boolean): void {
    surfaceBridge()
      .openTerminalLink(this.#surfaceKey, link, over)
      .catch((error: unknown) => {
        this.#say({
          summary: "リンクを開けませんでした。",
          detail: failureWords(error),
        });
      });
  }

  /**
   * Cmd+click (Ctrl+click on Linux) on a link opens it, whoever has the
   * mouse. With Alt added it is a glance: opened over this pane. Answers
   * whether there was one.
   */
  click(event: MouseEvent, at: Cell): boolean {
    const link = this.#leadsAt(at);
    if (link === undefined) return false;
    this.#followLink(link, event.altKey);
    return true;
  }

  /** Where the text at `at` leads: a link, else a file main said is there. */
  #leadsAt(at: Cell): TerminalLinkWire | undefined {
    const span = this.#linkAt(at, true);
    if (span !== undefined) return { kind: "url", url: span.uri };
    const file = this.#fileAt(at);
    return file === undefined
      ? undefined
      : {
          kind: "file",
          path: file.path,
          ...(file.range === undefined ? {} : { range: file.range }),
        };
  }

  /** What main is being asked of the text at `at`, once it has answered; nothing when it is asked nothing. */
  #askedOf(at: Cell): Promise<unknown> | undefined {
    if (this.#issueContext === undefined && this.#issueAsked !== undefined)
      return this.#issueAsked.then(() => this.#issueContext);
    const rows = this.#rowsAt(at);
    const path = rows && plainPathAt(rows, at)?.path;
    const asked = path === undefined ? undefined : this.#files.get(path);
    return typeof asked === "object"
      ? asked.then<unknown>(() => this.#files.get(path as string))
      : undefined;
  }

  /** The pointer over a cell, or over none: the link there underlined. */
  setHover(at: HoverAt | undefined): void {
    this.#hoverAt = at;
    const file =
      at === undefined || !at.plain || this.#linkAt(at, true) !== undefined
        ? undefined
        : this.#fileAt(at);
    const next =
      at === undefined
        ? undefined
        : (this.#linkAt(at, at.plain) ??
          (file === undefined
            ? undefined
            : { uri: file.path, start: file.start, end: file.end }));
    if (sameJson(next, this.#marks.hover)) return;
    pointerShape(this.#grids, next === undefined ? "" : "pointer");
    // A reference resolved from its context says what it resolved to.
    this.#grids.title =
      next === undefined
        ? ""
        : next.names === undefined
          ? next.uri
          : `${next.names} — ${next.uri}`;
    // Where it leads, in the window's status bar.
    setStatusHint(terminalHintSource(this.#surfaceKey), next?.uri);
    this.#marks.underline(next);
  }

  /** Cmd pressed or let go over a URL shows or hides its underline. */
  modifierMoved(event: KeyboardEvent): void {
    if (this.#hoverAt !== undefined)
      this.setHover({ ...this.#hoverAt, plain: commandHeld(event) });
  }

  /** The pointer left the cells: what main said of them is forgotten. */
  leave(): void {
    this.#files.clear();
    this.#issueContext = undefined;
    this.#issueAsked = undefined;
    this.setHover(undefined);
  }

  /** After a message: the hovered link is looked up again. */
  after(message: ControlToPage): void {
    if (
      this.#hoverAt !== undefined &&
      (message.kind === "pane" || message.kind === "layout")
    )
      this.setHover(this.#hoverAt);
  }

  /** Cmd+Shift+O (Ctrl+Shift+O on Linux): what a click at the cursor opens. */
  openAtCursor(): void {
    const at = this.#display.view.cursor;
    const link = at === undefined ? undefined : this.#leadsAt(at);
    // It may lead somewhere: main is being asked what it means. What it could
    // not be asked is said already.
    const asked =
      at === undefined || link !== undefined ? undefined : this.#askedOf(at);
    if (asked !== undefined) {
      void asked.then((told) => {
        if (told !== undefined) this.openAtCursor();
      });
      return;
    }
    // Asked for this press alone: a file made since is found by the next.
    if (this.#hoverAt === undefined) this.leave();
    if (link === undefined) {
      this.#say({
        summary: "カーソル位置にリンクがありません。",
        level: "info",
      });
      return;
    }
    this.#followLink(link, false);
  }

  dispose(): void {
    setStatusHint(terminalHintSource(this.#surfaceKey), undefined);
  }
}
