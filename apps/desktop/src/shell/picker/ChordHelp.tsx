/** The key help (`show_chord_help`): the rows `model/chordHelp.ts` makes, in the picker. */

import type { ChordHelpRow } from "../../model/chordHelp";
import { commandTitle } from "../../model/commands";
import { useMemo } from "react";
import { searchNames } from "../../model/fuzzy";
import { describeKeys } from "../../model/keybindings";
import type { Key } from "../../model/vimKeys";
import { displayKeys } from "../../model/keyNotation";
import { Picker } from "../components/shell/Picker";

export interface ChordHelpProps {
  readonly rows: readonly ChordHelpRow[];
  /** The index of the row to run, or nothing when the help was closed. */
  readonly onDismiss: (chosen?: number) => void;
}

const shown = (keys: readonly Key[]) => displayKeys(describeKeys(keys));

function Keys({ chord }: { readonly chord: readonly Key[] }) {
  const before = shown(chord.slice(0, -1));
  return (
    <kbd className="mac-keycap">
      {before === "" ? null : (
        <span className="picker-keys-before">{before} </span>
      )}
      {shown(chord.slice(-1))}
    </kbd>
  );
}

export function ChordHelp({ rows, onDismiss }: ChordHelpProps) {
  const items = useMemo(
    () =>
      rows.map((row, index) => {
        return {
          id: String(index),
          index,
          label: row.label,
          ...(row.also === undefined ? {} : { description: row.also }),
          names: searchNames([
            row.label,
            row.also ?? "",
            ...row.chords.map(shown),
          ]),
          group: row.group,
          accessory: () => (
            <span className="picker-keys">
              {row.needs}
              {row.chords.map((chord) => (
                <Keys key={shown(chord)} chord={chord} />
              ))}
            </span>
          ),
        };
      }),
    [rows],
  );
  return (
    <Picker
      preview={{ kind: "none" }}
      title={commandTitle("show_chord_help")}
      question="プレフィックスのキーを押して離し、次のキーを押します。名前かキーで絞り込み、Return で実行できます。"
      items={items}
      emptyNoMatch="一致するキーはありません。キーのないコマンドは、コマンドラインから実行できます。"
      onChoose={({ row }) => {
        onDismiss(row.index);
      }}
      onCancel={() => {
        onDismiss();
      }}
    />
  );
}
