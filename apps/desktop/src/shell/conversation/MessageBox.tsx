/**
 * The box a message is written in: its owners differ only in where the message
 * goes and what surrounds the box.
 *
 * It is its page's input for a drop of files (`docs/page-drops.md`).
 */

import { IconButton } from "../components/IconButton";
import { goOnAt } from "../fieldCaret";
import { busyMarks } from "../components/busyMarks";
import type { WorkspaceId } from "../../model/ids";
import { withKeys } from "../../model/keyNotation";
import { BusyGlyph } from "../components/BusyGlyph";
import {
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type TextareaHTMLAttributes,
} from "react";
import { PICTURE_KINDS } from "../../model/pictures";
import { Attachments, type AttachedPictures } from "./attachedImages";
import { DictationWaveform } from "./DictationWaveform";
import {
  DictationControls,
  DictationTentative,
  useFieldDictation,
  type DictatedField,
} from "./FieldDictation";
import { pressFocusesField } from "./fieldClick";
import { PictureIcon, SendIcon } from "./icons";
import { useMessageKeys } from "./messageKeys";
import { submitKeys } from "../../editor/page/personKeymap";
import { useDropInput, type DropInput } from "../pageDrops/registry";
import { Refusal } from "../../model/refusal";
import { named } from "../components/named";

export function MessageBox({
  field,
  text,
  setText,
  onWords,
  pictures,
  label,
  placeholder,
  refused = false,
  sendLabel,
  canSend,
  busy = false,
  onSend,
  onKey,
  voice,
  reportFailure,
  lead,
  firstAction,
  backdrop,
  fieldProps,
  onComposing,
  workspaceId,
}: Omit<DictatedField, "setText"> & {
  readonly setText: (value: string | ((current: string) => string)) => void;
  /** Absent where a message carries words only (a group's). */
  readonly pictures?:
    | (AttachedPictures & Required<Pick<DropInput, "attach">>)
    | undefined;
  readonly label: string;
  readonly placeholder: string;
  /** Nothing can be written now: the field and its controls are off. */
  readonly refused?: boolean;
  readonly sendLabel: string;
  readonly canSend: boolean;
  readonly busy?: boolean;
  readonly onSend: () => void;
  /** The owner's keys, after the dictation's own. */
  readonly onKey?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly lead?: ReactNode;
  /**
   * One that comes and goes is drawn there all along (`docs/motion.md`,
   * "Reserved space for late content"), unseen while it has nothing to do
   * (`data-idle`).
   */
  readonly firstAction?: ReactNode;
  /** Behind the field, in its metrics. */
  readonly backdrop?: ReactNode;
  readonly fieldProps?: Omit<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    "value" | "onChange"
  > & {
    readonly onChange?: (field: HTMLTextAreaElement) => void;
    readonly "data-focus-home"?: string;
  };
  readonly workspaceId?: WorkspaceId | undefined;
  readonly onComposing?: (composing: boolean) => void;
}) {
  const {
    dictation,
    language,
    cycleLanguage,
    onKey: dictationKey,
    onFieldFocus,
  } = useFieldDictation({
    voice,
    reportFailure,
    field,
    text,
    setText,
    ...(onWords === undefined ? {} : { onWords }),
  });
  const keys = useMessageKeys(onSend, (event) => {
    // A recording thrown away on Esc does nothing else as well.
    if (dictationKey(event)) return;
    onKey?.(event);
  });
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useDropInput(box, {
    quoting: "plain",
    // At the field's selection, as dictated words go in, whether or not the
    // field has the keys now (a question was just answered over it).
    insert: (words) => {
      const element = field.current;
      if (element === null || refused)
        throw new Refusal("いまはここに書き込めません");
      const start = element.selectionStart;
      const end = element.selectionEnd;
      const caret = start + words.length;
      setText(
        (current) => current.slice(0, start) + words + current.slice(end),
      );
      goOnAt(element, caret);
    },
    ...(pictures === undefined ? {} : { attach: pictures.attach }),
    ...(workspaceId === undefined ? {} : { workspaceId }),
  });
  const { onChange: changed, ...rest } = fieldProps ?? {};
  const sends = canSend && !refused;
  return (
    <div
      ref={box}
      className="mac-field-box conversation-composer-box"
      data-disabled={refused || undefined}
      data-dictating={dictation.analyser !== undefined || undefined}
      // A press on the box's padding, the field's wrapper or the toolbar's
      // empty stretch is a press on the field; one on a control is not.
      onMouseDown={(event) => {
        pressFocusesField(event, field.current);
      }}
    >
      {dictation.analyser !== undefined ? (
        <DictationWaveform analyser={dictation.analyser} />
      ) : null}
      {pictures === undefined ? null : <Attachments {...pictures} />}
      <div className="conversation-composer-field">
        {backdrop}
        <textarea
          ref={field}
          data-draft=""
          className="mac-field-grows conversation-composer-input"
          aria-label={label}
          rows={1}
          value={text}
          disabled={refused}
          placeholder={placeholder}
          {...rest}
          onChange={(event) => {
            setText(event.target.value);
            changed?.(event.target);
          }}
          onFocus={onFieldFocus}
          {...keys}
          onCompositionStart={() => {
            keys.onCompositionStart();
            onComposing?.(true);
          }}
          onCompositionEnd={() => {
            keys.onCompositionEnd();
            onComposing?.(false);
          }}
          onPaste={(event) => {
            const files = [...event.clipboardData.files];
            if (files.length === 0 || pictures === undefined) return;
            event.preventDefault();
            pictures.attach(files);
          }}
        />
      </div>
      <DictationTentative dictation={dictation} />
      <div className="conversation-composer-toolbar">
        {lead}
        <div className="conversation-composer-actions">
          {firstAction}
          {voice !== undefined ? (
            <DictationControls
              dictation={dictation}
              language={language}
              disabled={refused}
              cycleLanguage={cycleLanguage}
            />
          ) : null}
          {pictures === undefined ? null : (
            <>
              <IconButton
                className="conversation-attach-picture"
                label="画像を添付"
                disabled={refused}
                onPress={() => picker.current?.click()}
              >
                <PictureIcon />
              </IconButton>
              <input
                ref={picker}
                type="file"
                hidden
                multiple
                accept={PICTURE_KINDS.map(({ mediaType }) => mediaType).join(
                  ",",
                )}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  event.target.value = "";
                  pictures.attach(files);
                }}
              />
            </>
          )}
          <button
            type="button"
            className="mac-button conversation-send"
            data-kind={sends ? "primary" : undefined}
            {...named(sendLabel, withKeys(sendLabel, submitKeys()))}
            {...busyMarks(busy)}
            disabled={!sends}
            onClick={onSend}
          >
            <BusyGlyph>
              <SendIcon />
            </BusyGlyph>
          </button>
        </div>
      </div>
    </div>
  );
}
