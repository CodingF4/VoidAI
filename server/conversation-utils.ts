import { DEFAULT_CONVERSATION_TITLE } from "@shared/schema";

/** Chat title from the first user message: whitespace tidied, cut at ~40 characters. */
export function titleFromMessage(content: string): string {
  const text = content.replace(/\s+/g, " ").trim();
  if (!text) return DEFAULT_CONVERSATION_TITLE;
  if (text.length <= 40) return text;
  const cut = text.slice(0, 40);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 20 ? cut.slice(0, lastSpace) : cut).replace(/[\s.,;:!?-]+$/, "")}…`;
}
