/**
 * On Pantheon Wayland both gala and gsd-media-keys can run the same desktop
 * custom shortcut command for one key press. The second app copy then sends a
 * second toggle through the single-instance channel within milliseconds.
 * This gate drops toggles that arrive right after an accepted one.
 */
export const DUPLICATE_TOGGLE_WINDOW_MS = 500

export class ToggleDedupe {
  private lastAcceptedAt = Number.NEGATIVE_INFINITY
  private readonly windowMs: number

  constructor(windowMs: number = DUPLICATE_TOGGLE_WINDOW_MS) {
    this.windowMs = windowMs
  }

  /** Returns true for the first toggle and false for a duplicate inside the window. */
  accept(now: number): boolean {
    if (now - this.lastAcceptedAt < this.windowMs) {
      return false
    }
    this.lastAcceptedAt = now
    return true
  }
}
