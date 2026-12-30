/**
 * Recognised skill and command names in the person's words, drawn as pills: in
 * a sent message (`SkillText`) and under the composer's textarea
 * (`SkillBackdrop`).
 *
 * The names are the Agent's own (`SessionFacts.commands`), so a `/foo` it does
 * not know stays plain.
 */

import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
  type RefObject,
} from "react";
import { type SlashCommand, commandWord } from "../../model/conversation";
import { withoutPunctuation } from "../../model/cutText";
import { mayStandAt, nameTokens } from "./commandCompletion";

export interface TextSegment {
  readonly text: string;
  readonly skill: boolean;
}

/** By `trigger + name`. */
export type SkillWords = ReadonlyMap<string, SlashCommand>;

export function skillWords(commands: readonly SlashCommand[]): SkillWords {
  return new Map(commands.map((command) => [commandWord(command), command]));
}

/**
 * `text` cut into plain and recognised runs that together read as `text`
 * exactly (so a mirror of a textarea lines up character for character).
 */
export function tokenizeSkills(
  text: string,
  words: SkillWords,
): readonly TextSegment[] {
  if (words.size === 0 || text === "") return [{ text, skill: false }];
  const segments: TextSegment[] = [];
  let plain = 0;
  const flush = (end: number) => {
    if (end > plain)
      segments.push({ text: text.slice(plain, end), skill: false });
  };
  for (const token of nameTokens(text)) {
    const { start } = token;
    let word = text.slice(start, token.end);
    if (!words.has(word)) {
      word = withoutPunctuation(word);
      if (!words.has(word)) continue;
    }
    if (!mayStandAt(words.get(word)!, token)) continue;
    flush(start);
    segments.push({ text: word, skill: true });
    plain = start + word.length;
  }
  flush(text.length);
  return segments;
}

const SkillWordsContext = createContext<SkillWords>(new Map());

export function SkillWordsProvider({
  commands,
  children,
}: {
  readonly commands: readonly SlashCommand[];
  readonly children: ReactNode;
}) {
  const words = useMemo(() => skillWords(commands), [commands]);
  return (
    <SkillWordsContext.Provider value={words}>
      {children}
    </SkillWordsContext.Provider>
  );
}

export function useSkillWords(): SkillWords {
  return useContext(SkillWordsContext);
}

function useSkillSegments(text: string): ReturnType<typeof tokenizeSkills> {
  const words = useSkillWords();
  return useMemo(() => tokenizeSkills(text, words), [text, words]);
}

const drawn = (
  segments: ReturnType<typeof tokenizeSkills>,
  Name: "span" | "mark",
) =>
  segments.map((segment, index) =>
    segment.skill ? (
      <Name key={index} className="conversation-skill">
        {segment.text}
      </Name>
    ) : (
      segment.text
    ),
  );

export function SkillText({ text }: { readonly text: string }) {
  const segments = useSkillSegments(text);
  return <>{drawn(segments, "span")}</>;
}

/**
 * The composer's mirror: the field's own words in the field's own metrics,
 * behind it, with only the recognised names tinted. It takes no pointer and
 * follows the field's scroll, so the caret, selection, IME composition and
 * autosizing stay the field's.
 */
export function SkillBackdrop({
  text,
  input,
}: {
  readonly text: string;
  readonly input: RefObject<HTMLTextAreaElement | null>;
}) {
  const segments = useSkillSegments(text);
  const backdrop = useRef<HTMLDivElement>(null);
  const shown = segments.some((segment) => segment.skill);
  useLayoutEffect(() => {
    const field = input.current;
    const mirror = backdrop.current;
    if (!field || !mirror) return;
    const follow = () => {
      mirror.scrollTop = field.scrollTop;
    };
    follow();
    field.addEventListener("scroll", follow);
    return () => field.removeEventListener("scroll", follow);
  }, [input, shown, text]);
  if (!shown) return null;
  return (
    <div
      ref={backdrop}
      className="conversation-composer-backdrop"
      aria-hidden="true"
    >
      {drawn(segments, "mark")}
      {"​"}
    </div>
  );
}
