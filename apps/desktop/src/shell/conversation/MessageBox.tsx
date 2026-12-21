/**
 * The box a message is written in: the one composer's field
 * (`docs/design-language.md`, "The conversation"). The thumbnails of what is
 * attached over the field, the field, and under it a toolbar: what its owner
 * leads it with (a conversation's setting pickers), the microphone, the
 * picture button, what its owner puts before Send (Stop), and Send. A paste
 * of pictures attaches them; text pastes as text. It is its page's input for
 * a drop of files (`pageDrops/registry.ts`): their paths typed into the
 * field, or, as its page chooses, the pictures attached (an Agent's,
 * `docs/page-drops.md`). A press on the box's padding writes. ⌘Return sends
 * (`messageKeys.ts`).
 *
 * Its owners differ only in where the message goes and what surrounds the
 * box: an Agent's conversation (`Composer.tsx`: the draft, the history, the
 * commands) and a task of the plan (`agents/OrchestratorComposer.tsx`: an
 * answer when the task asks, an instruction otherwise).
 */

import { BusyGlyph } from "../components/BusyGlyph";
import {
  useRef,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
  type TextareaHTMLAttributes,
} from "react";
import { SENDABLE_IMAGE_TYPES, type ImageRef } from "../../model/conversation";
import type { VoiceApi } from "../../ipc/voice";
import { Attachments } from "./Composer";
import { DictationWaveform } from "./DictationWaveform";
import {
  DictationControls,
  DictationTentative,
  useFieldDictation,
} from "./FieldDictation";
import { pressFocusesField } from "./fieldClick";
import { PictureIcon, SendIcon } from "./icons";
import { useMessageKeys } from "./messageKeys";
import { submitKeys } from "../../editor/page/personKeymap";
import { DropRefusal, useDropInput } from "../pageDrops/registry";

export function MessageBox({
  field,
  text,
  setText,
  onWords,
  images,
  attach,
  remove,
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
  beforeSend,
  backdrop,
  fieldProps,
  onComposing,
  workspaceId,
}: {
  readonly field: RefObject<HTMLTextAreaElement | null>;
  readonly text: string;
  readonly setText: (value: string | ((current: string) => string)) => void;
  /** Dictated words went into the field. */
  readonly onWords?: () => void;
  readonly images: readonly ImageRef[];
  readonly attach: (files: readonly File[]) => void;
  readonly remove: (image: ImageRef) => void;
  readonly label: string;
  readonly placeholder: string;
  /** Nothing can be written now: the field and its controls are off. */
  readonly refused?: boolean;
  readonly sendLabel: string;
  readonly canSend: boolean;
  /** A message is on its way: Send shows the spinner in its glyph's place. */
  readonly busy?: boolean;
  readonly onSend: () => void;
  /** The owner's keys, after the dictation's own. */
  readonly onKey?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  readonly voice: VoiceApi | undefined;
  readonly reportFailure: (error: unknown) => void;
  /** The toolbar's leading part. */
  readonly lead?: ReactNode;
  /** Before Send, after the picture button. */
  readonly beforeSend?: ReactNode;
  /** Behind the field, in its metrics. */
  readonly backdrop?: ReactNode;
  readonly fieldProps?: Omit<
    TextareaHTMLAttributes<HTMLTextAreaElement>,
    "value" | "onChange"
  > & {
    readonly onChange?: (field: HTMLTextAreaElement) => void;
    readonly "data-focus-home"?: string;
  };
  /**
   * The Workspace the words are about, when the page's is not it (a task's
   * composer on the Orchestrator's page): where a drop's copy goes
   * (`DropInput.workspaceId`).
   */
  readonly workspaceId?: string | undefined;
  /** An IME composition began (`true`) or ended. */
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
        throw new DropRefusal("いまはここに書き込めません");
      const start = element.selectionStart;
      const end = element.selectionEnd;
      const caret = start + words.length;
      setText(
        (current) => current.slice(0, start) + words + current.slice(end),
      );
      requestAnimationFrame(() => {
        element.focus();
        element.setSelectionRange(caret, caret);
      });
    },
    attach,
    ...(workspaceId === undefined ? {} : { workspaceId }),
  });
  const { onChange: changed, ...rest } = fieldProps ?? {};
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
      <Attachments images={images} remove={remove} />
      <div className="conversation-composer-field">
        {backdrop}
        <textarea
          ref={field}
          className="conversation-composer-input"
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
            // Files pasted (a screenshot) are attached; text pastes as text.
            const files = [...event.clipboardData.files];
            if (files.length === 0) return;
            event.preventDefault();
            attach(files);
          }}
        />
      </div>
      <DictationTentative dictation={dictation} />
      <div className="conversation-composer-toolbar">
        {lead}
        <div className="conversation-composer-actions">
          {voice !== undefined ? (
            <DictationControls
              dictation={dictation}
              language={language}
              disabled={refused}
              cycleLanguage={cycleLanguage}
            />
          ) : null}
          {/* Pictures from the device's own library or camera: a phone
              pastes and drops none (`docs/web-ui.md`), so the phone's page
              shows this; the window attaches by paste and drop. */}
          <button
            type="button"
            className="mac-icon-button conversation-attach-picture"
            aria-label="画像を添付"
            title="画像を添付"
            disabled={refused}
            onClick={() => picker.current?.click()}
          >
            <PictureIcon />
          </button>
          <input
            ref={picker}
            type="file"
            hidden
            multiple
            accept={SENDABLE_IMAGE_TYPES.join(",")}
            onChange={(event) => {
              const files = [...(event.target.files ?? [])];
              event.target.value = "";
              attach(files);
            }}
          />
          {beforeSend}
          <button
            type="button"
            className="mac-button conversation-send"
            data-kind={refused || !canSend ? undefined : "primary"}
            aria-label={sendLabel}
            title={`${sendLabel} (${submitKeys()})`}
            aria-busy={busy || undefined}
            data-busy={busy ? "" : undefined}
            disabled={refused || !canSend}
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
