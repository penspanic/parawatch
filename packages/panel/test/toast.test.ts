// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { makeToast } from "../src/toast";

describe("toast", () => {
  afterEach(() => vi.useRealTimers());

  it("shows the message with a Copy button that copies what it names", async () => {
    document.body.innerHTML = '<div id="toast"></div>';
    const box = document.getElementById("toast")!;
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText } });
    const toast = makeToast(box);
    toast("X is not on this machine yet.", "E:\\dev\\x");
    expect(box.classList.contains("is-shown")).toBe(true);
    expect(box.querySelector(".pw-toast-text")?.textContent).toBe("X is not on this machine yet.");
    const copy = box.querySelector<HTMLButtonElement>(".pw-toast-copy")!;
    copy.click();
    await Promise.resolve();
    await Promise.resolve();
    expect(writeText).toHaveBeenCalledWith("E:\\dev\\x");
    expect(copy.textContent).toBe("Copied");
  });

  it("copies the message itself when nothing else is named, and hides after a while unless held", () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="toast"></div>';
    const box = document.getElementById("toast")!;
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, "clipboard", { configurable: true, value: { writeText } });
    const toast = makeToast(box, 1000);
    toast("Could not open it");
    box.querySelector<HTMLButtonElement>(".pw-toast-copy")!.click();
    expect(writeText).toHaveBeenCalledWith("Could not open it");
    box.dispatchEvent(new Event("pointerenter"));
    vi.advanceTimersByTime(1500);
    expect(box.classList.contains("is-shown")).toBe(true);
    box.dispatchEvent(new Event("pointerleave"));
    vi.advanceTimersByTime(1600);
    expect(box.classList.contains("is-shown")).toBe(false);
  });

  const shown = () => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div id="toast"></div>';
    const box = document.getElementById("toast")!;
    const toast = makeToast(box, 1000);
    toast("Sent to app");
    const point = (type: string, x: number, y = 0) => {
      const e = new Event(type, { bubbles: true });
      Object.assign(e, { pointerId: 1, button: 0, clientX: x, clientY: y });
      Object.defineProperty(e, "timeStamp", { value: Date.now() });
      box.dispatchEvent(e);
    };
    const drag = (x: number, y = 0) => {
      point("pointerdown", 0);
      vi.advanceTimersByTime(400);
      point("pointermove", x, y);
      point("pointerup", x, y);
    };
    return { box, toast, drag, on: () => box.classList.contains("is-shown") };
  };

  it("goes at once when closed, and the next one shows as usual", () => {
    const { box, toast, on } = shown();
    box.querySelector<HTMLButtonElement>(".pw-toast-close")!.click();
    expect(on()).toBe(false);
    toast("Again");
    expect(on()).toBe(true);
    vi.advanceTimersByTime(1100);
    expect(on()).toBe(false);
  });

  it("is swept off to a side or to its own edge, and comes back from a short or a wrong move", () => {
    // happy-dom lays nothing out, so the box is at the top of the window, as on a phone
    for (const [x, y, gone] of [[80, 0, true], [-80, 0, true], [0, -80, true], [0, 80, false], [20, 0, false]] as const) {
      const { box, toast, drag, on } = shown();
      drag(x, y);
      expect([x, y, on()]).toEqual([x, y, !gone]);
      if (!gone) expect(box.style.transform).toBe("");
      toast("Next");
      expect([on(), box.style.transform]).toEqual([true, ""]);
      vi.advanceTimersByTime(3000);
      expect(on()).toBe(false);
    }
  });
});
