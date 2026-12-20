// Focus moves of the create actions of empty states (T-043).

/** The action of the empty Inbox and Tasks screens: focus the capture line of the top bar. */
export function focusCaptureLine(): void {
  document.querySelector<HTMLInputElement>('[data-testid="capture-input"]')?.focus();
}
