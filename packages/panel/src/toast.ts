/**
 * The short message at the bottom of the window. It carries a Copy button, since a message often
 * names a path, a command or an error the human wants to paste somewhere. It stays while the
 * pointer is on it, and goes at once when closed or swept aside.
 */
export function makeToast(box: HTMLElement, ms = 5000): (text: string, copy?: string) => void {
  let timer: number | undefined;
  let held = false;
  const win = box.ownerDocument.defaultView!;
  const hide = () => {
    timer = undefined;
    if (!held) box.classList.remove("is-shown");
  };
  box.addEventListener("pointerenter", () => {
    held = true;
  });
  box.addEventListener("pointerleave", () => {
    held = false;
    if (timer === undefined) timer = win.setTimeout(hide, 1500);
  });

  const dismiss = () => {
    if (timer !== undefined) win.clearTimeout(timer);
    timer = undefined;
    held = false;
    box.classList.remove("is-shown");
  };
  // whoever is writing an answer keeps the cursor, and a phone its keyboard
  box.addEventListener("mousedown", (e) => e.preventDefault());
  sweepable(box, dismiss, (on) => {
    held = on;
    if (!on && timer === undefined) timer = win.setTimeout(hide, 1500);
  });

  return (text: string, copy?: string) => {
    box.replaceChildren();
    box.style.transform = box.style.opacity = "";
    const doc = box.ownerDocument;
    const line = doc.createElement("span");
    line.className = "pw-toast-text";
    line.textContent = text;
    const button = doc.createElement("button");
    button.className = "pw-toast-copy";
    button.textContent = "Copy";
    button.title = copy && copy !== text ? `Copy ${copy}` : "Copy this message";
    button.onclick = () => {
      void win.navigator.clipboard.writeText(copy ?? text).then(
        () => {
          button.textContent = "Copied";
        },
        () => {
          button.textContent = "Could not copy";
        },
      );
    };
    const close = doc.createElement("button");
    close.className = "pw-toast-close";
    close.title = "Close";
    close.setAttribute("aria-label", "Close");
    close.innerHTML = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M18 6 6 18M6 6l12 12"/></svg>';
    close.onclick = dismiss;
    box.append(line, button, close);
    box.classList.add("is-shown");
    if (timer !== undefined) win.clearTimeout(timer);
    timer = win.setTimeout(hide, ms);
  };
}

/** how far it has to be moved to go, in px; a short quick flick is enough too */
const FAR = 56;
const FLICK = 0.5;

/** Let a box be swept off with a finger or the mouse: to either side, or to the edge of the window it sits at. */
function sweepable(box: HTMLElement, gone: () => void, hold: (on: boolean) => void): void {
  let from: { id: number; x: number; y: number; at: number } | undefined;
  let moved: { axis: "x" | "y"; by: number } | undefined;
  const place = (axis: "x" | "y", by: number) => (axis === "x" ? `translateX(${by}px)` : `translateY(${by}px)`);
  const end = () => {
    from = moved = undefined;
    box.classList.remove("is-swept");
  };
  box.addEventListener("pointerdown", (e) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    from = { id: e.pointerId, x: e.clientX, y: e.clientY, at: e.timeStamp };
    moved = undefined;
    box.setPointerCapture?.(e.pointerId);
    hold(true);
  });
  box.addEventListener("pointermove", (e) => {
    if (e.pointerId !== from?.id) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    if (!moved && Math.hypot(dx, dy) < 6) return;
    const axis = moved?.axis ?? (Math.abs(dx) >= Math.abs(dy) ? "x" : "y");
    let by = axis === "x" ? dx : dy;
    if (axis === "y") {
      // only toward its own edge
      const r = box.getBoundingClientRect();
      const top = r.top + r.height / 2 < box.ownerDocument.defaultView!.innerHeight / 2;
      by = top ? Math.min(0, by) : Math.max(0, by);
    }
    moved = { axis, by };
    box.classList.add("is-swept");
    box.style.transform = place(axis, by);
    box.style.opacity = String(Math.max(0.25, 1 - Math.abs(by) / 240));
  });
  box.addEventListener("pointerup", (e) => {
    if (e.pointerId !== from?.id) return;
    const by = moved?.by ?? 0;
    const speed = Math.abs(by) / Math.max(1, e.timeStamp - from.at);
    const go = moved && (Math.abs(by) >= FAR || (Math.abs(by) >= 16 && speed >= FLICK));
    const axis = moved?.axis ?? "x";
    end();
    box.style.opacity = "";
    // on the way it was going, or back where it was
    box.style.transform = go ? place(axis, by + Math.sign(by) * 120) : "";
    if (go) gone();
    else hold(false);
  });
  box.addEventListener("pointercancel", (e) => {
    if (e.pointerId !== from?.id) return;
    end();
    box.style.transform = box.style.opacity = "";
    hold(false);
  });
}
