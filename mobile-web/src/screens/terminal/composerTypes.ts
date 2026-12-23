// The shapes the phone composer's hooks hand out, named once for the hooks and
// components that take single members of them.
import { type useComposerSend, type useComposerTools } from "./useComposer";

export type ComposerSend = ReturnType<typeof useComposerSend>;
export type ComposerTools = ReturnType<typeof useComposerTools>;
