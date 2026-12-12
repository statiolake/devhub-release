/**
 * The Editor's `:` line: the command line (`lineEditor.ts`), drawn where
 * VS Code draws its Quick Input (`Chrome.tsx` places it). Its history is
 * the Editor's `:` lines, its registers and settings the Editor's; what it
 * runs goes to the controller as a typed line did (`handleLine`), and a
 * line that failed comes back with why under it (`Chrome.lineNote`).
 * Completion is the `:` line's own (`core/cmdlineComplete.ts`), read
 * through the line's language features: the directory a file word needs is
 * listed, and an extension's command asked, before the items are given.
 *
 * `/` and `?` keep their search field (`CommandLine.tsx`): a pattern is not
 * a command line.
 */

import { useEffect, useRef } from "react";
import type { Completions } from "../../model/commandLine";
import {
  candidatesAt,
  completionSite,
  extensionKey,
  extensionNeeded,
  listingNeeded,
  type DirectoryEntry,
} from "../core/cmdlineComplete";
import type { Rect } from "../session/layout";
import { box } from "./CommandLine";
import type { EditorController, LineNote } from "./controller";
import { LineEditor } from "./lineEditor";

export function ExLine({
  rect,
  start,
  note,
  controller,
}: {
  readonly rect: Rect;
  readonly start: string;
  readonly note: LineNote | undefined;
  readonly controller: EditorController;
}) {
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const element = root.current;
    if (!element) return;
    const listings = new Map<string, readonly DirectoryEntry[]>();
    const answers = new Map<string, readonly string[]>();
    const source = () => controller.completionSource(listings, answers);
    const complete = async (
      text: string,
      caret: number,
    ): Promise<Completions> => {
      const site = completionSite(text, caret, source().registry);
      if (site === undefined) return { from: caret, to: caret, items: [] };
      const asked = extensionNeeded(site);
      if (asked !== undefined) {
        const key = extensionKey(asked.command, asked.before);
        if (!answers.has(key)) {
          answers.set(
            key,
            await controller.completeForExtension(asked.command, asked.before),
          );
        }
      }
      const directory = listingNeeded(site, source().names);
      if (directory !== undefined && !listings.has(directory)) {
        listings.set(directory, await controller.listForCompletion(directory));
      }
      return {
        from: site.from,
        to: caret,
        items: candidatesAt(site, source()).map((one) => ({
          insert: one.text,
          label: one.label,
          ...(one.detail === undefined ? {} : { detail: one.detail }),
        })),
      };
    };
    const line = new LineEditor({
      root: element,
      history: controller.cmdlineEnv().history(":"),
      start,
      complete,
      submit: (text) => {
        controller.handleLine(text);
        controller.focus();
      },
      cancel: () => {
        controller.cancelLine();
        controller.focus();
      },
      edited: (text) => {
        controller.lineEdited();
        controller.previewSearch(":", text);
      },
      say: (text) => {
        controller.report({ summary: text });
      },
      shared: controller.lineServices(),
      commands: controller.lineCommands,
      ...controller.editorFont,
      optionIsMeta: () => false,
    });
    controller.lineOpened();
    return () => {
      line.dispose();
    };
  }, [controller, start]);

  return (
    <div
      className="devhub-editor-cmdline"
      data-kind="command"
      style={box(rect)}
    >
      <div className="devhub-editor-cmdline-field">
        <span className="devhub-editor-cmdline-kind" aria-hidden="true">
          :
        </span>
        <div
          ref={root}
          className="devhub-editor-cmdline-line"
          aria-label="コマンド"
        />
      </div>
      {note === undefined ? null : (
        <div className="devhub-editor-cmdline-note" role="alert">
          {note.text}
        </div>
      )}
    </div>
  );
}
