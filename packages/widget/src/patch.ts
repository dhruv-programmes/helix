type Call = () => unknown;

/**
 * Observes calls to a host function. The replacement is a Proxy, so name, length, static properties and
 * toString() stay those of the original. Returns a function that puts the original back.
 */
export function patch<T extends object>(
  target: T,
  name: keyof T & string,
  observe: (call: Call, self: unknown, args: unknown[]) => unknown,
): () => void {
  const original = target[name];
  if (typeof original !== "function") return () => {};
  const inherited = !Object.hasOwn(target, name);
  let active = true;
  const proxy = new Proxy(original, {
    apply(fn, self, args) {
      const call = () => Reflect.apply(fn, self, args);
      return active ? observe(call, self, args) : call();
    },
  });
  target[name] = proxy;
  return () => {
    active = false;
    // Someone may have wrapped our proxy since. Then it stays in their chain and only passes calls through.
    if (target[name] !== proxy) return;
    if (inherited) delete target[name];
    else target[name] = original;
  };
}
