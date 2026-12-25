import { createContext } from "react";

/** The tab whose chat stands beside the list (two panes, `App.tsx`): the
 * Inbox marks its row. Undefined while no chat is beside it. */
export const SelectedTab = createContext<string | undefined>(undefined);
