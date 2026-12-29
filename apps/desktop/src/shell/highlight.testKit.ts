/** Gives jsdom the CSS Custom Highlight API it has not: what is highlighted is kept in `highlights`. */
export function highlightsInJsdom(
  highlights: Map<string, Set<Range>> = new Map(),
): void {
  globalThis.Highlight = class extends Set<AbstractRange> {
    priority = 0;
    type = "highlight" as const;
    constructor(...ranges: AbstractRange[]) {
      super(ranges);
    }
    override forEach(
      each: (value: AbstractRange, key: AbstractRange, all: Highlight) => void,
    ) {
      super.forEach((value, key) => {
        each(value, key, this);
      });
    }
  };
  Object.defineProperty(CSS, "highlights", {
    value: highlights,
    configurable: true,
  });
}
