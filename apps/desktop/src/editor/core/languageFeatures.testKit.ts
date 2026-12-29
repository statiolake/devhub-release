import type { PickRow } from "../../model/pickRow";
import { vim } from "./vim.testKit";
/**
 * Fakes of the language ports (`languageFeatures.ts`), for `vim(…, {
 * language })`: a table of language facts, a `LanguageFeatures` whose
 * requests the test settles, and the ghost text and the menu, shown or
 * hidden by the test, recording what was done to them.
 */

import type {
  FeatureAnswer,
  Diagnostic,
  DocumentSymbol,
  Feature,
  RequestAt,
  RequestFeature,
  TriggeredFeature,
  WorkspaceEdit,
} from "../../model/languageRequests";
import type {
  AcceptedItem,
  CompletionMenu,
  FloatAbout,
  Floats,
  InlineSuggestions,
  Language,
  LanguageFeatures,
  Languages,
  PendingAnswer,
  ServersAway,
  PickerPort,
  PickerKind,
  Prompts,
  SignaturePopup,
  WorkspaceEdits,
} from "./languageFeatures";
import { isFileOperation } from "../../model/languageRequests";
import type { Pos } from "./types";

/**
 * Monaco's comment strings for a few languages (its `languages/definitions`
 * configurations), so the core's tests read the same facts as the page.
 */
const COMMENTS: Readonly<Record<string, Omit<Language, "id">>> = {
  rust: { lineComment: "//", blockComment: ["/*", "*/"] },
  typescript: { lineComment: "//", blockComment: ["/*", "*/"] },
  go: { lineComment: "//", blockComment: ["/*", "*/"] },
  python: { lineComment: "#", blockComment: ["'''", "'''"] },
  shell: { lineComment: "#" },
  yaml: { lineComment: "#" },
  markdown: { blockComment: ["<!--", "-->"] },
  css: { blockComment: ["/*", "*/"] },
};

/** The facts of `COMMENTS`; any other id has none (plain text, or one not loaded yet). */
export const fakeLanguages: Languages = {
  facts: (id) => ({ id, ...COMMENTS[id] }),
};

/** One request the fake was asked, for the test to settle. */
export interface FakeRequest<F extends RequestFeature = RequestFeature> {
  readonly feature: F;
  readonly at: RequestAt<F>;
  readonly cancelled: boolean;
  resolve(answer: FeatureAnswer<F>): void;
  reject(error: Error): void;
}

/** A `LanguageFeatures` that provides what the test says and answers when the test settles. */
export class FakeLanguageFeatures implements LanguageFeatures {
  readonly requests: FakeRequest[] = [];
  diagnosticList: readonly Diagnostic[] = [];

  constructor(
    readonly provided: Set<Feature> = new Set(),
    readonly server = "fake-ls",
  ) {}

  provides(feature: Feature): boolean {
    return this.provided.has(feature);
  }

  /** Whether the language has a server at all, as the test sets it. */
  anyServer = true;

  /** Those of them that do not run, as the test sets them. */
  away: ServersAway = { coming: [], down: [], untrusted: [] };

  servers(): ServersAway | undefined {
    return this.anyServer ? this.away : undefined;
  }

  diagnostics(): readonly Diagnostic[] {
    return this.diagnosticList;
  }

  /** The servers' trigger characters, by feature, as the test sets them. */
  triggers: Partial<Record<TriggeredFeature, readonly string[]>> = {};

  triggerCharacters(feature: TriggeredFeature): readonly string[] {
    return this.triggers[feature] ?? [];
  }

  request<F extends RequestFeature>(
    feature: F,
    at: RequestAt<F>,
  ): PendingAnswer<FeatureAnswer<F>> {
    if (!this.provided.has(feature))
      throw new Error(`FakeLanguageFeatures: ${feature} is not provided`);
    let resolve!: (answer: FeatureAnswer<F>) => void;
    let reject!: (error: Error) => void;
    const settled = new Promise<FeatureAnswer<F>>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    const request = {
      feature,
      at,
      cancelled: false,
      resolve,
      reject,
    };
    this.requests.push(request as unknown as FakeRequest);
    return {
      server: this.server,
      what: feature,
      settled,
      cancel: () => {
        request.cancelled = true;
        reject(new Error("cancelled"));
      },
    };
  }
}

/** Ghost text the test shows (`text`) or hides (`undefined`); `done` lists what was done to it. */
export class FakeInline implements InlineSuggestions {
  readonly done: string[] = [];
  /**
   * What accepting types, as Monaco's does: through `typing` when the test
   * gives it (the view's insert primitives). Accepting all of it hides it;
   * a word or a line leaves the rest shown.
   */
  item: AcceptedItem | undefined;
  typing: { type(text: string): void } | undefined;
  constructor(public text: string | undefined = undefined) {}
  shown(): boolean {
    return this.text !== undefined;
  }
  accept(part: "all" | "word" | "line"): AcceptedItem | undefined {
    this.done.push(`accept ${part}`);
    if (!this.shown()) return undefined;
    const item = this.item ?? { text: this.text ?? "", before: "", after: "" };
    if (part === "all") this.text = undefined;
    this.typing?.type(item.text);
    return item;
  }
  dismiss(): void {
    this.done.push("dismiss");
    this.text = undefined;
  }
  cycle(by: 1 | -1): void {
    this.done.push(`cycle ${String(by)}`);
  }
  request(): void {
    this.done.push("request");
  }
}

/**
 * A completion menu the test shows or hides; `done` lists what was done to
 * it. Accepting answers `item` and, as Monaco's widget does, types it at
 * the cursors through `typing` when the test gives it (the view's insert
 * primitives): `before`'s characters deleted, then the text typed.
 */
export class FakeMenu implements CompletionMenu {
  readonly done: string[] = [];
  /** What accepting types. */
  item: AcceptedItem = { text: "", before: "", after: "" };
  typing:
    | { deleteLeft(): void; deleteRight(): void; type(text: string): void }
    | undefined;
  constructor(
    public shown = false,
    /** What `accept` answers while it is shown (an item selected). */
    public selected = true,
  ) {}
  visible(): boolean {
    return this.shown;
  }
  open(how: {
    readonly popup: boolean;
    readonly preselect: boolean;
    readonly auto?: boolean;
    readonly trigger?: string;
  }): void {
    const said = [
      ...(how.auto ? ["auto"] : []),
      ...(how.trigger === undefined ? [] : [`trigger ${how.trigger}`]),
      // `editor.completion.documentation`'s default is on: said only when off.
      ...(how.popup ? [] : ["nopopup"]),
      // `editor.completion.preselect`'s default is off: said only when on.
      ...(how.preselect ? ["preselect"] : []),
    ];
    this.done.push(["open", ...said].join(" "));
    this.shown = true;
  }
  hasSelection(): boolean {
    return this.shown && this.selected;
  }
  move(by: number): void {
    this.done.push(`move ${String(by)}`);
    this.selected = true;
  }
  accept(): AcceptedItem | undefined {
    this.done.push("accept");
    const ok = this.shown && this.selected;
    this.shown = false;
    if (!ok) return undefined;
    if (this.typing) {
      for (const _ of [...this.item.before]) this.typing.deleteLeft();
      for (const _ of [...this.item.after]) this.typing.deleteRight();
      this.typing.type(this.item.text);
    }
    return this.item;
  }
  cancel(): void {
    this.done.push("cancel");
    this.shown = false;
  }
}

/** A float the test reads: what is open, and whether it has the keys. */
export class FakeFloats implements Floats {
  /** Every request, the last one the open float. */
  readonly opened: {
    readonly at: Pos;
    readonly markdown: string;
    readonly prefer?: "above" | "below";
    readonly follows?: boolean;
    readonly about?: FloatAbout;
  }[] = [];
  isOpen = false;
  focused = false;

  open(request: (typeof this.opened)[number]): void {
    this.opened.push(request);
    this.isOpen = true;
    this.focused = false;
  }
  focus(...about: readonly FloatAbout[]): boolean {
    const open = this.opened.at(-1)?.about;
    if (!this.isOpen || open === undefined || !about.includes(open))
      return false;
    this.focused = true;
    return true;
  }
  close(): void {
    this.isOpen = false;
    this.focused = false;
  }
}

/**
 * The edit applier for a test (`ChangeContext.edits`): the text
 * steps naming `here` (by path) are made through the command's context, as
 * the page's applier makes them; every edit is kept in `applied`, and
 * `refuse` makes the next one fail with that error.
 */
export class FakeWorkspaceEdits implements WorkspaceEdits {
  readonly applied: WorkspaceEdit[] = [];
  refuse: string | undefined;

  constructor(private readonly here: string) {}

  apply(edit: WorkspaceEdit, here: Parameters<WorkspaceEdits["apply"]>[1]) {
    const refused = this.refuse;
    this.refuse = undefined;
    if (refused !== undefined) return refused;
    this.applied.push(edit);
    for (const step of edit)
      if (!isFileOperation(step) && step.file.path === this.here)
        for (const e of step.edits) here.edit(e.range, e.text);
    return undefined;
  }
}

/** The pickers the test reads: every symbol list they were given, every picker opened. */
export class FakePickers implements PickerPort {
  readonly opened: (readonly DocumentSymbol[])[] = [];
  readonly kinds: PickerKind[] = [];
  symbols(symbols: readonly DocumentSymbol[]): void {
    this.opened.push(symbols);
  }
  open(kind: PickerKind): boolean {
    this.kinds.push(kind);
    return true;
  }
}

/**
 * The quick pick the test answers: every question is kept in `asked`, its
 * answer given by `answer` (`undefined`: the person cancelled).
 */
export class FakePrompts implements Prompts {
  readonly asked: (
    | {
        readonly kind: "choose";
        readonly title: string;
        readonly question: string;
        readonly rows: readonly PickRow[];
        answer(index: number | undefined): void;
      }
    | {
        readonly kind: "input";
        readonly title: string;
        readonly question: string;
        readonly default: string;
        answer(text: string | undefined): void;
      }
  )[] = [];

  private pending<T>(
    what: string,
    push: (answer: (value: T | undefined) => void) => void,
  ): PendingAnswer<T | undefined> {
    let answer!: (value: T | undefined) => void;
    const settled = new Promise<T | undefined>((resolve) => {
      answer = resolve;
    });
    push(answer);
    return { server: "DevHub", what, settled, cancel: () => undefined };
  }

  choose(request: Parameters<Prompts["choose"]>[0]) {
    return this.pending<number>("quick pick", (answer) => {
      this.asked.push({ kind: "choose", ...request, answer });
    });
  }
  input(request: Parameters<Prompts["input"]>[0]) {
    return this.pending<string>("quick pick", (answer) => {
      this.asked.push({ kind: "input", ...request, answer });
    });
  }
}

/** The signature help port for a test: what was asked and closed, in order. */
export class FakeSignature implements SignaturePopup {
  readonly done: string[] = [];
  constructor(public shown = false) {}
  visible(): boolean {
    return this.shown;
  }
  open(how: { readonly auto?: boolean; readonly trigger?: string } = {}): void {
    const said = [
      ...(how.auto ? ["auto"] : []),
      ...(how.trigger === undefined ? [] : [`trigger ${how.trigger}`]),
    ];
    this.done.push(["open", ...said].join(" "));
    this.shown = true;
  }
  close(): void {
    this.done.push("close");
    this.shown = false;
  }
}

export function withEdits(
  notation: string,
  provided: Feature[] = ["codeAction", "executeCommand"],
) {
  const features = new FakeLanguageFeatures(new Set(provided), "fake-ls");
  const prompts = new FakePrompts();
  const edits = new FakeWorkspaceEdits("/w/a.rs");
  const v = vim(notation, {
    language: { languages: fakeLanguages, features, prompts, edits },
    options: { "editor.language": "rust" },
  });
  return { v, features, prompts, edits };
}
