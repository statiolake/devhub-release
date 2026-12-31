/**
 * The wizard on screen: nothing here but presentation. Which question comes
 * next, what happens to the answer and what a failure means live in the flow's
 * steps (`wizardFlow.ts`), so a flow can be tested without a screen.
 */

import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { Panel } from "./Panel";
import { Picker, type PickerChoice, type PickerItem } from "./Picker";
import { Waiting } from "./SurfaceState";
import {
  runWizard,
  WIZARD_ABANDONED,
  WIZARD_BACK,
  type WizardAsking,
  type WizardPrompt,
  type WizardSheet,
  type WizardSheetControls,
  type WizardStep,
} from "./wizardFlow";
import { useKeysOffPanes } from "../../window/keysOffPanes";

export interface WizardProps {
  readonly start: WizardStep;
  /** Finished, escaped out of, or failed. */
  readonly onFinished: () => void;
}

type Screen =
  | {
      readonly kind: "sheet";
      /** The sheet's identity, so a new one remounts. */
      readonly drawing: number;
      readonly sheet: ReactNode;
    }
  | {
      readonly kind: "working";
      readonly message: string;
      readonly back: () => void;
    };

/**
 * A press outside is not an answer: what is being done goes on, and Escape is
 * how it is left.
 */
function Working({
  screen: { message, back },
}: {
  readonly screen: Extract<Screen, { kind: "working" }>;
}) {
  return (
    <Panel
      name={{ label: message }}
      className="wizard-working"
      pressCloses={false}
      onClose={back}
    >
      <Waiting key={message} line label={message} />
    </Panel>
  );
}

export function Wizard({ start, onFinished }: WizardProps) {
  const [screen, setScreen] = useState<Screen>();
  useKeysOffPanes(Boolean(screen));
  // The flow is started once and outlives every render of it. A second run
  // would ask the same questions into a presenter nobody is reading.
  const started = useRef(false);
  const finish = useRef(onFinished);
  finish.current = onFinished;

  // Not the question's number: going back draws an earlier one again, and the
  // picker is remounted per drawing.
  const drawn = useRef(0);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    const sheet = <T,>(draw: WizardSheet<T>, asking: WizardAsking) =>
      new Promise<T>((resolve, reject) => {
        drawn.current += 1;
        setScreen({
          kind: "sheet",
          drawing: drawn.current,
          sheet: draw({
            step: asking.step,
            failure: asking.failure,
            answer: resolve,
            back: () => {
              reject(WIZARD_BACK);
            },
          }),
        });
      });
    void runWizard(start, {
      prompt: <I extends PickerItem>(
        prompt: WizardPrompt<I>,
        asking: WizardAsking,
      ) =>
        sheet<PickerChoice<I>>(
          (controls) => <PromptSheet prompt={prompt} controls={controls} />,
          asking,
        ),
      sheet,
      // Escape means here what it means everywhere else in the wizard, so a
      // lookup that hangs does not leave the person with a spinner and no way
      // out of it. A task that finishes after the person has left resolves a
      // promise the runner has already stopped reading.
      working: (message, task) =>
        new Promise((resolve, reject) => {
          // One per slow step, so the signal cannot outlive its step or be
          // fired twice by a later one.
          const abandon = new AbortController();
          setScreen({
            kind: "working",
            message,
            back: () => {
              abandon.abort();
              reject(WIZARD_ABANDONED);
            },
          });
          task(abandon.signal).then(resolve, reject);
        }),
      // A failure with no words of its own is rethrown by the runner, and
      // reaches the root handler as an unhandled rejection: caught here, it
      // could only be hidden.
    }).finally(() => {
      finish.current();
    });
  }, [start]);

  if (!screen) return null;
  if (screen.kind === "working") return <Working screen={screen} />;

  // The remount clears what was typed into the last question, and puts the
  // caret after a starting value the new one supplied.
  return <Fragment key={screen.drawing}>{screen.sheet}</Fragment>;
}

function PromptSheet<I extends PickerItem>({
  prompt,
  controls,
}: {
  readonly prompt: WizardPrompt<I>;
  readonly controls: WizardSheetControls<PickerChoice<I>>;
}) {
  return (
    <Picker
      preview={{ kind: "none" }}
      title={prompt.title}
      question={prompt.question}
      step={controls.step}
      placeholder={prompt.placeholder}
      initialQuery={prompt.initialQuery}
      items={prompt.items}
      pinned={prompt.pinned}
      emptyNoMatch={prompt.emptyNoMatch}
      emptyNoItems={prompt.emptyNoItems}
      note={prompt.note}
      problem={controls.failure ?? prompt.problem}
      onChoose={controls.answer}
      onCancel={controls.back}
    />
  );
}
