import type { ReactNode } from "react";

export type Column = { label: string; align?: "right"; className?: string; title?: string };

export const cellClass = "px-3 py-2.5 align-top";
export const numberClass = `${cellClass} whitespace-nowrap text-right tabular-nums`;

/** Bordered table with the site's header row. Rows are passed as `<tr>`s. */
export function DataTable({ columns, children }: { columns: Column[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto border border-seam">
      <table className="w-full border-collapse text-[13px] [&_tbody_tr:last-child]:border-b-0 [&_tbody_tr]:border-b [&_tbody_tr]:border-seam">
        <thead>
          <tr className="border-b border-seam bg-surface text-[12px] text-ink/65">
            {columns.map((column) => (
              <th
                key={column.label}
                scope="col"
                title={column.title}
                className={`px-3 py-2 font-medium ${column.align === "right" ? "text-right" : "text-left"} ${column.className ?? ""}`}
              >
                {column.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
