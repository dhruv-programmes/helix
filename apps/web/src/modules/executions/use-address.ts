import { useCallback, useState } from "react";
import { setQuery, useQueryParam } from "@/nav/router.ts";

/**
 * Something a person chose on a run: the tab, a filter. On the run's own page it lives in the address, so it can be
 * shared and returned to. Beside another page the address belongs to that page, so it is only remembered here.
 */
export function useChoice(name: string, inAddress: boolean): [string | null, (value: string | null) => void] {
  const fromAddress = useQueryParam(name);
  const [kept, setKept] = useState<string | null>(null);
  const set = useCallback(
    (value: string | null) => (inAddress ? setQuery({ [name]: value }) : setKept(value)),
    [inAddress, name],
  );
  return [inAddress ? fromAddress : kept, set];
}
