import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditableText } from "@/components/rich-text.tsx";
import { InlineText } from "@/components/ui/inline-text.tsx";

/** The real editor needs a layout. Everything here is about what happens around it. */
vi.mock("@/components/editor/editor.tsx", () => ({
  default: (props: {
    value: string;
    label: string;
    onChange: (text: string) => void;
    onBlur: (to: Element | null) => void;
    onEscape: () => void;
  }) => (
    <textarea
      aria-label={props.label}
      value={props.value}
      onChange={(event) => props.onChange(event.target.value)}
      onBlur={(event) => props.onBlur(event.relatedTarget)}
      onKeyDown={(event) => event.key === "Escape" && props.onEscape()}
    />
  ),
}));

const subject = { type: "issue" as const, id: "iss_1" };
const save = vi.fn<(text: string, basedOn: string) => Promise<unknown>>();
const view = (value: string) => (
  <StrictMode>
    <EditableText value={value} label="Description" placeholder="Add a description" subject={subject} onSave={save} />
  </StrictMode>
);
const field = () => screen.queryByLabelText("Description") as HTMLTextAreaElement | null;
const type = (text: string) => fireEvent.change(field() as Element, { target: { value: text } });
const settle = () => act(async () => {});
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

beforeEach(() => {
  sessionStorage.clear();
  save.mockReset().mockResolvedValue(undefined);
});
afterEach(cleanup);

it("does not send a description back that was opened and not changed", async () => {
  const page = render(view("First"));
  press("Edit");
  // A colleague saves in the meantime.
  page.rerender(view("Second"));
  fireEvent.blur(field() as Element);
  await settle();
  press("Edit");
  page.rerender(view("Third"));
  page.unmount();
  expect(save).not.toHaveBeenCalled();
});

it("combines what a colleague changed elsewhere in the text", async () => {
  const page = render(view("One\n\nTwo"));
  press("Edit");
  type("One\n\nTwo, by me");
  page.rerender(view("One, by them\n\nTwo"));
  fireEvent.blur(field() as Element);
  expect(save).toHaveBeenCalledExactlyOnceWith("One, by them\n\nTwo, by me", "One, by them\n\nTwo");
});

it("asks when both rewrote the same line, and loses neither", async () => {
  const page = render(view("Start"));
  press("Edit");
  type("Mine entirely");
  page.rerender(view("Theirs completely"));
  fireEvent.blur(field() as Element);
  expect(save).not.toHaveBeenCalled();
  expect(field()?.value).toBe("Mine entirely");
  expect(screen.getByRole("alert").textContent).toContain("Someone else changed the same lines");
  press("Keep both");
  expect(save).toHaveBeenCalledExactlyOnceWith("Mine entirely\n\nTheirs completely", "Theirs completely");
  expect(field()).toBeNull();
});

it("keeps a refused text and opens it again, also after the page was left", async () => {
  save.mockRejectedValue(new Error("Not now"));
  const page = render(view("Old"));
  press("Edit");
  type("A long new text");
  fireEvent.blur(field() as Element);
  await settle();
  expect(screen.getByRole("alert").textContent).toContain("was not saved");
  page.unmount();

  render(view("Old"));
  press("Open it");
  expect(field()?.value).toBe("A long new text");
  save.mockReset().mockResolvedValue(undefined);
  fireEvent.blur(field() as Element);
  await settle();
  expect(save).toHaveBeenCalledExactlyOnceWith("A long new text", "Old");
  expect(sessionStorage.length).toBe(0);
});

it("saves when the page is left while writing, and keeps the text if that is refused", async () => {
  save.mockRejectedValue(new Error("Not now"));
  const page = render(view("Old"));
  press("Edit");
  type("New");
  page.unmount();
  await settle();
  expect(save).toHaveBeenCalledExactlyOnceWith("New", "Old");
  render(view("Old"));
  expect(screen.getByRole("alert").textContent).toContain("was not saved");
  press("Discard");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(sessionStorage.length).toBe(0);
});

it("puts the old text back on Escape", async () => {
  render(view("Old"));
  press("Edit");
  type("New");
  fireEvent.keyDown(field() as Element, { key: "Escape" });
  await settle();
  expect(save).not.toHaveBeenCalled();
  expect(sessionStorage.length).toBe(0);
});

const rename = vi.fn<(text: string) => unknown>();
const title = () => screen.getByLabelText("Title") as HTMLTextAreaElement;
const edit = (text: string) => {
  title().focus();
  fireEvent.change(title(), { target: { value: text } });
};

it("a title goes back to the old text on Escape, and nothing is sent", async () => {
  render(<InlineText value="Old" label="Title" onSave={rename.mockReset()} />);
  edit("Old, changed");
  fireEvent.keyDown(title(), { key: "Escape" });
  await settle();
  expect(rename).not.toHaveBeenCalled();
  expect(title().value).toBe("Old");
  // Only that one time.
  edit("New");
  fireEvent.keyDown(title(), { key: "Enter" });
  expect(rename).toHaveBeenCalledExactlyOnceWith("New");
});

it("a refused title comes back to the field it was typed in", async () => {
  render(<InlineText value="Old" label="Title" onSave={rename.mockReset().mockResolvedValue(false)} />);
  edit("New");
  fireEvent.keyDown(title(), { key: "Enter" });
  expect(title().value).toBe("Old");
  await settle();
  expect(title().value).toBe("New");
  expect(title().getAttribute("aria-invalid")).toBe("true");
  expect(document.activeElement).toBe(title());
});
