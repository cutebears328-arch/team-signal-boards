import type { ReactNode } from "react";

/**
 * A piece of the app a person may ask Viktor about: a KPI strip, a chart,
 * a table. Marking it lets Viktor find it, read it and show it on its own
 * in a conversation (block mode, `lib/viktor-embed/block.ts`). `id` stays
 * the same across edits; `title` is the heading a reader sees.
 */
export function ViktorBlock({
  id,
  title,
  kind = "metric",
  className,
  children,
}: {
  id: string;
  title: string;
  kind?: "metric" | "chart" | "table" | "list" | "text";
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      data-viktor-block={id}
      data-viktor-title={title}
      data-viktor-kind={kind}
      className={className}
    >
      {children}
    </section>
  );
}
