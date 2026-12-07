/**
 * Scheduler clock. Runs in a dedicated Worker because Chrome slows a hidden, silent tab's
 * main-thread timers to once a second, and to once a minute after 5 minutes
 * (docs/06-audio-engine.md §6). Whether Chrome also slows Worker timers is open question 6.
 */
let timer: ReturnType<typeof setInterval> | null = null;

self.onmessage = (e: MessageEvent<{ run: boolean; ms?: number }>) => {
  if (timer) clearInterval(timer);
  timer = null;
  if (e.data.run) timer = setInterval(() => self.postMessage("tick"), e.data.ms ?? 25);
};
