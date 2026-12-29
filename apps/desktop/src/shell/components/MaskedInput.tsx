/**
 * What the person types masked beside a question's answers, a password
 * (`MaskedField`): the field under its name, and the checkbox that keeps
 * what is typed. The one drawing of it, in a notice (`toasts/NoticeParts.tsx`)
 * and in a conversation's card (`conversation/CredentialQuestionCard.tsx`).
 *
 * What is typed stays here until an answer takes it (`useMasked`); the
 * answer it is for waits for it (`empty`). Which key answers is where it is
 * drawn: a card has the keys of a card, a notice of a notice.
 */

import { useId, useState, type KeyboardEvent } from "react";
import type { MaskedField } from "../../model/notice";
import type { NoticeTypedWire } from "../../ipc/notices";

export interface Masked {
  readonly typed: NoticeTypedWire;
  /** Nothing is typed: the answer it is for has nothing to take. */
  readonly empty: boolean;
  readonly type: (more: Partial<NoticeTypedWire>) => void;
}

export function useMasked(): Masked {
  const [typed, setTyped] = useState<NoticeTypedWire>({
    text: "",
    remember: false,
  });
  return {
    typed,
    empty: typed.text === "",
    type: (more) => {
      setTyped((was) => ({ ...was, ...more }));
    },
  };
}

export function MaskedInput({
  field,
  masked: { typed, type },
  disabled = false,
  home = false,
  onKeyDown,
}: {
  readonly field: MaskedField;
  readonly masked: Masked;
  readonly disabled?: boolean;
  /** Where in its card the keyboard goes (`requestKeys.ts`). */
  readonly home?: boolean;
  readonly onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}) {
  const id = useId();
  return (
    <div className="masked-input">
      <label htmlFor={id}>{field.label}</label>
      <input
        id={id}
        className="mac-field"
        type="password"
        data-card-home={home ? "" : undefined}
        autoComplete="off"
        spellCheck={false}
        value={typed.text}
        disabled={disabled}
        onChange={(event) => type({ text: event.target.value })}
        onKeyDown={onKeyDown}
      />
      {field.remember === undefined ? null : (
        <label className="masked-input-remember">
          <input
            type="checkbox"
            className="mac-checkbox"
            checked={typed.remember}
            disabled={disabled}
            onChange={(event) => type({ remember: event.target.checked })}
          />
          {field.remember}
        </label>
      )}
    </div>
  );
}
