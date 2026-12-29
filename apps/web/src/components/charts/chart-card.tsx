import { ChartColumn, Table2 } from "lucide-react";
import { type ReactNode, useState } from "react";
import { Card } from "@/components/obsidian/analytics/parts.tsx";
import { IconButton } from "@/components/ui/basics.tsx";
import { cn } from "@/lib/utils.ts";
import { Link } from "@/nav/link.tsx";

interface ChartTable {
  /** The first column names the row; the others are numbers. */
  columns: readonly string[];
  rows: readonly { id: string; href?: string; cells: readonly ReactNode[] }[];
}

/**
 * A panel around a chart. Every chart can be read as a table, in the same place and height, so nothing depends on
 * seeing shapes or colours.
 */
export function ChartCard({
  title,
  note,
  hint,
  legend,
  table,
  height = 196,
  className,
  children,
}: {
  title: string;
  /** One line under the title: what exactly is drawn. */
  note?: ReactNode;
  /** What a click does. Left out of the table, whose rows are visibly links. */
  hint?: string;
  legend?: ReactNode;
  table?: ChartTable;
  height?: number;
  className?: string;
  children: ReactNode;
}) {
  const [asTable, setAsTable] = useState(false);
  return (
    <Card
      title={title}
      className={cn("flex min-w-0 flex-col pt-2.5 [&>.card-head]:mb-1 [&>.card-head]:min-h-7", className)}
      action={
        <span className="flex min-w-0 items-center gap-2">
          {!asTable && legend}
          {table && (
            <IconButton
              label={asTable ? "Show as a chart" : "Show as a table"}
              className="-mr-1.5"
              onClick={() => setAsTable(!asTable)}
            >
              {asTable ? <ChartColumn className="size-3.5!" /> : <Table2 className="size-3.5!" />}
            </IconButton>
          )}
        </span>
      }
    >
      {(note || hint) && (
        <p className="mb-3 min-h-4 text-xs text-pretty text-subtle">
          {note} {!asTable && hint}
        </p>
      )}
      {asTable && table ? (
        <div className="-mx-4 -mb-3 overflow-auto border-t border-line" style={{ height: height + 12 }}>
          <DataTable table={table} label={title} />
        </div>
      ) : (
        <div style={{ minHeight: height }} className="flex flex-1 flex-col justify-start">
          {children}
        </div>
      )}
    </Card>
  );
}

function DataTable({ table, label }: { table: ChartTable; label: string }) {
  return (
    <table className="w-full border-collapse text-xs">
      <caption className="sr-only">{label}</caption>
      <thead className="sticky top-0 bg-surface text-subtle">
        <tr>
          {table.columns.map((column, i) => (
            <th
              key={column}
              scope="col"
              className={cn(
                "h-7 px-3 font-normal whitespace-nowrap first:pl-4 last:pr-4",
                i === 0 ? "text-left" : "text-right",
              )}
            >
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row) => (
          <tr key={row.id} className="border-t border-line hover:bg-hover">
            {row.cells.map((cell, i) =>
              i === 0 ? (
                <th key={table.columns[i]} scope="row" className="h-7 py-1 pr-3 pl-4 text-left font-normal">
                  {row.href ? (
                    <Link href={row.href} className="hover:underline hover:underline-offset-3">
                      {cell}
                    </Link>
                  ) : (
                    cell
                  )}
                </th>
              ) : (
                <td key={table.columns[i]} className="px-3 text-right whitespace-nowrap tabular-nums last:pr-4">
                  {cell}
                </td>
              ),
            )}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Instead of a chart that would suggest more than the records can show. */
export const NotEnough = ({ children }: { children: ReactNode }) => (
  <div className="mx-auto max-w-xs py-8 text-center text-sm text-pretty text-muted">
    <p className="font-medium text-ink">Not enough data</p>
    <p className="mt-1">{children}</p>
  </div>
);
