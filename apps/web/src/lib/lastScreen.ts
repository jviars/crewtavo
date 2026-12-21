/**
 * The last screen opened outside Settings, for Settings' "Back to <business>": Settings is a screen
 * of its own (no sidebar), so the way back goes where you came from, or Home. The app's frame
 * (AppShell) notes each screen as it opens.
 */
let last = "/";

export function rememberScreen(path: string) {
  if (!/^\/settings(\/|\?|#|$)/.test(path)) last = path;
}

export const lastScreen = () => last;
