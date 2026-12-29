import { expectTypeOf, it } from "vitest";
import type * as published from "../index.d.ts";
import type * as source from "../src/index.ts";

/** Fails `pnpm typecheck`, not the test run: types are gone by then. */
it("publishes the types that the source has", () => {
  expectTypeOf<typeof published>().toEqualTypeOf<typeof source>();
  expectTypeOf<published.HelixOptions>().toEqualTypeOf<source.HelixOptions>();
  expectTypeOf<published.HelixEvents>().toEqualTypeOf<source.HelixEvents>();
  expectTypeOf<published.HelixStrings>().toEqualTypeOf<source.HelixStrings>();
  expectTypeOf<published.EditorStrings>().toEqualTypeOf<source.EditorStrings>();
});
