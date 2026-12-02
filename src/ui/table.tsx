export function Table({
  label,
  ...props
}: React.ComponentProps<"table"> & { label: string }) {
  return (
    <div className="grid">
      <div
        role="region"
        aria-label={label}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: axe requires a scrollable region to be reachable by keyboard
        tabIndex={0}
        className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <table {...props} />
      </div>
    </div>
  );
}

export function TableCaption(props: React.ComponentProps<"caption">) {
  return <caption {...props} />;
}

export function TableHeader(props: React.ComponentProps<"thead">) {
  return <thead {...props} />;
}

export function TableBody(props: React.ComponentProps<"tbody">) {
  return <tbody {...props} />;
}

export function TableFooter(props: React.ComponentProps<"tfoot">) {
  return <tfoot {...props} />;
}

export function TableRow(props: React.ComponentProps<"tr">) {
  return <tr {...props} />;
}

export function TableHead(props: React.ComponentProps<"th">) {
  return <th scope="col" {...props} />;
}

export function TableCell(props: React.ComponentProps<"td">) {
  return <td {...props} />;
}
