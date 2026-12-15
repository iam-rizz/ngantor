const FOCUSABLE = "input, summary, button:not([disabled])";

export interface ModalOptions {
  // Where focus goes when the element that opened the modal is gone by the time it closes.
  fallbackFocus: string;
  canClose?(): boolean;
}

export interface Modal {
  overlay: HTMLElement;
  // Closes and gives focus back to the opener.
  close(): void;
}

// The shared dialog behaviour: backdrop, Escape, focus kept inside and returned on close.
export function mountModal(doc: Document, dialog: HTMLElement, opts: ModalOptions): Modal {
  const opener = doc.activeElement instanceof HTMLElement ? doc.activeElement : null;
  const overlay = doc.createElement("div");
  overlay.className = "overlay";
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  // Clicking plain text focuses the dialog instead of the page, so Escape keeps working.
  dialog.tabIndex = -1;
  overlay.append(dialog);
  doc.body.append(overlay);

  const close = () => {
    if (opts.canClose && !opts.canClose()) return;
    overlay.remove();
    // Store events re-render the panel, so the original opener may be detached by now.
    const target = opener?.isConnected
      ? opener
      : doc.querySelector<HTMLElement>(opts.fallbackFocus);
    target?.focus();
  };

  overlay.addEventListener("mousedown", (e) => {
    if (e.target === overlay) close();
  });
  overlay.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      close();
    } else if (e.key === "Tab") {
      const items = [...dialog.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => !el.closest("[hidden]"),
      );
      const first = items[0];
      const last = items[items.length - 1];
      const at = doc.activeElement;
      if (e.shiftKey && (at === first || at === dialog)) {
        e.preventDefault();
        last?.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first?.focus();
      }
    }
  });
  return { overlay, close };
}
