/** A number typed by a person: "2,5" and "2.5" are both 2.5. Empty or not a number: NaN. */
export const parseDecimal = (s: string): number => { const t = s.trim().replace(',', '.'); return t ? Number(t) : NaN; };

/** After a refused save: brings the first field in error into view and focuses it (or the field just before the message, when only the message is marked). */
export function focusFirstError(root: ParentNode): void {
  const first = root.querySelector<HTMLElement>('[aria-invalid="true"], [role="alert"]');
  if (!first) return;
  const field = first.matches('[role="alert"]')
    ? [...root.querySelectorAll<HTMLElement>('input, select, textarea')].filter((f) => f.compareDocumentPosition(first) & Node.DOCUMENT_POSITION_FOLLOWING).at(-1)
    : first;
  (field ?? first).scrollIntoView?.({ block: 'center' });
  field?.focus({ preventScroll: true });
}
