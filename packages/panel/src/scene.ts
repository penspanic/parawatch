/**
 * The lanes: every running session as a line, now at its right end, all of them joining one trunk
 * the way branches join main. The thick stretches are the minutes it worked in the last hour, light
 * runs along the lanes that work right now, a lane that waits on the human is held at an amber
 * signal, a stopped one ends in red. The trunk is the day: a dot for each pull request that landed,
 * placed by when. Nothing in it is made up; a lane that does nothing stays still.
 */
import { MOVES, resting, still } from "./motion";

export interface Lane {
  key: string;
  /** spans of minutes ago, `[oldest, newest]` */
  busy: [number, number][];
  tone: "you" | "go" | "bad" | "rest";
  /** how much of the last quarter hour it worked, 0 to 1 */
  pace: number;
}

export interface SceneData {
  lanes: Lane[];
  /** hours ago of each landing in the last day */
  landed: number[];
}

/** Where things sit, shared with the labels laid over the canvas. */
export interface Frame {
  left: number;
  top: number;
  row: number;
  /** from the last lane down to the trunk */
  drop: number;
}

const FPS = 30;
const SPAN = 60;
const REACH = 24;

const seed = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return ((h >>> 0) % 1000) / 1000;
};

export class Scene {
  private data: SceneData = { lanes: [], landed: [] };
  private frame: Frame = { left: 0, top: 0, row: 30, drop: 38 };
  private g: CanvasRenderingContext2D | null;
  private raf = 0;
  private last = 0;
  private w = 0;
  private h = 0;
  private ink: Record<string, string> = {};
  private inkAt = 0;
  /** landings to celebrate: when each began */
  private bursts: { lane: number; at: number }[] = [];
  private known?: number;
  private sizer: ResizeObserver;
  /** the lane under the pointer */
  hot?: string;

  constructor(private canvas: HTMLCanvasElement) {
    this.g = canvas.getContext?.("2d") ?? null;
    this.sizer = new ResizeObserver(() => this.resize());
    this.sizer.observe(canvas);
    document.addEventListener("visibilitychange", this.wake);
    document.addEventListener(MOVES, this.wake);
    this.resize();
  }

  set(data: SceneData, frame: Frame): void {
    if (this.known !== undefined && data.landed.length > this.known) this.bursts.push({ lane: Math.floor(Math.random() * Math.max(1, data.lanes.length)), at: performance.now() });
    this.known = data.landed.length;
    this.data = data;
    this.frame = frame;
    this.wake();
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.sizer.disconnect();
    document.removeEventListener("visibilitychange", this.wake);
    document.removeEventListener(MOVES, this.wake);
  }

  private wake = (): void => {
    if (!this.g || this.raf) return;
    if (still()) return this.draw(0);
    this.raf = requestAnimationFrame(this.tick);
  };

  private tick = (t: number): void => {
    this.raf = 0;
    if (!this.canvas.isConnected || document.hidden || resting()) return;
    if (t - this.last >= 1000 / FPS - 2) {
      this.last = t;
      this.draw(t);
    }
    this.raf = requestAnimationFrame(this.tick);
  };

  private resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    if (!w || !h) return;
    const d = Math.min(2, window.devicePixelRatio || 1);
    this.w = w;
    this.h = h;
    this.canvas.width = Math.round(w * d);
    this.canvas.height = Math.round(h * d);
    this.g?.setTransform(d, 0, 0, d, 0, 0);
    this.draw(performance.now());
  }

  private colors(t: number): void {
    if (this.ink.go && t - this.inkAt < 1500) return;
    this.inkAt = t;
    const s = getComputedStyle(this.canvas);
    for (const k of ["track", "lane", "go", "you", "bad", "ink", "face"]) this.ink[k] = s.getPropertyValue(`--${k}`).trim() || "#888";
  }

  private draw(t: number): void {
    const g = this.g;
    if (!g || !this.w) return;
    this.colors(t);
    const { w, h } = this;
    const { left, top, row, drop } = this.frame;
    // thin rows take thin lines
    const fit = Math.min(1, row / 15);
    const lanes = this.data.lanes;
    const n = lanes.length;
    g.clearRect(0, 0, w, h);
    g.lineCap = "round";
    const trunk = Math.min(h - 10, top + n * row + drop);
    // lanes bend down to the trunk one inside the other, so none crosses another
    const gap = Math.min(9, 90 / Math.max(1, n));
    const bend = (i: number) => w - 34 - (i + 1) * gap;
    const start = left;

    lanes.forEach((l, i) => {
      const y = top + i * row + row / 2;
      const x1 = bend(i);
      const r = Math.min(16, row * 0.5);
      const hot = this.hot === l.key;
      const path = () => {
        g.beginPath();
        g.moveTo(start, y);
        g.lineTo(x1 - r, y);
        g.quadraticCurveTo(x1, y, x1, y + r);
        g.lineTo(x1, trunk - 10);
        g.quadraticCurveTo(x1, trunk, x1 + 10, trunk);
      };
      path();
      g.strokeStyle = this.ink.track!;
      g.lineWidth = hot ? 3 : fit < 1 ? 1.5 : 2;
      g.stroke();
      const end = x1 - r;
      const at = (minutes: number) => end - (minutes / SPAN) * (end - start);
      g.lineWidth = (hot ? 8 : 6) * fit;
      for (const [oldest, newest] of l.busy) {
        const a = Math.max(start + 3, at(oldest + 1));
        const b = Math.max(a + 0.5, at(newest));
        const live = newest <= 1 && l.tone === "go";
        g.strokeStyle = live ? this.ink.go! : this.ink.lane!;
        g.globalAlpha = live ? 0.9 : 0.75;
        g.beginPath();
        g.moveTo(a, y);
        g.lineTo(b - 2 > a ? b - 2 : a, y);
        g.stroke();
      }
      g.globalAlpha = 1;

      if (l.tone === "go" && t) {
        // light on its way: how often and how fast follows how much it worked lately
        const count = 1 + Math.round(l.pace * 2);
        const length = end - start + r + (trunk - y);
        for (let k = 0; k < count; k++) {
          const p = (t / (5200 - l.pace * 2600) + seed(l.key) + k / count) % 1;
          this.light(g, start, y, x1, r, trunk, p * length, length, this.ink.face!, this.ink.go!, fit);
        }
      }
      if (l.tone === "you" || l.tone === "bad") {
        const c = l.tone === "you" ? this.ink.you! : this.ink.bad!;
        const x = end;
        if (l.tone === "you" && t) {
          const p = (t / 1800 + seed(l.key)) % 1;
          g.strokeStyle = c;
          g.globalAlpha = (1 - p) * 0.7;
          g.lineWidth = 2;
          g.beginPath();
          g.arc(x, y, (6 + p * 12) * fit, 0, 7);
          g.stroke();
          g.globalAlpha = 1;
        }
        g.fillStyle = this.ink.face!;
        g.beginPath();
        g.arc(x, y, 9 * fit, 0, 7);
        g.fill();
        g.fillStyle = c;
        g.beginPath();
        g.arc(x, y, 6 * fit, 0, 7);
        g.fill();
      }
    });

    // the day so far
    g.strokeStyle = this.ink.lane!;
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(16, trunk);
    g.lineTo(w - 12, trunk);
    g.stroke();
    const nowX = w - 34;
    // every gap first, then every dot, so dots close together do not bite into each other
    for (const [color, size] of [[this.ink.face!, 5.5], [this.ink.go!, 3.6]] as const) {
      g.fillStyle = color;
      for (const ago of this.data.landed) {
        g.beginPath();
        g.arc(nowX - (ago / REACH) * (nowX - 24), trunk, size, 0, 7);
        g.fill();
      }
    }

    // now, where the trunk grows
    g.fillStyle = this.ink.ink!;
    g.beginPath();
    g.arc(w - 12, trunk, 4.5, 0, 7);
    g.fill();

    this.bursts = this.bursts.filter((b) => t - b.at < 2400);
    for (const b of this.bursts) {
      const p = (t - b.at) / 2400;
      const x = nowX;
      g.strokeStyle = this.ink.go!;
      for (const k of [0, 0.18, 0.36]) {
        const q = p * 1.4 - k;
        if (q <= 0 || q >= 1) continue;
        g.globalAlpha = (1 - q) * 0.8;
        g.lineWidth = 3 * (1 - q) + 0.5;
        g.beginPath();
        g.arc(x, trunk, 6 + q * 46, 0, 7);
        g.stroke();
      }
      g.globalAlpha = 1;
    }
  }

  /** One light at distance `d` along a lane, with a tail that fades behind it. */
  private light(g: CanvasRenderingContext2D, x0: number, y: number, x1: number, r: number, trunk: number, d: number, length: number, core: string, tail: string, fit: number): void {
    const flat = x1 - r - x0;
    const where = (q: number): [number, number] => {
      if (q <= flat) return [x0 + Math.max(0, q), y];
      const u = q - flat;
      if (u < r) {
        const k = u / r;
        return [x1 - r + r * (2 * k - k * k), y + r * k * k];
      }
      return [x1, Math.min(trunk, y + u)];
    };
    const fade = Math.min(1, d / 40, (length - d) / 24);
    if (fade <= 0) return;
    g.strokeStyle = tail;
    const TAIL = 60;
    const STEP = 4;
    for (let s = 0; s < TAIL; s += STEP) {
      const [ax, ay] = where(d - s);
      const [bx, by] = where(d - s - STEP);
      g.globalAlpha = fade * (1 - s / TAIL) * 0.9;
      g.lineWidth = (4.5 * (1 - s / TAIL) + 1) * fit;
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(bx, by);
      g.stroke();
    }
    const [x, yy] = where(d);
    g.globalAlpha = fade;
    g.fillStyle = tail;
    g.beginPath();
    g.arc(x, yy, 5 * fit, 0, 7);
    g.fill();
    g.fillStyle = core;
    g.beginPath();
    g.arc(x, yy, 2.4 * fit, 0, 7);
    g.fill();
    g.globalAlpha = 1;
  }
}
