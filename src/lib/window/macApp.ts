import { IS_MAC } from "../platform";
import { isServerClient } from "../transport/linkState";

/** The app's own window on macOS. A browser on a Mac is not one: it has its own
 *  print and coordinates, and the backend it talks to is another machine. */
export const isMacApp = (): boolean => IS_MAC && !isServerClient();
