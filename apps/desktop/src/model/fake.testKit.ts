/**
 * A fake of a port: what a test hands the class it tests in a part's place.
 *
 * It answers what the test names and refuses the rest, saying what was asked
 * of which port by which test. A cast (`{ … } as unknown as SomePort`) says
 * nothing when the port gains a method, and the test then fails far from
 * here with "x is not a function".
 */

import { expect } from "vitest";

/**
 * What a test answers of a port, by the port's own names: a method by a
 * function, and each as much of what the port has as the test uses.
 */
export type Answers<Port> = {
  readonly [Name in keyof Port]?: NonNullable<Port[Name]> extends (
    ...given: never[]
  ) => unknown
    ? ((...given: never[]) => unknown) | undefined
    : unknown;
};

/** What the language and the test runner ask of any object, to know what it is. */
function askedOfAnything(name: string | symbol): boolean {
  return (
    typeof name === "symbol" ||
    /^(?:\$\$typeof|asymmetricMatch|nodeType|tagName|then|toJSON|@@.*)$/u.test(
      name,
    )
  );
}

function refuse(asked: string): never {
  const { currentTestName, testPath } = expect.getState();
  throw new Error(
    `This test does not answer \`${asked}\` (in ${currentTestName ?? testPath ?? "no test"}). Name it where the fake is made.`,
  );
}

/**
 * `port` (its type's name, for the refusal) as a test fakes it: `answers`,
 * and `unasked` for any other member. Reading one is no use of it (a part
 * takes its ports' methods before it needs them); calling it or asking
 * anything of it is. An optional member the port is to be without is named
 * too, as `undefined`.
 */
export function fakeOf<Port extends object>(
  port: string,
  answers: Answers<NoInfer<Port>>,
): Port {
  /** One for each name, so a member read twice is the same member. */
  const rest = new Map<string | symbol, unknown>();
  return new Proxy(answers as unknown as Port, {
    get(target, name, asked) {
      if (name in target || askedOfAnything(name))
        return Reflect.get(target, name, asked) as unknown;
      if (!rest.has(name)) rest.set(name, unasked(`${port}.${String(name)}`));
      return rest.get(name);
    },
  });
}

/** What no test here answers: calling it, or asking anything of it, is refused. */
export function unasked<Part>(part: string): Part {
  return new Proxy(() => undefined, {
    get: (target, name) =>
      askedOfAnything(name)
        ? (Reflect.get(target, name) as unknown)
        : refuse(`${part}.${String(name)}`),
    apply: () => refuse(`${part}()`),
  }) as Part;
}
