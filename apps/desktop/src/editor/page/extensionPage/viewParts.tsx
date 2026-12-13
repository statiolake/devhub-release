/**
 * What a `codeView` and a `diffView` share (`docs/editor-extensions.md`
 * "Code in a page"): the Editor's Monaco (`monaco/load.ts`) read-only with
 * its theme and font (`monaco/theme.ts`), the mark column (Monaco's glyph
 * margin, before the numbers), and the view zones that hold a diff's
 * threads and composer in the UI font. Loaded with the views, so a right
 * area loads Monaco only once it draws one.
 *
 * Monaco never takes a key here: the page's listener has them (the Editor
 * page's capture listener, the right area's `SidePage`), and a zone's
 * composer is a `PAGE_INPUT` those listeners leave alone. A mouse drag
 * selects in Monaco, and `<D-c>` copies that selection's text: the numbers
 * are the gutter's, never the text's.
 *
 * The keys of a view are its engine's in read-only view mode (
 * `viewKeys.ts`); its `/` and `?` line is `ViewLine` here, under the view.
 */

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import type {
  Action,
  CodeSource,
  Composer,
  Role,
  Thread,
  ViewMark,
} from "../../../../../../packages/extension-api/devhub";
import type { EditorThemeWire } from "../../../ipc/contract";
import { readKey } from "../../monaco/keys";
import { languageForPath } from "../../monaco/languageConfig";
import { monaco } from "../../monaco/load";
import { editorOptions } from "../../monaco/options";
import {
  subscribeEditorTheme,
  THEME_NAME,
  wornEditorTheme,
} from "../../monaco/theme";
import { MarkdownView } from "./Display";
import { keyLabels } from "./keyLabel";
import { PAGE_INPUT } from "./List";
import type { ExtensionPage } from "./surface";
import type { ViewKeys } from "./viewKeys";
import { CommandLine } from "../CommandLine";
import { feedbackOf, plainText } from "../feedback";

/** The Editor's theme as this page wears it; none until main's first word. */
export function useEditorTheme(): EditorThemeWire | undefined {
  return useSyncExternalStore(subscribeEditorTheme, wornEditorTheme);
}

/** A view's text, or why there is none. */
export function sourceText(
  source: CodeSource,
): { readonly text: string } | { readonly problem: string } {
  if ("text" in source) return { text: source.text };
  return {
    problem: `${source.file}: パートが指定したファイルのビューはまだ読み込まれていません。パートがテキストを渡します`,
  };
}

/** A view's language: the part's, else by the file's name, else plain text. */
export function viewLanguage(
  language: string | undefined,
  ...sources: CodeSource[]
): string {
  if (language !== undefined) return language;
  for (const source of sources) {
    if ("file" in source) return languageForPath(source.file);
  }
  return "plaintext";
}

let models = 0;

/** A model of a view's own (`devhub-view:`), never a buffer's or a file's. */
export function viewModel(
  text: string,
  language: string,
): monaco.editor.ITextModel {
  models += 1;
  return monaco.editor.createModel(
    text,
    language,
    monaco.Uri.from({ scheme: "devhub-view", path: `/${String(models)}` }),
  );
}

/** Set a model's text when it changed: a part draws its whole tree again often. */
export function setText(model: monaco.editor.ITextModel, text: string): void {
  if (model.getValue() !== text) model.setValue(text);
}

/** The options of a view's editor: the Editor's, read-only, with no folding. */
export function viewOptions(
  theme: EditorThemeWire,
  lineNumbers: monaco.editor.LineNumbersType,
  marks: boolean,
): monaco.editor.IEditorOptions & monaco.editor.IGlobalEditorOptions {
  return {
    ...editorOptions(null),
    readOnly: true,
    domReadOnly: true,
    readOnlyMessage: { value: "" },
    theme: THEME_NAME,
    fontFamily: theme.fontFamily,
    fontSize: theme.fontSize,
    folding: false,
    wordWrap: "off",
    lineNumbers,
    glyphMargin: marks,
    lineDecorationsWidth: 6,
    renderLineHighlight: "none",
    scrollBeyondLastLine: false,
    // A page's view scrolls as VS Code's editors do.
    scrollbar: {
      vertical: "auto",
      horizontal: "auto",
      verticalScrollbarSize: 10,
      horizontalScrollbarSize: 10,
      useShadows: false,
    },
  };
}

// ---- the mark column ----------------------------------------------------------------

/** Each mark's look (glyph and tone) is a class of its own in one style element. */
const markClasses = new Map<string, string>();

const TONE_COLOR: Readonly<Record<Role, string>> = {
  error: "var(--devhub-editor-error)",
  removed: "var(--devhub-editor-error)",
  warning: "var(--devhub-editor-warn)",
  changed: "var(--devhub-editor-warn)",
  info: "var(--devhub-editor-accent)",
  accent: "var(--devhub-editor-accent)",
  added: "var(--devhub-editor-accent)",
  hint: "var(--devhub-editor-foreground)",
};

/** A CSS string of any text: each character by its code point. */
function cssString(text: string): string {
  return `"${[...text].map((c) => `\\${(c.codePointAt(0) ?? 0).toString(16)} `).join("")}"`;
}

export function markClass(doc: Document, mark: ViewMark): string {
  const key = `${mark.tone ?? ""}\u0000${mark.glyph}`;
  const known = markClasses.get(key);
  if (known !== undefined && doc.getElementById("devhub-view-marks")) {
    return known;
  }
  let style = doc.getElementById("devhub-view-marks");
  if (style === null) {
    style = doc.createElement("style");
    style.id = "devhub-view-marks";
    doc.head.append(style);
    markClasses.clear();
  }
  const name = `devhub-view-mark-${String(markClasses.size)}`;
  markClasses.set(key, name);
  style.append(
    `.${name}::before { content: ${cssString(mark.glyph)}; color: ${
      mark.tone === undefined
        ? "var(--devhub-editor-foreground)"
        : TONE_COLOR[mark.tone]
    }; }\n`,
  );
  return name;
}

/** The mark decorations of `marks`, at the view lines `at` gives (none: not shown). */
export function markDecorations(
  doc: Document,
  marks: readonly ViewMark[],
  at: (mark: ViewMark) => number | undefined,
): monaco.editor.IModelDeltaDecoration[] {
  return marks.flatMap((mark) => {
    const line = at(mark);
    if (line === undefined) return [];
    return [
      {
        range: new monaco.Range(line, 1, line, 1),
        options: {
          glyphMarginClassName: `devhub-view-mark ${markClass(doc, mark)}`,
        },
      },
    ];
  });
}

/** A mark's `hover` as the editor's tooltip while the pointer is on its glyph. */
export function hoverMarks(
  editor: monaco.editor.ICodeEditor,
  marks: () => readonly ViewMark[],
  at: (mark: ViewMark) => number | undefined,
): monaco.IDisposable {
  return editor.onMouseMove((event) => {
    const node = editor.getDomNode();
    if (node === null) return;
    const line = event.target.position?.lineNumber;
    const mark =
      event.target.type === monaco.editor.MouseTargetType.GUTTER_GLYPH_MARGIN
        ? marks().find((one) => at(one) === line && one.hover !== undefined)
        : undefined;
    node.title = mark?.hover ?? "";
  });
}

/** The editor's selected text (`<D-c>`), the model's alone. */
export function selected(editor: monaco.editor.ICodeEditor): string {
  const model = editor.getModel();
  const selection = editor.getSelection();
  if (model === null || selection === null || selection.isEmpty()) return "";
  return model.getValueInRange(selection, monaco.editor.EndOfLinePreference.LF);
}

// ---- view zones: threads and the composer --------------------------------------------

export interface ZoneSpec {
  readonly key: string;
  /** The view line it stands under. */
  readonly after: number;
  readonly content: ReactNode;
}

interface Placed {
  readonly id: string;
  readonly dom: HTMLDivElement;
  readonly zone: monaco.editor.IViewZone;
  readonly observer: ResizeObserver;
  readonly after: number;
}

/**
 * The zones of one editor, each a React portal: a zone is as tall as what
 * is drawn in it (a `ResizeObserver` lays it out again). Monaco leaves a
 * press in a zone alone (no `suppressMouseDown`), so its buttons and its
 * composer take the mouse.
 */
export function Zones({
  editor,
  text,
  zones,
}: {
  readonly editor: monaco.editor.ICodeEditor | undefined;
  /** The model's text (or what it is made from): a new one places every zone again. */
  readonly text: unknown;
  readonly zones: readonly ZoneSpec[];
}) {
  const placed = useRef(new Map<string, Placed>());
  const [, drawn] = useState(0);
  // Each text a generation: a new text replaces the model's lines, and a
  // zone kept across it would stay where the old lines put it.
  const texts = useRef<{ text: unknown; generation: number }>({
    text,
    generation: 0,
  });
  if (texts.current.text !== text) {
    texts.current = { text, generation: texts.current.generation + 1 };
  }
  const generation = String(texts.current.generation);
  const wanted = zones.map(
    (zone) => `${zone.key}@${String(zone.after)}#${generation}`,
  );
  const key = wanted.join("\n");
  useEffect(() => {
    if (editor === undefined) return;
    const map = placed.current;
    const keep = new Set(wanted);
    editor.changeViewZones((accessor) => {
      for (const [at, one] of [...map]) {
        if (keep.has(at)) continue;
        one.observer.disconnect();
        accessor.removeZone(one.id);
        map.delete(at);
      }
      for (const zone of zones) {
        const at = `${zone.key}@${String(zone.after)}#${generation}`;
        if (map.has(at)) continue;
        const dom = editor.getDomNode()!.ownerDocument.createElement("div");
        dom.className = "devhub-view-zone";
        const spec: monaco.editor.IViewZone = {
          afterLineNumber: zone.after,
          heightInPx: 40,
          domNode: dom,
        };
        const id = accessor.addZone(spec);
        // Laid out on the next frame, not in the observer's callback: a
        // layout there resizes what is observed in the same pass (the
        // "ResizeObserver loop" error).
        const observer = new ResizeObserver(() => {
          requestAnimationFrame(() => {
            const inner = dom.firstElementChild;
            if (!(inner instanceof HTMLElement)) return;
            const height = Math.ceil(inner.getBoundingClientRect().height);
            if (height === spec.heightInPx || height === 0) return;
            spec.heightInPx = height;
            editor.changeViewZones((again) => {
              again.layoutZone(id);
            });
          });
        });
        map.set(at, { id, dom, zone: spec, observer, after: zone.after });
      }
    });
    drawn((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` names the zones
  }, [editor, key]);
  useEffect(
    () => () => {
      const map = placed.current;
      for (const one of map.values()) one.observer.disconnect();
      if (editor !== undefined) {
        editor.changeViewZones((accessor) => {
          for (const one of map.values()) accessor.removeZone(one.id);
        });
      }
      map.clear();
    },
    [editor],
  );
  return (
    <>
      {zones.map((zone) => {
        const one = placed.current.get(
          `${zone.key}@${String(zone.after)}#${generation}`,
        );
        if (one === undefined) return null;
        return createPortal(
          <ZoneContent observer={one.observer}>{zone.content}</ZoneContent>,
          one.dom,
          zone.key,
        );
      })}
    </>
  );
}

function ZoneContent({
  observer,
  children,
}: {
  readonly observer: ResizeObserver;
  readonly children: ReactNode;
}) {
  const inner = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const element = inner.current;
    if (element === null) return;
    observer.observe(element);
    return () => {
      observer.unobserve(element);
    };
  }, [observer]);
  return (
    <div ref={inner} className="devhub-view-zone-content">
      {children}
    </div>
  );
}

function ActionButton({
  action,
  onPress,
}: {
  readonly action: Action;
  readonly onPress: () => void;
}) {
  return (
    <button type="button" className="devhub-view-button" onClick={onPress}>
      {action.label}
      {action.key === undefined ? null : (
        <span className="devhub-view-key">{keyLabels(action.key)}</span>
      )}
    </button>
  );
}

/** A thread: its comments in the UI font, its actions as buttons (their keys are the view mode's). */
export function ThreadView({
  page,
  node,
  thread,
}: {
  readonly page: ExtensionPage;
  readonly node: string;
  readonly thread: Thread;
}) {
  return (
    <div className="devhub-view-thread" data-thread={thread.id}>
      {thread.comments.map((comment, index) => (
        <div key={index} className="devhub-view-comment">
          <div className="devhub-view-comment-head">
            <span className="devhub-view-author">{comment.author}</span>
            {comment.time === undefined ? null : (
              <span className="devhub-view-time">{comment.time}</span>
            )}
          </div>
          <MarkdownView node={{ type: "markdown", text: comment.markdown }} />
        </div>
      ))}
      {(thread.actions ?? []).length === 0 ? null : (
        <div className="devhub-view-actions">
          {(thread.actions ?? []).map((action) => (
            <ActionButton
              key={action.name}
              action={action}
              onPress={() => {
                page.act(action.name, { node, row: thread.id });
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * Where a view finds its composer's field. `pending`: it is to have the keys
 * once it exists; `reveal`: scroll its zone into sight (Monaco draws only
 * the zones in sight).
 */
export interface ComposerField {
  current: HTMLTextAreaElement | null;
  pending: boolean;
  reveal: () => void;
}

/** Scroll `editor` so the zone under view line `after` is in sight. */
export function revealZone(
  editor: monaco.editor.ICodeEditor,
  after: number,
): void {
  const top = editor.getBottomForLineNumber(after);
  const height = editor.getLayoutInfo().height;
  const scroll = editor.getScrollTop();
  if (top < scroll || top > scroll + height * 0.6) {
    editor.setScrollTop(Math.max(0, top - height / 3));
  }
}

/**
 * The comment being written. Its text is the person's until they leave it
 * (`<Esc>`, a click elsewhere): then the change is reported, as a form
 * field's is. `<D-CR>`/`<C-CR>` and the submit's key submit; the cancel's
 * key cancels.
 */
export function ComposerView({
  page,
  node,
  composer,
  focusRef,
}: {
  readonly page: ExtensionPage;
  readonly node: string;
  readonly composer: Composer;
  /** Where the view finds the field, to give it the keys. */
  readonly focusRef: ComposerField;
}) {
  const [draft, setDraft] = useState(composer.value);
  const told = useRef(composer.value);
  // The part's word on the text wins.
  useEffect(() => {
    told.current = composer.value;
    setDraft(composer.value);
  }, [composer.value]);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const latest = useRef({ draft, composer });
  latest.current = { draft, composer };

  const report = (value: string) => {
    if (value === told.current) return;
    told.current = value;
    page.act(composer.change, {
      node,
      field: { id: composer.id, value },
    });
  };

  // Keys by a native listener: Monaco's own, on the editor's element, never
  // hear the field's.
  useEffect(() => {
    const element = field.current;
    if (element === null) return;
    const onKey = (event: KeyboardEvent) => {
      event.stopPropagation();
      const read = readKey(event, false);
      if (read.kind !== "key") return;
      const { draft: value, composer: now } = latest.current;
      const submit =
        read.key === "<D-CR>" ||
        read.key === "<C-CR>" ||
        (now.submit.key !== undefined && read.key === now.submit.key);
      if (submit) {
        event.preventDefault();
        report(value);
        page.act(now.submit.name, {
          node,
          field: { id: now.id, value },
        });
      } else if (now.cancel.key !== undefined && read.key === now.cancel.key) {
        event.preventDefault();
        page.act(now.cancel.name, { node, field: { id: now.id, value } });
      } else if (read.key === "<Esc>") {
        event.preventDefault();
        leave(element);
      }
    };
    element.addEventListener("keydown", onKey);
    return () => {
      element.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- reads `latest`
  }, [page, node]);

  return (
    <div className="devhub-view-composer" data-composer={composer.id}>
      <textarea
        ref={(element) => {
          field.current = element;
          focusRef.current = element;
          if (element !== null && focusRef.pending) {
            focusRef.pending = false;
            focusRef.reveal();
            focusWhenPlaced(element);
          }
        }}
        className={`devhub-view-composer-input ${PAGE_INPUT}`}
        value={draft}
        placeholder={composer.placeholder}
        aria-label={composer.placeholder ?? composer.submit.label}
        rows={3}
        onChange={(event) => {
          setDraft(event.target.value);
        }}
        onBlur={() => {
          report(latest.current.draft);
        }}
      />
      <div className="devhub-view-actions">
        <ActionButton
          action={composer.submit}
          onPress={() => {
            report(draft);
            page.act(composer.submit.name, {
              node,
              field: { id: composer.id, value: draft },
            });
          }}
        />
        <ActionButton
          action={composer.cancel}
          onPress={() => {
            page.act(composer.cancel.name, {
              node,
              field: { id: composer.id, value: draft },
            });
          }}
        />
      </div>
    </div>
  );
}

/**
 * Give a zone's field the keys once Monaco draws the zone (on its next
 * frame, and only in sight): a detached or hidden element takes no focus.
 */
export function focusWhenPlaced(element: HTMLElement, tries = 40): void {
  if (element.isConnected && element.getClientRects().length > 0) {
    element.focus();
  } else if (tries > 0) {
    setTimeout(() => {
      focusWhenPlaced(element, tries - 1);
    }, 25);
  }
}

/** Out of the composer: the keys go back to the page (the area's element with them). */
function leave(element: HTMLElement): void {
  element.blur();
  const back = element.parentElement?.closest<HTMLElement>(".side-page");
  back?.focus();
}

// ---- the view's search line and its refused actions ------------------------

function useViewKeys(keys: ViewKeys | undefined): number {
  return useSyncExternalStore(
    (listener) => keys?.subscribe(listener) ?? (() => undefined),
    () => keys?.version ?? 0,
  );
}

/**
 * The line `/` or `?` waits for, under the view: the one command line
 * (`CommandLine.tsx`), drawn in the flow under the view, run in its engine
 * (`ViewKeys.lineContext`). It is the Editor's `/` `?`: the same field and
 * keys, history, and what it finds shown as it is typed. Done or cancelled,
 * the page has the keys again. Otherwise the engine's last word is said
 * there, as the Editor's windows say it (`feedback.ts`): a key that cannot
 * do anything (a search that found nothing) says nothing, another error its
 * words without Vim's code (a change in the read-only view).
 */
export function ViewLine({ keys }: { readonly keys: ViewKeys | undefined }) {
  useViewKeys(keys);
  const holder = useRef<HTMLDivElement | null>(null);
  const kind = keys?.line;
  // One context per line opened: the line keeps the one it was made with.
  // What had the keys when `/` was typed (the side area's page, the
  // Editor's own field) has them again when the line is left.
  const context = useMemo(() => {
    if (keys === undefined || (kind !== "/" && kind !== "?")) return undefined;
    const had = document.activeElement;
    return keys.lineContext(kind, () => {
      const element = holder.current;
      const active = document.activeElement;
      if (active instanceof HTMLElement && element?.contains(active))
        active.blur();
      if (had instanceof HTMLElement && had.isConnected) had.focus();
    });
  }, [keys, kind]);
  if (keys === undefined) return null;
  if (context === undefined || (kind !== "/" && kind !== "?")) {
    const message = keys.message;
    if (message === undefined || message.text === "") return null;
    const error = message.error || /^E\d+:/u.test(message.text);
    if (error && feedbackOf(message.text, "keys").kind === "none") return null;
    return (
      <div
        className="devhub-view-message"
        role={error ? "alert" : "status"}
        data-error={error ? "" : undefined}
      >
        {error ? plainText(message.text) : message.text}
      </div>
    );
  }
  return (
    <div ref={holder} className="devhub-view-line">
      <CommandLine
        kind={kind}
        start=""
        note={keys.lineNote}
        context={context}
      />
    </div>
  );
}

/** The node's actions this view refuses (taken keys, unknown overrides), said, not bound. */
export function ViewRefused({ keys }: { readonly keys: ViewKeys | undefined }) {
  useViewKeys(keys);
  const refused = keys?.refused() ?? [];
  if (refused.length === 0) return null;
  return (
    <div
      className="devhub-extension-page-status"
      data-kind="failed"
      role="alert"
    >
      このビューの割り当てられていないキー: {refused.join("; ")}
    </div>
  );
}
