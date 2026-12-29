import { Button } from "@/components/ui/basics.tsx";
import { BrandMark } from "@/components/ui/brands.tsx";

/** The public GitHub profile, copied into HELIX so that hovering it does not tell GitHub who is looking. */
export const AUTHOR = {
  name: "Dhruv",
  login: "dhruv-programmes",
  url: "https://github.com/dhruv-programmes",
  bio: "Love the process of automation",
  site: "dhrv.tech",
  since: 2020,
  numbers: [
    [46, "repositories"],
    [35, "followers"],
  ],
  /** When the lines above were copied. Change it together with them. */
  asOf: "25 Dec 2026",
} as const;

const OUTSIDE = { target: "_blank", rel: "noreferrer" };

export function AuthorCard() {
  return (
    <article>
      <div className="px-3.5 pb-3 pt-3">
        <p className="flex h-5 items-center gap-1.5 text-xs text-subtle">
          <BrandMark brand="github" className="size-3.5" />
          GitHub
          <span className="ml-auto">Since {AUTHOR.since}</span>
        </p>
        <div className="mt-2.5 flex items-center gap-3">
          <a href={AUTHOR.url} {...OUTSIDE} className="group flex min-w-0 flex-1 items-center gap-3">
            <span aria-hidden="true" className="hx-author shrink-0 rounded-full bg-sunken ring-1 ring-line-strong" />
            <span className="min-w-0">
              <span className="block truncate text-base font-semibold leading-tight group-hover:underline">
                {AUTHOR.name}
              </span>
              <span className="block truncate text-muted">@{AUTHOR.login}</span>
            </span>
          </a>
          {/* GitHub has no address that follows somebody. It has to be pressed there, by a person who is signed in. */}
          <Button asChild variant="primary" size="sm">
            <a href={AUTHOR.url} {...OUTSIDE} aria-label={`Follow ${AUTHOR.name} on GitHub`}>
              <span className="hx-shimmer text-sm font-bold">Follow</span>
            </a>
          </Button>
        </div>
        <p className="mt-2.5 text-pretty">{AUTHOR.bio}</p>
        <p className="mt-2.5 flex gap-4 text-xs text-muted">
          {AUTHOR.numbers.map(([value, label]) => (
            <span key={label}>
              <span className="font-semibold tabular-nums text-ink">{value}</span> {label}
            </span>
          ))}
        </p>
      </div>
      <p className="flex items-center justify-between gap-3 border-t border-line bg-sunken px-3.5 py-2 text-xs text-subtle">
        <a
          href={`https://${AUTHOR.site}`}
          {...OUTSIDE}
          className="font-medium text-ink underline decoration-line-strong underline-offset-4 hover:decoration-current"
        >
          {AUTHOR.site}
        </a>
        As of {AUTHOR.asOf}
      </p>
    </article>
  );
}
