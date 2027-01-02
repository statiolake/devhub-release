import { createContext, useContext } from "react";

/** Puts words in the composer's field, unsent. */
export function QuoteButton({ onPress }: { readonly onPress: () => void }) {
  return (
    <button
      type="button"
      className="mac-button"
      data-size="small"
      data-kind="quiet"
      title="送らずに、メインの会話の入力欄へ引用"
      onClick={onPress}
    >
      メインに引用
    </button>
  );
}

/**
 * Around what is drawn in the side conversation's pane: quotes into the
 * conversation it is beside.
 */
const QuoteToMainContext = createContext<((words: string) => void) | undefined>(
  undefined,
);

export const QuoteToMain = QuoteToMainContext.Provider;

export function useQuoteToMain(): ((words: string) => void) | undefined {
  return useContext(QuoteToMainContext);
}
