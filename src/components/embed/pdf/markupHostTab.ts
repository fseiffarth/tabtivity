import { createContext, useContext } from "react";

/**
 * The agent tab a viewer is embedded in — the Reader's Data view — as its pty
 * id (`<scope>:<tab key>`). Markup started there sends to that tab unless the
 * reader picks another (`defaultTarget`); in a viewer tab there is none and
 * the tab last opened is the default.
 */
export const MarkupHostTabContext = createContext<string | null>(null);

/** The hosting agent tab's pty id, or null outside one. */
export function useMarkupHostTab(): string | null {
  return useContext(MarkupHostTabContext);
}
