import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "../src/ui/table";

type Tag = { name: string; attrs: string };

function render(label: string) {
  return renderToStaticMarkup(
    <Table label={label}>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Total</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell>Ada</TableCell>
          <TableCell>3</TableCell>
        </TableRow>
      </TableBody>
    </Table>,
  );
}

function attr(tag: Tag, name: string) {
  return new RegExp(`\\s${name}="([^"]*)"`).exec(tag.attrs)?.[1];
}

function openTags(html: string) {
  const tags: { tag: Tag; ancestors: Tag[] }[] = [];
  const stack: Tag[] = [];
  for (const match of html.matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>/g)) {
    const [, closing, name, attrs] = match;
    if (closing) {
      const index = stack.map(tag => tag.name).lastIndexOf(name);
      if (index !== -1) stack.length = index;
      continue;
    }
    const tag = { name, attrs };
    tags.push({ tag, ancestors: [...stack] });
    if (!attrs.trimEnd().endsWith("/")) stack.push(tag);
  }
  return tags;
}

test("the table sits inside one labelled scroll region a keyboard can reach", () => {
  const tags = openTags(render("Orders"));
  const regions = tags.filter(({ tag }) => attr(tag, "role") === "region");
  expect(regions).toHaveLength(1);
  const region = regions[0].tag;
  expect(attr(region, "aria-label")).toBe("Orders");
  expect(attr(region, "tabindex")).toBe("0");
  const table = tags.find(({ tag }) => tag.name === "table");
  expect(table?.ancestors).toContain(region);
});

test("every header cell labels its column", () => {
  const headers = openTags(render("Orders")).filter(
    ({ tag }) => tag.name === "th",
  );
  expect(headers).toHaveLength(2);
  for (const { tag } of headers) expect(attr(tag, "scope")).toBe("col");
});
