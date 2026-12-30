/**
 * A question in DevHub's quick pick (`docs/native-picker.md`): rows to choose
 * from, a line to type, or a confirmation, which is drawn as a dialog.
 *
 * The asker's prompt heads it, and who is asking ("Editor") is not drawn: the
 * person just asked it, in the editor in front of them. A prompt of more than
 * one line is headed by its first, and the rest is the sentence under the
 * heading, drawn whole: the heading is one line and gives way at its end, which
 * would cut off what a later line says (a pane question's `devhub` command
 * line, `docs/terminal-permission.md`).
 */

import type { ModalResponse } from "../../ipc/picker";
import { useMemo } from "react";
import { agoWords } from "../../model/clockTime";
import { searchNames } from "../../model/fuzzy";
import {
  NOTHING_LISTED,
  Picker,
  type PickerItem,
} from "../components/shell/Picker";
import { PageKindGlyph } from "../pane/PaneHandle";
import { Dialog } from "../components/shell/Dialog";
import { Facts, Reach } from "../components/shell/Facts";
import type { SessionRowWire } from "../../ipc/sessions";
import { quickPickAsks, type QuickPickRequestWire } from "../../ipc/quickPick";
import {
  SessionPreview,
  useSessionPreview,
} from "../components/shell/sessionRows";
import { usePicker } from "./PickerContext";
import { useWorkspaceFiles } from "./workspaceFiles";

/**
 * The rows of a confirmation, by what each does: one that refuses, with one
 * that goes on, one that destroys, or one of each. Undefined: `rows` are a
 * list.
 */
function confirmationOf(rows: QuickPickRequestWire["rows"]) {
  const at = (is: (row: (typeof rows)[number]) => boolean) =>
    rows.flatMap((row, index) => (is(row) ? [index] : []));
  const [refusing, ...others] = at((row) => row.refuses === true);
  const destroying = at((row) => row.refuses !== true && row.destroys === true);
  const going = at((row) => row.refuses !== true && row.destroys !== true);
  if (
    refusing === undefined ||
    others.length > 0 ||
    rows.length < 2 ||
    destroying.length > 1 ||
    going.length > 1
  )
    return undefined;
  return {
    refusing,
    goesOn: going[0],
    second: going[0] !== undefined && rows[going[0]]?.alternative === true,
    destroys: destroying[0],
  };
}

function SessionRowPreview({ row }: { readonly row: SessionRowWire }) {
  const { previewAgentSession } = usePicker();
  const preview = useSessionPreview({
    key: `${row.profileId}:${row.session}`,
    cli: row.cli,
    cwd: row.cwd,
    read: (cwd) =>
      previewAgentSession(row.place, row.profileId, row.session, cwd),
  });
  return <SessionPreview preview={preview} empty={false} />;
}

function sessionAge(
  session: SessionRowWire | undefined,
  now: number,
): Pick<PickerItem, "accessory"> {
  if (session?.updatedAt === undefined) return {};
  const age = agoWords(now - session.updatedAt);
  return { accessory: () => age };
}

/** A row, and what choosing it answers: its index, or a file's path. */
interface AnswerRow extends PickerItem {
  readonly answer: ModalResponse;
}

export interface QuickPickProps {
  readonly request: QuickPickRequestWire;
  /** The row's index or the text typed; nothing when cancelled. */
  readonly onDismiss: (answer?: ModalResponse) => void;
}

export function QuickPick({ request, onDismiss }: QuickPickProps) {
  const now = useMemo(() => Date.now(), []);
  const files = useWorkspaceFiles(request.files?.workspaceId);
  const own = useMemo(
    (): readonly AnswerRow[] =>
      request.rows.map((row, index) => ({
        id: String(index),
        answer: index,
        label: row.label,
        ...(row.glyph === undefined
          ? {}
          : { glyph: <PageKindGlyph glyph={row.glyph} /> }),
        // Sessions stand among rows of one line, and may come after them:
        // in a list they join, what a row says is on its own line, so that
        // the rows keep their height.
        ...(row.detail === undefined
          ? {}
          : request.sessionPreview !== true
            ? { detail: row.detail }
            : { description: row.detail }),
        // A session is found by all that names it, as in the other lists of
        // them: its Agent, what the CLI calls it, the profile, the branch.
        ...(row.session === undefined || row.detail === undefined
          ? {}
          : { names: searchNames([row.detail, row.label]) }),
        ...sessionAge(row.session, now),
        ...(row.session === undefined || request.sessionPreview !== true
          ? {}
          : {
              preview: {
                kind: "still" as const,
                node: <SessionRowPreview row={row.session} />,
              },
            }),
        ...(row.english === undefined ? {} : { english: row.english }),
        ...(row.unavailable === undefined
          ? {}
          : { unavailable: row.unavailable }),
      })),
    [request.rows, request.sessionPreview, now],
  );
  const items = useMemo(() => [...own, ...files.rows], [own, files.rows]);
  const input = request.input;
  const [heading = "", ...under] = quickPickAsks(request).split("\n");
  const sentence = under.join("\n").trim();

  if (input !== undefined)
    return (
      <Dialog
        title={heading}
        question={sentence === "" ? undefined : sentence}
        field={{
          label: heading,
          initial: input.default,
          ...(input.problem === undefined ? {} : { error: input.problem }),
        }}
        answers={{ default: { id: "answer", label: "OK" } }}
        onChoose={(_id, text) => {
          onDismiss(text);
        }}
        onCancel={() => {
          onDismiss();
        }}
      />
    );
  const asked = confirmationOf(request.rows);
  if (asked !== undefined) {
    const { refusing, goesOn, second, destroys } = asked;
    const answerAt = (index: number) => {
      const row = request.rows[index]!;
      return {
        id: String(index),
        label: row.label,
        ...(row.unavailable === undefined
          ? {}
          : { unavailable: row.unavailable }),
      };
    };
    return (
      <Dialog
        title={heading}
        question={sentence === "" ? undefined : sentence}
        {...(request.facts?.reach === undefined
          ? {}
          : { size: "wide" as const })}
        answers={{
          ...(goesOn === undefined
            ? {}
            : second
              ? { alternative: answerAt(goesOn) }
              : { default: answerAt(goesOn) }),
          ...(destroys === undefined
            ? {}
            : { destructive: answerAt(destroys) }),
        }}
        cancel={{ label: request.rows[refusing]?.label }}
        onChoose={(id) => {
          onDismiss(
            [goesOn, destroys].find(
              (index) => index !== undefined && answerAt(index).id === id,
            ),
          );
        }}
        onCancel={() => {
          onDismiss(refusing);
        }}
      >
        {request.facts === undefined ? null : (
          <>
            {request.facts.reach === undefined ? null : (
              <Reach reach={request.facts.reach} />
            )}
            <Facts facts={request.facts.more} />
          </>
        )}
      </Dialog>
    );
  }
  return (
    <Picker
      preview={request.sessionPreview === true ? "rows" : "none"}
      title={heading}
      question={sentence === "" ? undefined : sentence}
      items={items}
      {...NOTHING_LISTED}
      waiting={files.waiting}
      note={files.note}
      {...(request.files === undefined
        ? {}
        : { onQueryChange: files.typed, queryDelayMs: 0 })}
      onChoose={({ row }) => {
        onDismiss(row.answer);
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
