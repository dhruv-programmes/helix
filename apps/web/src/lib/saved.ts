/**
 * Whether something typed was stored. Takes what a `save` callback returned: a promise that rejects or gives false when
 * the server refused, or nothing when there is nothing to wait for.
 */
export const wasSaved = (result: unknown): Promise<boolean> =>
  Promise.resolve(result).then(
    (value) => value !== false,
    () => false,
  );
