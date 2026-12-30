/**
 * The leader's memory as the person reads and edits it (`docs/orchestrator.md`,
 * "The leader's memory"), in the board's sheet (`OrchestratorSheet.tsx`). The
 * text is the board's (`OrchestratorBoardWire.memory`) as it stood when it
 * opened; the last lesson reading that failed is said as the board has it now.
 */

import { LEADER_MEMORY_IS } from "../../model/injectedTexts";
import { useEffect, useRef, useState } from "react";
import { shellBridge } from "../window/bridge";
import { clockTime } from "../../model/clockTime";
import type { OrchestratorBoardWire } from "../../ipc/orchestratorBoard";
import { useBoardDraft, useBoardDrafts } from "./boardDrafts";
import { boardDraftsHere } from "./orchestratorMemory";
import { OrchestratorSheet, useSheetAnswer } from "./OrchestratorSheet";

const LEADERS_MEMORY = "リーダーの記憶";

type MemoryText = OrchestratorBoardWire["memory"];

export function MemoryEditor({
  memory,
  onClose,
}: {
  /** What opening reads. */
  readonly memory: MemoryText;
  /** The keys go back to the board. */
  readonly onClose: () => void;
}) {
  const [opened, setOpened] = useState<MemoryText | undefined>();
  const kept = useBoardDrafts();
  const current = useRef(memory);
  current.current = memory;
  useEffect(
    () =>
      shellBridge().onOpenOrchestratorMemory(() => {
        setOpened(current.current);
      }),
    [],
  );
  if (opened === undefined || !kept) return null;
  return (
    <MemorySheet
      opened={opened}
      memory={memory}
      onClose={() => {
        setOpened(undefined);
        onClose();
      }}
    />
  );
}

interface Edited extends Pick<MemoryText, "digest" | "text"> {
  readonly base: string | undefined;
}

/**
 * What was being changed when it was last put away, and the memory that was
 * made on.
 */
function changed(): Omit<Edited, "base"> | undefined {
  for (const { of, words } of boardDraftsHere())
    if (of.kind === "leaderMemory") return { digest: of.digest, text: words };
  return undefined;
}

function MemorySheet({
  opened,
  memory,
  onClose,
}: {
  /** As it stood when this was opened. */
  readonly opened: MemoryText;
  readonly memory: MemoryText;
  readonly onClose: () => void;
}) {
  /**
   * `base`: the text of the memory the words are a change of, where it is
   * known.
   */
  const [edited, setEdited] = useState<Edited>(() => {
    const were = changed() ?? opened;
    return {
      digest: were.digest,
      text: were.text,
      base: were.digest === opened.digest ? opened.text : undefined,
    };
  });
  const { over } = useBoardDraft(
    { kind: "leaderMemory", digest: edited.digest },
    edited.text === edited.base ? "" : edited.text,
    // None: the memory is as it was.
    (text) => {
      setEdited({ ...edited, text: text === "" ? (edited.base ?? "") : text });
    },
  );
  const { answer, give, clear } = useSheetAnswer(over, onClose);
  /** Made on a memory that is not the one there now: main refuses it. Not said while its own save goes: that moves the memory. */
  const outdated = edited.digest !== memory.digest && !answer.busy;
  const save = () =>
    give(() =>
      shellBridge().saveOrchestratorMemory(edited.text, edited.digest),
    );
  return (
    <OrchestratorSheet
      id="orchestrator-memory-editor"
      opened={opened}
      label={LEADERS_MEMORY}
      hint={`${LEADERS_MEMORY}。${LEADER_MEMORY_IS}を、1 行に 1 つ書きます。行を消すと忘れ、書き直すと置き換わります。保存すると、リーダーに今の記憶が渡ります。`}
      note={
        <>
          {memory.failure === undefined ? null : (
            <p className="orchestrator-composer-error" role="status">
              {`前回の教訓の読み取りに失敗しました（${clockTime(memory.failure.at, Date.now())}、${memory.failure.from} の答え）: ${memory.failure.reason}`}
            </p>
          )}
          {outdated ? (
            <p className="orchestrator-composer-error" role="status">
              これを書いたあとでリーダーの記憶が変わったため、このままでは保存できません。残したい行をコピーしてから、今の記憶に戻して書き直してください。{" "}
              <button
                type="button"
                className="mac-button"
                data-size="small"
                onClick={() => {
                  clear();
                  setEdited({
                    digest: memory.digest,
                    text: memory.text,
                    base: memory.text,
                  });
                }}
              >
                今の記憶に戻す
              </button>
            </p>
          ) : null}
        </>
      }
      field={{
        label: LEADERS_MEMORY,
        placeholder: "（まだ何もありません）",
        rows: 8,
      }}
      text={edited.text}
      onText={(text) => setEdited({ ...edited, text })}
      answer={{
        label: "保存",
        busy: answer.busy,
        disabled: outdated,
        run: save,
      }}
      failure={answer.failure}
      onClose={onClose}
    />
  );
}
