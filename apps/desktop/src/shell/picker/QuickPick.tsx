/**
 * A page's question in DevHub's quick pick — rows to choose from, or a
 * line to type — such as the Editor's file tree asks (`docs/native-picker.md`,
 * "Quick pick").
 *
 * The program says what is asked and what the answers are; this is the
 * ordinary picker, so typing filters with the shared scorer, the arrows and
 * Ctrl-N / Ctrl-P move, Return answers and Escape cancels — the keys every
 * other question DevHub asks takes. The answer goes back to the program
 * (the row's index, or the text typed), which goes on from its callback.
 *
 * The heading band is the question: the program's prompt is what the sheet
 * has to say first, so it is the title, and who is asking ("Editor") is not
 * drawn — the person just asked it, in the editor in front of them. A
 * prompt of more than one line is headed by its first, and the rest is the
 * sentence under the heading, drawn whole: the heading is one line and gives
 * way at its end, which would cut off what a later line says (a pane
 * question's `devhub` command line, `docs/decisions/layout.md`). An input
 * is the field alone, and Return answers with what is in it: no list, and no
 * row that means "what was typed".
 */

import { useMemo } from "react";
import { Picker, type PickerItem } from "../components/shell/Picker";
import { Dialog } from "../components/shell/Dialog";
import type { QuickPickRequestWire, SessionRowWire } from "../../ipc/contract";
import {
  relativeTime,
  SessionPreview,
  useSessionPreview,
} from "../components/shell/sessionRows";
import { usePicker } from "./PickerContext";

/**
 * An earlier session's last exchanges, beside its row: the preview the
 * agent picker shows (`sessionRows.tsx`), read while the row is the one
 * the person is on.
 */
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

export interface QuickPickProps {
  readonly request: QuickPickRequestWire;
  /** The row's index or the text typed; nothing when cancelled. */
  readonly onDismiss: (answer?: number | string) => void;
}

export function QuickPick({ request, onDismiss }: QuickPickProps) {
  const now = useMemo(() => Date.now(), []);
  const items = useMemo(
    (): readonly PickerItem[] =>
      request.rows.map((row, index) => ({
        id: String(index),
        label: row.label,
        ...(row.detail === undefined && row.session?.updatedAt === undefined
          ? {}
          : {
              detail: [
                ...(row.detail === undefined ? [] : [row.detail]),
                ...(row.session?.updatedAt === undefined
                  ? []
                  : [relativeTime(row.session.updatedAt, now)]),
              ].join(" · "),
            }),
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
  const input = request.input;
  // A program that asks nothing in words is only who it is.
  const asked =
    request.question.trim() === "" ? request.title : request.question;
  const [heading = "", ...under] = asked.split("\n");
  const sentence = under.join("\n").trim();

  // One line of typing is not a list: a dialog with one field.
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
  return (
    <Picker
      // The asker's declaration (`sessionPreview`), never the rows': a
      // question whose session rows come later has its column from the start.
      preview={request.sessionPreview === true ? "rows" : "none"}
      title={heading}
      question={sentence === "" ? undefined : sentence}
      items={items}
      emptyNoMatch="一致するものはありません。"
      emptyNoItems="選択できるものはありません。"
      onChoose={({ id }) => {
        onDismiss(Number(id));
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
