/**
 * The key help: every key there is, found by typing.
 *
 * `Cmd+Q ?`. **Nothing here is written down.** The rows arrive from main, built
 * from the command registry (`model/commands.ts`) and from the table actually
 * in effect (`model/chordHelp.ts`), so a person who rebound a key reads their
 * own keyboard, and a command added later appears without anybody
 * remembering to add it.
 *
 * It is the one picker: grouped by what one does while nothing is typed,
 * narrowed by a name, an English name or a key, moved through by the
 * picker's keys. Return runs the row, as its key would.
 */

import { commandTitle } from "../../model/commands";
import { useMemo } from "react";
import type { ChordHelpRowWire } from "../../ipc/modals";
import { searchText } from "../../model/fuzzy";
import { displayKeys } from "../../model/keyNotation";
import { Picker, type PickerItem } from "../components/shell/Picker";

export interface ChordHelpProps {
  readonly rows: readonly ChordHelpRowWire[];
  /** The index of the row to run, or nothing when the help was closed. */
  readonly onDismiss: (chosen?: number) => void;
}

function Keys({ chord }: { readonly chord: string }) {
  const last = chord.lastIndexOf(" ") + 1;
  return (
    <kbd className="mac-keycap">
      {last === 0 ? null : (
        <span className="picker-keys-before">{chord.slice(0, last)}</span>
      )}
      {chord.slice(last)}
    </kbd>
  );
}

export function ChordHelp({ rows, onDismiss }: ChordHelpProps) {
  const items = useMemo(
    (): readonly PickerItem[] =>
      rows.map((row, index) => {
        const chords = row.chords.map((chord) => displayKeys(chord));
        return {
          id: String(index),
          label: row.label,
          ...(row.also === undefined ? {} : { description: row.also }),
          searchText: searchText([row.label, row.also ?? "", ...chords]),
          group: row.group,
          accessory: () => (
            <span className="picker-keys">
              {row.needs}
              {chords.map((chord) => (
                <Keys key={chord} chord={chord} />
              ))}
            </span>
          ),
        };
      }),
    [rows],
  );
  return (
    <Picker
      preview="none"
      title={commandTitle("show_chord_help")}
      question="プレフィックスのキーを押して離し、次のキーを押します。名前かキーで絞り込み、Return で実行できます。"
      items={items}
      emptyNoMatch="一致するキーはありません。キーのないコマンドは、コマンドラインから実行できます。"
      onChoose={({ id }) => {
        onDismiss(Number(id));
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
