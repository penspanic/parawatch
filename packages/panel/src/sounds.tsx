/**
 * The sounds a card carries, played on the card: one row each, with its caption, a play button and
 * a bar to go to any moment. The system's own player opened for them before, over the app.
 */
import type { JSX } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "./bits";
import { basename } from "./files";
import type { Panel } from "./panel";
import type { Card } from "./types";

/** Minutes and seconds, as a player shows them. */
export function minutes(t: number): string {
  const s = Math.floor(Math.max(0, t));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** `card` is what the files hang on, for their captions and choices; an answer's files have none. */
export function Sounds({ p, card, files, instead }: { p: Panel; card?: Pick<Card, "attach" | "media">; files: string[]; instead: (f: string) => JSX.Element }): JSX.Element {
  const at = (f: string) => card?.attach?.indexOf(f) ?? -1;
  return (
    <div class="pw-sounds">
      {files.map((f) => (
        <Sound key={f} p={p} f={f} name={card?.media?.captions?.[at(f)] || basename(f)} option={card?.media?.options?.[at(f)] || undefined} instead={instead} />
      ))}
    </div>
  );
}

/** One sound. A file this window cannot play is shown as `instead`, the button that opens it. */
function Sound({ p, f, name, option, instead }: { p: Panel; f: string; name: string; option?: number; instead: (f: string) => JSX.Element }): JSX.Element {
  const audio = useRef<HTMLAudioElement>(null);
  const [src, setSrc] = useState(p.gallery.urls.get(f));
  const [cannot, setCannot] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [at, setAt] = useState(0);
  const [length, setLength] = useState(0);

  useLayoutEffect(() => {
    if (src) return;
    let on = true;
    void p.backend.mediaUrl(f).then((url) => {
      if (url) p.gallery.urls.set(f, url);
      if (!on) return;
      if (url) setSrc(url);
      else setCannot(true);
    });
    return () => {
      on = false;
    };
  }, [f]);

  // one is heard at a time. A sound another one takes over from starts over when it is played
  // again, so two can be compared from their beginnings; one the human paused goes on from there
  useEffect(() => {
    const other = (e: Event) => {
      const a = audio.current;
      const m = e.target;
      if (!a || a.paused || m === a || !(m instanceof HTMLMediaElement) || m.muted) return;
      a.pause();
      if (m instanceof HTMLAudioElement) {
        a.currentTime = 0;
        setAt(0);
      }
    };
    // `play` does not bubble
    document.addEventListener("play", other, true);
    return () => document.removeEventListener("play", other, true);
  }, []);

  // the bar moves with the sound, not in the four steps a second `timeupdate` gives
  useEffect(() => {
    if (!playing) return;
    let frame = requestAnimationFrame(function step() {
      if (audio.current) setAt(audio.current.currentTime);
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [playing]);

  if (cannot) return instead(f);

  const toggle = () => {
    const a = audio.current;
    if (!a) return;
    if (!a.paused) return a.pause();
    // a video of the card that plays gives way
    a.closest(".pw-panel")?.querySelectorAll("video").forEach((v) => v.pause());
    void a.play().catch(() => {});
  };

  return (
    <div
      class={`pw-sound${playing ? " is-playing" : ""}`}
      title={f}
      onContextMenu={(e) => {
        if (!p.backend.targetMenu) return;
        e.preventDefault();
        p.backend.targetMenu(f);
      }}
    >
      <audio
        ref={audio}
        src={src}
        preload="metadata"
        onLoadedMetadata={(e) => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
        onDurationChange={(e) => setLength(Number.isFinite(e.currentTarget.duration) ? e.currentTarget.duration : 0)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={(e) => {
          setPlaying(false);
          e.currentTarget.currentTime = 0;
          setAt(0);
        }}
        onError={() => setCannot(true)}
      />
      <button class="pw-sound-play" aria-label={`${playing ? "Pause" : "Play"} ${name}`} disabled={!src} onClick={toggle}>
        <Icon p={p} name={playing ? "pause" : "play"} />
      </button>
      <div class="pw-sound-line">
        {option ? (
          <span class="pw-media-opt" title={`Choice ${option}`}>
            {option}
          </span>
        ) : null}
        <span class="pw-sound-name">{name}</span>
        <span class="pw-sound-time">{length ? `${minutes(at)} / ${minutes(Math.max(1, Math.round(length)))}` : minutes(at)}</span>
      </div>
      <input
        class="pw-sound-bar"
        type="range"
        min="0"
        max={length || 1}
        step="any"
        value={at}
        style={{ "--heard": String(length ? Math.min(1, at / length) : 0) }}
        disabled={!length}
        aria-label={`Moment of ${name}`}
        aria-valuetext={minutes(at)}
        onInput={(e) => {
          const t = Number(e.currentTarget.value);
          setAt(t);
          if (audio.current) audio.current.currentTime = t;
        }}
      />
    </div>
  );
}
