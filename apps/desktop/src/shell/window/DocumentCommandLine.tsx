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

import { useEffect, useMemo, useRef, useState } from "react";
import type { CommandLineNowWire } from "../../ipc/commandLine";
import {
  exCommand,
  extensionCommandEnglish,
  extensionCommandTitle,
} from "../../model/commandLineEntries";
import { builtinRegistry } from "../../editor/core/builtins";
import type { LineAnswer } from "../../model/commandLine";
import { hostPlatform } from "../../model/keyNotation";
import {
  CommandLine,
  type LineContext,
  type LineNote,
} from "../../editor/page/CommandLine";
import { commandHistory } from "../../editor/page/commandHistory";
import { editorCommands } from "../../editor/page/lineCompletion";
import { prepareLine } from "../../editor/page/lineEditor";
import { setDocumentLine } from "../../editor/page/lineLayer";
import {
  subscribeEditorTheme,
  wornEditorTheme,
} from "../../editor/monaco/theme";
import { whenIdle } from "../whenIdle";
import { toAppError } from "../failure";
import { shellBridge } from "./bridge";
import { documentCommands } from "./documentCommands";
import { documentLineServices } from "./documentLine";
import { Refusal } from "../../model/refusal";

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
  /** The line on screen now, for an answer that comes after the line it is of closed. */
  const shown = useRef<Open | undefined>(undefined);
  useEffect(() => {
    shown.current = open;
  }, [open]);
  useEffect(() => {
    // And once more when the Editor's theme is worn: its font is measured
    // and its colours drawn by the first line in them. When idle, and one
    // for all that come at once.
    let asked = false;
    let gone = false;
    const again = () => {
      if (asked) return;
      asked = true;
      whenIdle(() => {
        asked = false;
        if (!gone) prepareLine(document);
      });
    };
    if (wornEditorTheme() !== undefined) again();
    const stop = subscribeEditorTheme(again);
    return () => {
      gone = true;
      stop();
    };
  }, []);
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
      // Read each time: the extensions' come with `entries`.
      get editorCommands() {
        return [
          ...editorCommands(builtinRegistry(hostPlatform())),
          ...extensionEditorCommands.map((one) =>
            exCommand(
              {
                name: one.ex,
                title: extensionCommandTitle(one.name),
                english: extensionCommandEnglish(one.name),
              },
              false,
            ),
          ),
        ];
      },
      history: commandHistory(),
      runDevHub: (typed, runner) => {
        setOpen(undefined);
        back();
        runner
          .then((who): LineAnswer | null | Promise<LineAnswer | null> =>
            who.kind === "refused"
              ? { kind: "refused", reason: who.message }
              : // No Editor here to show output in: main says a `--help` as a
                // notice. What comes back is why the line was refused.
                shellBridge().runCommandLine(
                  who.kind === "devhub" ? (who.line ?? typed) : typed,
                  true,
                ),
          )
          .then((answer) => {
            if (answer?.kind !== "refused") return;
            // Another line is typed by now: it is not taken away.
            if (shown.current !== undefined) {
              shellBridge().raiseFailure(
                toAppError(new Refusal(`:${typed}: ${answer.reason}`)),
              );
              return;
            }
            // Said under the line, opened again with it: where it was typed.
            setOpen({
              serial: open.serial + 1,
              start: typed,
              note: { text: answer.reason, error: true },
              had: open.had,
            });
          })
          .catch((failure: unknown) => {
            shellBridge().raiseFailure(toAppError(failure));
          });
      },
      cancel: (refocus) => {
        setOpen(undefined);
        if (refocus) back();
      },
      commands: documentCommands,
      shared: documentLineServices((refused) => {
        shellBridge().raiseFailure(toAppError(new Refusal(refused)));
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
