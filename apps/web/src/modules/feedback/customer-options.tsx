import type { Customer } from "@helix/contracts";
import type { CommandOption } from "@/commands/registry.ts";
import { mutate } from "@/data/mutate.ts";
import { store } from "@/data/store.ts";

/** Everyone who ever wrote in, the most recent first. */
export function customerOptions(
  choose: (customerId: string | null) => void,
  current: string | null,
  nobody: string | null,
): CommandOption[] {
  const people = [...store.all("customers")]
    .sort((a, b) => (b.lastSeenAt ?? "").localeCompare(a.lastSeenAt ?? "") || a.name.localeCompare(b.name))
    .map((customer) => ({
      id: customer.id,
      title: customer.name,
      ...(customer.company ? { hint: customer.company } : {}),
      keywords: `${customer.company ?? ""} ${customer.email ?? ""}`,
      selected: customer.id === current,
      run: () => choose(customer.id),
    }));
  return nobody ? [...people, { id: "nobody", title: nobody, run: () => choose(null) }] : people;
}

/** The server gives a customer its id, so this waits for the answer. Rejects with a message meant for people. */
export const createCustomer = (input: { name: string } & Partial<Pick<Customer, "email" | "company" | "plan">>) =>
  mutate("customers.create", { body: input }, { failure: null });
