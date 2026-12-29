import {
  EVIDENCE_LABEL,
  EVIDENCE_LEVELS,
  type EvidenceLevel,
  type EvidenceStatus,
  type EvidenceSummary,
} from "@helix/contracts";
import { cn } from "@/lib/utils.ts";

/**
 * The strand: HELIX's one distinctive mark, and the honest answer to "is this really fixed?".
 *
 * One strand is the issue, the other the agent's run. They are separate lives, held together only by evidence. Each
 * rung is one level of proof, weakest first. A solid rung is proven. A dashed one is the agent's own claim. A gap is
 * something nobody has shown yet, and it stays a gap.
 */
const rungClass = (level: EvidenceLevel, status: EvidenceStatus | null | undefined): string => {
  // The agent saying that it is not done is its word too. Red is for what HELIX or a person found.
  if (level === "agent_report") return status === "failed" ? "text-warn" : "text-agent";
  switch (status) {
    case "passed":
      return "text-good";
    case "failed":
      return "text-bad";
    case "running":
    case "pending":
      return "text-warn";
    default:
      return "text-faint";
  }
};
export const evidenceWord = (level: EvidenceLevel, status: EvidenceStatus | null | undefined): string => {
  if (!status || status === "skipped") return status === "skipped" ? "Skipped" : "Not shown yet";
  if (level === "agent_report") return status === "failed" ? "Agent reports a problem" : "Claimed by the agent";
  return {
    passed: "Passed",
    failed: "Failed",
    pending: "Waiting",
    running: "Checking now",
    stale: "Outdated: the code changed since",
  }[status];
};

export function describeEvidence(evidence: EvidenceSummary): string {
  return EVIDENCE_LEVELS.map(
    (level) => `${EVIDENCE_LABEL[level]}: ${evidenceWord(level, evidence[level]).toLowerCase()}`,
  ).join("; ");
}

export function Strand({
  evidence,
  size = "small",
  className,
}: {
  evidence: EvidenceSummary;
  size?: "small" | "large";
  className?: string;
}) {
  const step = size === "large" ? 40 : 9;
  const height = size === "large" ? 34 : 14;
  const pad = size === "large" ? 14 : 4;
  const stroke = size === "large" ? 1.75 : 1.4;
  const width = pad * 2 + step * (EVIDENCE_LEVELS.length - 1);
  const top = stroke;
  const bottom = height - stroke;
  const x = (i: number) => pad + i * step;
  const strand = (startsAtTop: boolean) => {
    let path = "";
    for (let i = 0; i < EVIDENCE_LEVELS.length; i++) {
      const y = (i % 2 === 0) === startsAtTop ? top : bottom;
      const previous = y === top ? bottom : top;
      path += i === 0 ? `M ${x(0)} ${y}` : ` C ${x(i) - step / 2} ${previous}, ${x(i) - step / 2} ${y}, ${x(i)} ${y}`;
    }
    return path;
  };
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      fill="none"
      role="img"
      aria-label={describeEvidence(evidence)}
      className={cn("shrink-0", className)}
    >
      <path d={strand(true)} stroke="var(--hx-line-strong)" strokeWidth={stroke} strokeLinecap="round" />
      <path d={strand(false)} stroke="var(--hx-line-strong)" strokeWidth={stroke} strokeLinecap="round" />
      {EVIDENCE_LEVELS.map((level, i) => {
        const status = evidence[level];
        const gap = size === "large" ? 5 : 2.6;
        const known = status && status !== "skipped";
        return (
          <g
            key={level}
            className={cn(rungClass(level, status), (status === "running" || status === "pending") && "hx-live")}
            stroke="currentColor"
            strokeLinecap="round"
          >
            {!known ? (
              <circle cx={x(i)} cy={height / 2} r={size === "large" ? 1.4 : 0.8} fill="currentColor" stroke="none" />
            ) : status === "failed" ? (
              <path
                d={`M ${x(i) - gap} ${height / 2 - gap} l ${gap * 2} ${gap * 2} M ${x(i) + gap} ${height / 2 - gap} l ${-gap * 2} ${gap * 2}`}
                strokeWidth={stroke}
              />
            ) : (
              <path
                d={`M ${x(i)} ${top + 1.5} V ${bottom - 1.5}`}
                strokeWidth={size === "large" ? 3 : 2}
                {...(level === "agent_report" || status === "stale" || status === "pending"
                  ? { strokeDasharray: size === "large" ? "3 5" : "1.4 3" }
                  : {})}
                {...(status === "stale" ? { opacity: 0.7 } : {})}
              />
            )}
          </g>
        );
      })}
    </svg>
  );
}

/** The HELIX icon, in the version for the current theme. Each size has its own pictures: see icons.mjs. */
export const HelixMark = ({ size = 32, className }: { size?: 20 | 32 | 48 | 72; className?: string }) => (
  <span aria-hidden="true" className={cn("block shrink-0", `hx-mark-${size}`, className)} />
);
