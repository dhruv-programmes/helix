export type Report = (error: unknown) => void;

/**
 * Wraps a callback that the browser or the host page will call. Whatever goes wrong inside, including a
 * rejected promise, is reported to the SDK's "error" event and never reaches the host page.
 */
export function guard<A extends unknown[]>(report: Report, fn: (...args: A) => unknown): (...args: A) => void {
  return (...args) => {
    try {
      const result = fn(...args);
      if (result instanceof Promise) result.catch(report);
    } catch (error) {
      report(error);
    }
  };
}

/** Runs cleanups in reverse order. One that fails does not stop the others. */
export function cleanups(report: Report) {
  const steps: (() => void)[] = [];
  return {
    add: (step: () => void) => void steps.push(step),
    run: () => {
      for (const step of steps.splice(0).reverse()) guard(report, step)();
    },
  };
}
export type Cleanups = ReturnType<typeof cleanups>;

export function listen(
  target: EventTarget,
  type: string,
  report: Report,
  handler: (event: never) => unknown,
  options: AddEventListenerOptions = {},
): () => void {
  const listener = guard(report, handler as (event: Event) => unknown);
  target.addEventListener(type, listener, options);
  return () => target.removeEventListener(type, listener, options);
}
