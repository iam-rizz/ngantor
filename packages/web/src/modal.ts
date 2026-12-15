const FOCUSABLE = "input, summary, button:not([disabled])";

export interface ModalOptions {
  // Where focus goes when the element that opened the modal is gone by the time it closes.
  fallbackFocus: string;
  canClose?(): boolean;
}

export interface Modal {
  overlay: HTMLElement;
  // Closes and gives focus back to the opener, unless canClose says no.
  close(): void;
  // Removes the dialog without moving focus, for callers that decide where it goes.
  remove(): void;
}

// Controls inside a closed <details> exist but cannot take focus.
const reachable = (el: HTMLElement): boolean =>
  !el.closest("[hidden]") && (el.tagName === "SUMMARY" || !el.closest("details:not([open])"));

// The shared dialog behaviour: backdrop, Escape, focus kept inside and returned on close.
export function mountModal(doc: Document, dialog: HTMLElement, opts: ModalOptions): Modal {
  const active = doc.activeElement;
  const opener = active instanceof HTMLElement && active !== doc.body ? active : null;
  const overlay = doc.createElement("div");
  overlay.className = "overlay";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  // Clicking plain text focuses the dialog instead of the page, so Escape keeps working.
  dialog.tabIndex = -1;
  overlay.append(dialog);
  doc.body.append(overlay);

  const remove = () => {
    doc.removeEventListener("keydown", onKey);
    overlay.remove();
  };
  const close = () => {
    if (opts.canClose && !opts.canClose()) return;
    remove();
    // Store events re-render the panel, so the original opener may be detached by now.
    const target = opener?.isConnected
      ? opener
      : doc.querySelector<HTMLElement>(opts.fallbackFocus);
    target?.focus();
  };

  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  // On the document, because focus falls back to the page when a focused control is disabled.
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(reachable);
      const first = items[0];
      const last = items[items.length - 1];
      const at = doc.activeElement;
      if (!dialog.contains(at)) {
        e.preventDefault();
        first?.focus();
      } else if (e.shiftKey && (at === first || at === dialog)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  };
  doc.addEventListener("keydown", onKey);
  return { overlay, close, remove };
}
