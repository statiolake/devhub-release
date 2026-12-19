/**
 * The command line where nothing that has the keys runs one
 * (`editor/page/lineLayer.ts` `setDocumentLine`): `<D-q>:` on the Sidebar,
 * an Agent, a terminal, a page host. The one component in the one place
 * (`CommandLine.tsx`), with no Editor to run in: DevHub's command goes to
 * main, an Editor's is refused with why under the line. What a line DevHub
 * ran says back is under the line, opened again with it: here there is no
 * buffer to show a command's usage in. Closed, the keys go back where they
 * were.
 */

import { useEffect, useMemo, useState } from "react";
import type { CommandLineNowWire } from "../../ipc/contract";
import {
  extensionCommandEnglish,
  extensionCommandTitle,
} from "../../model/commandLineEntries";
import type { LineNote } from "../../editor/page/controller";
import { builtinRegistry } from "../../editor/core/builtins";
import { hostPlatform } from "../../model/keyNotation";
import { CommandLine, type LineContext } from "../../editor/page/CommandLine";
import { commandHistory } from "../../editor/page/commandHistory";
import { editorCommandNames } from "../../editor/page/lineCompletion";
import { prepareLine } from "../../editor/page/lineEditor";
import { setDocumentLine } from "../../editor/page/lineLayer";
import { FALLBACK_ERROR } from "../failure";
import { shellBridge } from "./bridge";
import { documentCommands } from "./documentCommands";
import { documentLineServices } from "./documentLine";

interface Open {
  readonly serial: number;
  readonly start: string;
  readonly note: LineNote | undefined;
  /** What had the keys when it opened: it has them again when the line closes. */
  readonly had: Element | null;
}

/** The enabled extensions' Editor commands, as main last named them: named here, refused. */
let extensionEditorCommands: CommandLineNowWire["extensionEditorCommands"] = [];

export function DocumentCommandLine() {
  const [open, setOpen] = useState<Open | undefined>(undefined);
  useEffect(() => {
    // The line made once ahead, out of sight, before this document can
    // open one: no line pays Monaco's first editor (`prepareLine`).
    prepareLine(document);
    return setDocumentLine(() => {
      const active = document.activeElement;
      setOpen(
        (was) =>
          was ?? {
            serial: 0,
            start: "",
            note: undefined,
            had: active === document.body ? null : active,
          },
      );
    });
  }, []);
  const context = useMemo((): LineContext | undefined => {
    if (open === undefined) return undefined;
    const back = () => {
      if (open.had instanceof HTMLElement && open.had.isConnected)
        open.had.focus();
    };
    return {
      target: undefined,
      entries: () =>
        shellBridge()
          .commandLineNow()
          .then((now) => {
            extensionEditorCommands = now.extensionEditorCommands;
            return now.entries;
          }),
      editorCommands: [
        ...editorCommandNames(builtinRegistry(hostPlatform())),
        ...extensionEditorCommands.map((one) => ({
          name: one.ex,
          title: extensionCommandTitle(one.name),
          english: extensionCommandEnglish(one.name),
          range: false,
        })),
      ],
      history: commandHistory(),
      runDevHub: (line, typed) => {
        setOpen(undefined);
        back();
        shellBridge()
          // No Editor here to show output in: main says a `--help` as a
          // notice. What comes back is why the line was refused.
          .runCommandLine(line, true)
          .then((answer) => {
            if (answer?.kind !== "refused") return;
            // Said under the line, opened again with it: where it was typed.
            setOpen({
              serial: open.serial + 1,
              start: typed,
              note: { text: answer.why, error: true },
              had: open.had,
            });
          })
          .catch((failure: unknown) => {
            shellBridge().raiseFailure({
              ...FALLBACK_ERROR,
              module: "app",
              summary:
                failure instanceof Error ? failure.message : String(failure),
              timestampMs: Date.now(),
              actions: [],
            });
          });
      },
      cancel: (refocus) => {
        setOpen(undefined);
        if (refocus) back();
      },
      commands: documentCommands,
      shared: documentLineServices((refused) => {
        shellBridge().raiseFailure({
          ...FALLBACK_ERROR,
          module: "editor",
          summary: refused,
          timestampMs: Date.now(),
          actions: [],
        });
      }),
    };
  }, [open]);
  if (open === undefined || context === undefined) return null;
  return (
    <CommandLine
      key={open.serial}
      kind=":"
      start={open.start}
      note={open.note}
      context={context}
    />
  );
}
