/** A command's output: `docs/editor.md` "Command output". */

import type { CommandOutput } from "../../model/commandLine";
import type { BufferId } from "../core/types";
import { addList } from "./buffers";
import { splitWindow } from "./windows";
import {
  andThen,
  isShown,
  ok,
  withBuffer,
  type ListContent,
  type Session,
  type SessionStep,
} from "./model";

export const OUTPUT_HEIGHT = 12;

export function outputBuffer(
  session: Session,
  command: string,
): BufferId | undefined {
  for (const entry of session.buffers.values())
    if (entry.kind === "list" && entry.list?.output === command)
      return entry.number;
  return undefined;
}

export function showOutput(
  session: Session,
  output: CommandOutput & {
    readonly about?: BufferId;
  },
): SessionStep {
  const known = outputBuffer(session, output.command);
  const now = {
    text: output.text,
    ...(output.about === undefined ? {} : { about: output.about }),
  };
  const added =
    known === undefined
      ? addList(session, {
          title: output.command,
          output: output.command,
          ...now,
        })
      : undefined;
  const step =
    added === undefined ? outputNow(session, known!, now) : ok(added.session);
  const buffer = added?.bufferId ?? known!;
  if (isShown(step.session, buffer)) return step;
  // Its lines, and the row over them that names the window: less than two of them high.
  const lines = Math.min(output.text.split("\n").length, OUTPUT_HEIGHT) + 2;
  return andThen(step, (next) =>
    splitWindow(next, {
      side: "down",
      on: { kind: "buffer", bufferId: buffer },
      size: lines,
      focus: false,
    }),
  );
}

/** For a live output (`:lsp info`). */
export function refreshOutput(
  session: Session,
  command: string,
  text: string,
): SessionStep {
  const buffer = outputBuffer(session, command);
  if (buffer === undefined) return ok(session);
  if (session.buffers.get(buffer)?.list?.text === text) return ok(session);
  return outputNow(session, buffer, { text });
}

function outputNow(
  session: Session,
  bufferId: BufferId,
  now: Partial<ListContent>,
): SessionStep {
  const entry = session.buffers.get(bufferId)!;
  return ok(
    withBuffer(session, { ...entry, list: { ...entry.list!, ...now } }),
    entry.loaded ? [{ type: "listText", bufferId }] : [],
  );
}
