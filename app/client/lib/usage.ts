// How long the app is in use: visible, and either touched in the last two minutes or playing sound. The count goes to
// your own peppermint (server/activity.ts) once a minute and when the page hides; a report sent offline is lost.
import { beacon } from "./api";

export const IDLE_MS = 2 * 60_000;
/** No step counts more than this: a machine that slept with sound on was not in use all night. */
const STEP_MAX = 60_000;
export type Meter = { at: number; input: number; visible: boolean; playing: boolean; ms: number };
export const meter = (at: number, visible: boolean): Meter => ({ at, input: -Infinity, visible, playing: false, ms: 0 });
/** Counts the time since the last step by what was true then, and notes what is true now. */
export function advance(m: Meter, now: number, seen: { visible: boolean; playing: boolean; input?: boolean }): Meter {
  const end = Math.min(now, m.at + STEP_MAX, m.playing ? Infinity : m.input + IDLE_MS);
  return { at: now, input: seen.input ? now : m.input, visible: seen.visible, playing: seen.playing, ms: m.ms + (m.visible ? Math.max(0, end - m.at) : 0) };
}

export function trackUsage(signedIn: () => boolean, sounding: () => boolean) {
  const shown = () => document.visibilityState === "visible";
  const playing = () => sounding() || [...document.querySelectorAll<HTMLMediaElement>("audio, video")].some(a => !a.paused);
  let m = meter(Date.now(), shown());
  const step = (input = false) => { m = advance(m, Date.now(), { visible: shown(), playing: playing(), input }); };
  const send = () => {
    const ms = Math.round(m.ms);
    m = { ...m, ms: 0 };
    if (ms && signedIn()) beacon("/api/activity/time", { ms });
  };
  for (const e of ["pointerdown", "pointermove", "keydown", "scroll", "wheel", "touchstart"]) addEventListener(e, () => step(true), { capture: true, passive: true });
  document.addEventListener("visibilitychange", () => { step(); if (!shown()) send(); });
  addEventListener("pagehide", () => { step(); send(); });
  setInterval(step, 10_000);
  setInterval(() => { step(); send(); }, 60_000);
}
