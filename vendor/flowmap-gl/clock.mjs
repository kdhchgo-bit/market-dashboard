/**
 * Time source for the GL pipeline's deferred work: the normalizer's settle and
 * retry timers and the view worker's time slicing. Production code gets
 * {@link systemClock}; tests pass a {@link createManualClock} so a merge that
 * waits "150 ms" waits exactly that much fake time, never on machine load.
 */

export const systemClock = {
  now: () => performance.now(),
  setTimer: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimer: handle => clearTimeout(handle),
  yieldToEventLoop: () => new Promise(resolve => setTimeout(resolve, 0)),
};

export function createManualClock(start = 0) {
  let time = start;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => time,
    setTimer(callback, delayMs) {
      const id = nextId++;
      timers.set(id, { due: time + Math.max(0, delayMs), callback });
      return id;
    },
    clearTimer(handle) { timers.delete(handle); },
    yieldToEventLoop: () => Promise.resolve(),
    advance(ms) {
      time += ms;
      for (const [id, timer] of [...timers]) {
        if (timer.due > time || !timers.delete(id)) continue;
        timer.callback();
      }
    },
    pending: () => timers.size,
  };
}
