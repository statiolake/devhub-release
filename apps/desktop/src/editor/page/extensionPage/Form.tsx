/**
 * A page's `form`: labelled fields in the UI font, one per row, the
 * focused one with the accent (as a list's row) while the page has the keys.
 * A text or number field being typed in is a real input that takes the
 * keys (`PAGE_INPUT`); `<Esc>` leaves it, and so does `<CR>` in a one-line
 * field. The rules are `formModel.ts`'s.
 */

import { FieldError } from "../../../shell/components/FieldError";
import { entersBy } from "../../../shell/components/shell/entersBy";
import { leavesBy } from "../../../shell/components/shell/leavesBy";
import { useEffect, useRef, type FocusEvent } from "react";
import type {
  FormField,
  FormNode,
} from "../../../../../../packages/extension-api/devhub";
import { PageButton, KEEPS_KEYS } from "./PageButton";
import { chosenLabel, fieldValue, typedIn, type FormState } from "./formModel";
import { PAGE_INPUT } from "./List";
import { mayTakeFocus } from "../../../shell/window/keyboard";
import { windowBlurred } from "./windowBlurred";
import type { ExtensionPage, NodeViewProps } from "./surface";

export function FormView({
  page,
  region,
  node,
  form,
  focused,
}: NodeViewProps<FormNode> & {
  readonly form: FormState;
}) {
  return (
    <div className="devhub-extension-page-form" role="form">
      {node.fields.map((field, index) => (
        <FieldRow
          key={
            field.kind === "button"
              ? `${field.action}-${String(index)}`
              : field.id
          }
          page={page}
          region={region}
          field={field}
          index={index}
          form={form}
          current={focused && form.focus === index}
        />
      ))}
    </div>
  );
}

function FieldRow({
  page,
  region,
  field,
  index,
  form,
  current,
}: {
  readonly page: ExtensionPage;
  readonly region: string;
  readonly field: FormField;
  readonly index: number;
  readonly form: FormState;
  readonly current: boolean;
}) {
  const draft = form.focus === index ? form.draft : undefined;
  const editing = draft !== undefined;
  const press = () => {
    page.pressField(region, index);
  };
  const blurred = (event: FocusEvent<Element>) => {
    page.fieldBlurred(windowBlurred(event.currentTarget));
  };
  const value = fieldValue(form, field);
  const error = "error" in field ? field.error : undefined;
  const errorId = `devhub-page-${page.id}-${region}-${String(index)}-error`;
  const inputRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const lines = field.kind === "text" && field.multiline === true;
  useEffect(() => {
    const input = inputRef.current;
    // Drawn again with what was being typed (a UI host started again), it
    // takes the keys from nowhere else.
    if (editing && input !== null && mayTakeFocus(input)) input.focus();
  }, [editing]);
  return (
    <div
      className="devhub-extension-page-field"
      data-focused={current ? "" : undefined}
      data-kind={field.kind}
    >
      {field.kind === "button" ? (
        <PageButton action={field} tabIndex={-1} onClick={press}>
          <span>{field.label}</span>
        </PageButton>
      ) : (
        <>
          <span className="devhub-extension-page-field-label">
            {field.label}
          </span>
          <div className="devhub-extension-page-field-control">
            {draft !== undefined && typedIn(field) !== undefined ? (
              lines ? (
                <textarea
                  ref={(element) => {
                    inputRef.current = element;
                  }}
                  className={`mac-field ${PAGE_INPUT}`}
                  data-size="panel"
                  aria-label={field.label}
                  aria-invalid={error === undefined ? undefined : true}
                  aria-describedby={error === undefined ? undefined : errorId}
                  value={draft.text}
                  rows={4}
                  spellCheck={false}
                  onChange={(event) => {
                    page.typeField(event.target.value);
                  }}
                  onBlur={blurred}
                  onKeyDown={(event) => {
                    if (leavesBy(event)) page.leaveField();
                  }}
                />
              ) : (
                <input
                  ref={(element) => {
                    inputRef.current = element;
                  }}
                  className={`mac-field ${PAGE_INPUT}`}
                  aria-label={field.label}
                  aria-invalid={error === undefined ? undefined : true}
                  aria-describedby={error === undefined ? undefined : errorId}
                  inputMode={field.kind === "number" ? "decimal" : undefined}
                  value={draft.text}
                  spellCheck={false}
                  onChange={(event) => {
                    page.typeField(event.target.value);
                  }}
                  onBlur={blurred}
                  onKeyDown={(event) => {
                    if (entersBy(event) || leavesBy(event)) page.leaveField();
                  }}
                />
              )
            ) : field.kind === "checkbox" ? (
              <input
                type="checkbox"
                className="mac-checkbox"
                tabIndex={-1}
                checked={value === true}
                aria-label={field.label}
                {...KEEPS_KEYS}
                onChange={press}
              />
            ) : (
              <div
                className={`${field.kind === "select" ? "mac-popup" : "mac-field"} devhub-extension-page-box`}
                role={field.kind === "select" ? "combobox" : "textbox"}
                aria-label={field.label}
                aria-readonly="true"
                aria-expanded={field.kind === "select" ? false : undefined}
                aria-invalid={error === undefined ? undefined : true}
                aria-describedby={error === undefined ? undefined : errorId}
                data-size={lines ? "panel" : undefined}
                onClick={press}
              >
                {field.kind === "select" ? (
                  <span>{chosenLabel(field.options, value)}</span>
                ) : String(value) === "" ? (
                  <span className="devhub-extension-page-dim">
                    {field.kind === "text" ? (field.placeholder ?? "") : ""}
                  </span>
                ) : (
                  <span>{String(value)}</span>
                )}
              </div>
            )}
            {error === undefined ? null : (
              <FieldError id={errorId}>{error}</FieldError>
            )}
          </div>
        </>
      )}
    </div>
  );
}
