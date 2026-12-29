import { afterEach, beforeEach, expect, it } from "vitest";
import { returnFocus, takePlace } from "./focus-return.ts";

const at = (id: string) => document.getElementById(id) as HTMLElement;
/** Opens a layer over the page and puts the focus inside. */
function open(role: string, id: string): HTMLElement {
  const layer = document.body.appendChild(document.createElement("div"));
  layer.setAttribute("role", role);
  layer.innerHTML = `<input id="${id}" />`;
  at(id).focus();
  return layer;
}

beforeEach(() => {
  document.body.innerHTML = `
    <textarea id="comment"></textarea><input id="filter" />
    <div data-row data-cursor="true"><a id="row" href="/1" data-row-link>One</a></div>`;
});
afterEach(() => {
  document.body.innerHTML = "";
});

it("goes back to the comment someone was writing", () => {
  at("comment").focus();
  open("dialog", "search").remove();
  returnFocus();
  expect(document.activeElement).toBe(at("comment"));
});

it("goes back to the editor that replaced the field meanwhile", () => {
  const field = at("comment");
  field.focus();
  const layer = open("dialog", "search");
  const editor = document.createElement("textarea");
  expect(takePlace(at("filter"), editor)).toBe(false);
  expect(takePlace(field, editor)).toBe(true);
  field.replaceWith(editor);
  layer.remove();
  returnFocus();
  expect(document.activeElement).toBe(editor);
});

it("goes back one layer at a time, and past a menu that opened the dialog", () => {
  at("row").focus();
  const menu = open("menu", "item");
  menu.dataset.state = "closed";
  const dialog = open("dialog", "title");
  open("dialog", "search").remove();
  returnFocus();
  expect(document.activeElement).toBe(at("title"));
  // Still on the page while it fades out.
  returnFocus(dialog);
  expect(document.activeElement).toBe(at("row"));
});

it("goes past a menu that lost the focus before the dialog it opened took it", async () => {
  at("row").focus();
  const menu = open("menu", "item");
  at("item").blur();
  menu.dataset.state = "closed";
  await Promise.resolve();
  const dialog = open("alertdialog", "delete");
  menu.remove();
  dialog.remove();
  returnFocus();
  expect(document.activeElement).toBe(at("row"));
});

it("leaves the focus with whatever has taken it meanwhile", () => {
  at("row").focus();
  open("dialog", "search").remove();
  at("filter").focus();
  returnFocus();
  expect(document.activeElement).toBe(at("filter"));
});

it("does not go back into a field that was left by clicking elsewhere", async () => {
  at("filter").focus();
  at("filter").blur();
  await Promise.resolve();
  open("dialog", "search").remove();
  returnFocus();
  expect(document.activeElement).toBe(document.body);
});

it("goes to the row at the cursor when the one before has left the list", () => {
  at("filter").focus();
  const gone = document.body.appendChild(document.createElement("a"));
  gone.href = "/2";
  gone.focus();
  const dialog = open("alertdialog", "delete");
  gone.remove();
  dialog.remove();
  returnFocus();
  expect(document.activeElement).toBe(at("row"));
});
