import { createContext, useContext } from 'react';

/**
 * Provides the backing native Gemini chat ID (`/app/<id>`) for the current message
 * so embedded media (`GeminiMediaImage`) and Canvas apps (`InteractiveAppCard`)
 * can re-hydrate dead `blob:` images or open historical Canvas panels on the exact chat.
 */
export const GeminiChatIdContext = createContext<string | null>(null);

export function useMessageGeminiChatId(): string | null {
  return useContext(GeminiChatIdContext);
}
