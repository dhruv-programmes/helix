// @vitest-environment node
import { expect, it } from "vitest";
import { Helix, init } from "../src/index.ts";

it("can be imported and called where there is no page", () => {
  expect(typeof window).toBe("undefined");
  expect(() => {
    init({ key: "hlx_pub_x", host: "https://helix.test" });
    Helix.open();
    Helix.captureException(new Error("x"));
    Helix.on("open", () => {})();
    Helix.destroy();
  }).not.toThrow();
});
