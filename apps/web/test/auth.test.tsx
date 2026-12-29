import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "@/data/queries.ts";
import { ApiError } from "@/lib/api.ts";
import { AuthScreens } from "@/modules/auth/auth.tsx";
import { navigate } from "@/nav/router.ts";

const api = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api.ts", async (load) => ({ ...(await load<object>()), api }));

beforeEach(() => void api.mockReset());
afterEach(() => {
  cleanup();
  queryClient.clear();
  navigate("/", { replace: true });
});
const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 5)));
const show = async (mode: "forgot" | "setup" | "invite") => {
  render(
    <QueryClientProvider client={queryClient}>
      <AuthScreens mode={mode} />
    </QueryClientProvider>,
  );
  await settle();
};
const submit = async () => {
  fireEvent.submit(document.querySelector("form") as Element);
  await settle();
};
const type = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

it("lets somebody ask for a link with another address", async () => {
  api.mockResolvedValue({ ok: true });
  await show("forgot");
  type("Email", "typo@example.com");
  await submit();
  fireEvent.click(screen.getByRole("button", { name: "Try another email" }));
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send me a link" }).disabled).toBe(false);
  type("Email", "right@example.com");
  await submit();
  expect(api).toHaveBeenLastCalledWith("auth.forgot", { body: { email: "right@example.com" } });
});

it("asks for the setup token when the one in the address is refused, and keeps what is typed there", async () => {
  api.mockRejectedValue(new ApiError(403, "forbidden", "Enter the setup token", { setupToken: "Does not match" }));
  navigate("/?token=cut-off");
  await show("setup");
  expect(screen.queryByLabelText("Setup token")).toBeNull();
  await submit();
  const sent = () => api.mock.lastCall?.[1].body.setupToken;
  expect(sent()).toBe("cut-off");
  expect(screen.getByText("Does not match")).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>("Setup token").value).toBe("cut-off");

  type("Setup token", "the-right-one");
  api.mockRejectedValue(new ApiError(400, "bad_request", "Check the form", { password: "Too short" }));
  await submit();
  expect(sent()).toBe("the-right-one");
  expect(screen.getByLabelText<HTMLInputElement>("Setup token").value).toBe("the-right-one");
  // An emptied field does not fall back to the one in the address.
  type("Setup token", "");
  await submit();
  expect(sent()).toBeUndefined();
});

it("does not call an invitation invalid that it could not check, and checks it again", async () => {
  navigate("/invite/tok_1");
  api.mockRejectedValue(new ApiError(429, "rate_limited", "Too many requests. Wait a minute."));
  await show("invite");
  // Waits for the answer itself: on a busy machine it takes longer than settle().
  expect(await screen.findByText("This invitation could not be checked")).toBeTruthy();
  expect(screen.getByText("Too many requests. Wait a minute.")).toBeTruthy();
  api.mockResolvedValue({ email: "ada@example.com", workspaceName: "Acme", existingUser: false });
  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(await screen.findByRole("button", { name: "Join Acme" })).toBeTruthy();
});

it("says that an invitation does not work when HELIX does not know it", async () => {
  navigate("/invite/tok_2");
  api.mockRejectedValue(new ApiError(404, "not_found", "Invitation not found"));
  await show("invite");
  expect(await screen.findByText("This invitation does not work")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});
