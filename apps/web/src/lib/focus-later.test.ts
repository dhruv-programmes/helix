import { afterEach, beforeEach, expect, it } from "vitest";
import { focusLater } from "./focus-later.ts";

const at = (id: string) => document.getElementById(id) as HTMLElement;
const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

beforeEach(() => {
  document.body.innerHTML = `
    <a id="one" href="/1">One</a><a id="two" href="/2">Two</a><a id="three" href="/3">Three</a><input id="field" />
    <div id="menu" role="dialog"><input id="search" /></div>`;
  at("one").focus();
});
afterEach(() => {
  document.body.innerHTML = "";
});

it("focuses in the next frame, when what it looks for is there", async () => {
  focusLater(() => at("two"));
  expect(document.activeElement).toBe(at("one"));
  await nextFrame();
  expect(document.activeElement).toBe(at("two"));
});

it("leaves the keyboard to a menu or a field that took it meanwhile", async () => {
  for (const id of ["search", "field"]) {
    at("one").focus();
    focusLater(() => at("two"));
    at(id).focus();
    await nextFrame();
    expect(document.activeElement).toBe(at(id));
  }
});

it("does not reach behind a modal that has no focus inside yet", async () => {
  at("menu").setAttribute("aria-modal", "true");
  focusLater(() => at("two"));
  at("one").blur();
  await nextFrame();
  expect(document.activeElement).toBe(document.body);
  focusLater(() => at("search"));
  await nextFrame();
  expect(document.activeElement).toBe(at("search"));
});

it("follows quick steps to the last one, also when the row before has left the page", async () => {
  focusLater(() => at("two"));
  focusLater(() => at("three"));
  await nextFrame();
  expect(document.activeElement).toBe(at("three"));
  focusLater(() => at("one"));
  at("three").remove();
  await nextFrame();
  expect(document.activeElement).toBe(at("one"));
});
