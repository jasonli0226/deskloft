/** Takes the focus out of a terminal, if one has it. */
export function leaveTerminal(): void {
  const focused = document.activeElement as HTMLElement | null;
  if (focused?.closest(".terminal-frame")) focused.blur();
}
