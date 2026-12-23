/**
 * An LSP glob (`**`, `*`, `?`, `{a,b}`, `[…]`), matched against a path in one
 * pass over it, whatever the glob. A server chooses its globs, and as a
 * regular expression one of many `*` tries every way to share a path out
 * between them, with the host standing still.
 *
 * The glob is a graph of states, and a path is read a character at a time with
 * every state it could be in held at once (a `Step`). A step once worked out is
 * kept with where each character leads from it, so the paths after the first
 * cost a lookup a character.
 */

type Accepts = (character: string) => boolean;

interface State {
  /** What takes the next character, and the state after it. */
  readonly takes: { readonly accepts: Accepts; readonly to: number }[];
  /** States that are as good as this one, with no character read. */
  readonly also: number[];
}

/** The states a path may be in after some characters of it. */
interface Step {
  readonly held: readonly number[];
  /** The glob may end here. */
  readonly ends: boolean;
  readonly after: Map<string, Step>;
}

/** The most steps one glob keeps between paths. */
const STEPS_KEPT = 1_000;

export interface Glob {
  /** Whether the whole of `path` is one the glob names. */
  test(path: string): boolean;
}

const ANY: Accepts = () => true;
const IN_NAME: Accepts = (character) => character !== "/";

/** What `[…]` with `inside` accepts; `undefined`: it is no class. */
function classOf(inside: string): Accepts | undefined {
  try {
    const one = new RegExp(`^[${inside.replace(/^!/u, "^")}]$`, "su");
    return (character) => one.test(character);
  } catch {
    return undefined;
  }
}

/** Where the `]` of the `[` at `from` is; -1: it has none, and is itself. */
const classEnd = (glob: readonly string[], from: number): number =>
  glob.indexOf("]", from);

/** The `{` that have their `}`, and those: any other is itself. */
function bracesOf(glob: readonly string[]): ReadonlySet<number> {
  const paired = new Set<number>();
  const open: number[] = [];
  for (let i = 0; i < glob.length; i++) {
    if (glob[i] === "[") i = Math.max(i, classEnd(glob, i));
    else if (glob[i] === "{") open.push(i);
    else if (glob[i] === "}") {
      const start = open.pop();
      if (start !== undefined) paired.add(start).add(i);
    }
  }
  return paired;
}

export function globOf(text: string): Glob {
  const glob = [...text];
  const states: State[] = [];
  const state = (): number => states.push({ takes: [], also: [] }) - 1;
  const start = state();
  let at = start;
  /** One character `accepts` takes, then on. */
  const take = (accepts: Accepts): void => {
    const next = state();
    states[at]!.takes.push({ accepts, to: next });
    at = next;
  };
  /** Any number of characters `accepts` takes. */
  const many = (accepts: Accepts): void => {
    const loop = state();
    states[at]!.also.push(loop);
    states[loop]!.takes.push({ accepts, to: loop });
    at = loop;
  };
  const braces = bracesOf(glob);
  /** The open `{`: where its choices begin, and where each so far ended. */
  const choices: { readonly from: number; readonly ends: number[] }[] = [];
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    const choice = choices.at(-1);
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        const before = at;
        many(ANY);
        take((character) => character === "/");
        states[before]!.also.push(at);
      } else many(ANY);
    } else if (c === "*") many(IN_NAME);
    else if (c === "?") take(IN_NAME);
    else if (c === "{" && braces.has(i)) choices.push({ from: at, ends: [] });
    else if (c === "," && choice !== undefined) {
      choice.ends.push(at);
      at = choice.from;
    } else if (c === "}" && braces.has(i) && choice !== undefined) {
      const end = state();
      for (const one of [...choice.ends, at]) states[one]!.also.push(end);
      choices.pop();
      at = end;
    } else {
      const end = c === "[" ? classEnd(glob, i) : -1;
      const inside =
        end < 0 ? undefined : classOf(glob.slice(i + 1, end).join(""));
      if (inside === undefined) take((character) => character === c);
      else {
        take(inside);
        i = end;
      }
    }
  }
  const last = at;

  /** All of `from` and what is as good as them, as one step of a path. */
  const stepOf = (from: readonly number[]): Step => {
    const held = new Set(from);
    for (const one of held)
      for (const also of states[one]!.also) held.add(also);
    return { held: [...held], ends: held.has(last), after: new Map() };
  };
  let steps = new Map<string, Step>();
  let first = stepOf([start]);
  const next = (step: Step, character: string): Step => {
    const to = new Set<number>();
    for (const one of step.held)
      for (const take of states[one]!.takes)
        if (take.accepts(character)) to.add(take.to);
    const key = [...to].sort((a, b) => a - b).join(" ");
    let found = steps.get(key);
    if (found === undefined) {
      found = stepOf([...to]);
      steps.set(key, found);
    }
    return found;
  };
  return {
    test(path) {
      if (steps.size > STEPS_KEPT) {
        steps = new Map();
        first = stepOf([start]);
      }
      let step = first;
      for (const character of path) {
        let to = step.after.get(character);
        if (to === undefined) {
          to = next(step, character);
          step.after.set(character, to);
        }
        if (to.held.length === 0) return false;
        step = to;
      }
      return step.ends;
    },
  };
}
