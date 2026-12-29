import type { Analytics } from "@helix/contracts";
import { Badge } from "@/components/ui/basics.tsx";

/** The one set of words for this measurement, on every page. */
export const HEALTH = {
  good: { label: "Good", tone: "good" },
  watch: { label: "Watch", tone: "warn" },
  poor: { label: "Poor", tone: "bad" },
} as const;
/** Always shown beside the reasons that led to it. */
export const HealthBadge = ({ health }: { health: Analytics["projects"][number]["health"] }) => (
  <Badge tone={HEALTH[health].tone}>{HEALTH[health].label}</Badge>
);
