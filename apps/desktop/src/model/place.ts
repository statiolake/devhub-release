/**
 * Where in a value that came from outside something is (a CLI's line, an
 * extension's manifest, a command's argument): the steps to it. Its text,
 * `message.content[2].id`, is made only where it is said.
 */
export class Place {
  private constructor(
    private readonly above: Place | undefined,
    private readonly step: string | number,
  ) {}

  /** The value itself, called `name` where it is said; `""` for one with no name. */
  static of(name: string): Place {
    return new Place(undefined, name);
  }

  /** What is under `key` here. */
  at(key: string): Place {
    return new Place(this, key);
  }

  /** The item at `index` here. */
  item(index: number): Place {
    return new Place(this, index);
  }

  /** Whether this is `other`, or a place in it. */
  isIn(other: Place): boolean {
    const mine = this.steps();
    return other.steps().every((step, index) => step === mine[index]);
  }

  /** The place, whichever of a list's items it is in: what is said once is said once for all of them. */
  kind(): string {
    return this.said(() => "[]");
  }

  toString(): string {
    return this.said((index) => `[${String(index)}]`);
  }

  private steps(): readonly (string | number)[] {
    if (this.above !== undefined) return [...this.above.steps(), this.step];
    return this.step === "" ? [] : [this.step];
  }

  private said(item: (index: number) => string): string {
    return this.steps().reduce<string>(
      (text, step) =>
        typeof step === "number"
          ? `${text}${item(step)}`
          : text === ""
            ? step
            : `${text}.${step}`,
      "",
    );
  }
}
