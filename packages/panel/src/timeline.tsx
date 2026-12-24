/** Sessions against time: one lane each, now at the right edge, grouped by project. */
import type { JSX } from "preact";
import { projectOf } from "../../../src/core/needs.js";
import { Lane, lateBy, RunName, SiteIcon } from "./bits";
import { doing, runTone } from "./model";
import { CHART_SPANS, type Panel } from "./panel";
import { groupRuns } from "./tree";
import type { Run } from "./types";

/** A span on the axis: minutes below two hours, else hours. */
export function spanLabel(minutes: number): string {
  return minutes < 120 ? `${minutes}m` : `${+(minutes / 60).toFixed(1)}h`;
}

export function Timeline({ p, runs, grouped = false }: { p: Panel; runs: Run[]; grouped?: boolean }): JSX.Element {
  const s = p.snapshot!;
  const now = Date.now();
  const late = lateBy(p, now);
  const placed = runs.map((r) => ({ ...r, project: grouped ? projectOf(r, s) : "all" }));
  return (
    <div class="pw-timeline">
      <div class="pw-axis">
        <select aria-label="How far back it reaches" title="How far back it reaches" value={String(p.span)} onChange={(e) => p.setSpan(Number(e.currentTarget.value))}>
          {CHART_SPANS.map((m) => (
            <option key={m} value={String(m)} selected={m === p.span}>
              {`Last ${spanLabel(m)}`}
            </option>
          ))}
        </select>
        <span class="pw-ticks" aria-hidden="true">
          <i>{`−${spanLabel(p.span)}`}</i>
          <i>{`−${spanLabel(p.span / 2)}`}</i>
          <i>now</i>
        </span>
      </div>
      {groupRuns(placed, now, p.expanded).map((g) => (
        <div key={g.name} class="pw-tl-group">
          {grouped ? <h2>{g.name === "other" ? "No project" : g.name}</h2> : null}
          {g.rows.map((row) => {
            if (!("run" in row))
              return (
                <button key={`f${row.parent}`} class="pw-tl-more" style={{ "--depth": String(row.depth) }} onClick={() => (p.expanded.add(row.parent), p.draw())}>
                  {`${row.folded.length} finished`}
                </button>
              );
            const r = runs.find((x) => x.id === row.run.id)!;
            const tone = runTone(r, s);
            return (
              <button key={r.id} class={`pw-tl-row is-${tone}${p.sel === `run:${r.id}` ? " is-on" : ""}`} style={{ "--depth": String(row.depth) }} title={doing(r, s)} onClick={() => p.focusTarget(`run:${r.id}`)}>
                <span class="pw-tl-name">
                  <span class={`pw-dot is-${tone}`} />
                  <SiteIcon p={p} run={r} />
                  <span class="pw-one">
                    <RunName p={p} r={r} />
                  </span>
                </span>
                <Lane activity={r.activity} state={r.state} span={p.span} late={late} />
              </button>
            );
          })}
        </div>
      ))}
    </div>
  );
}
