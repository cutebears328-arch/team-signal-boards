/**
 * Block mode: the Space shows one of its blocks alone, for a conversation.
 *
 * The Viktor chat can embed a single block of a Space (a KPI strip, a chart)
 * in a message. It frames the block's page with `?viktor-block=<id>` (a
 * block the app marks with `<ViktorBlock id>`, i.e. `data-viktor-block`)
 * and/or `?viktor-anchor=<heading>` (the visible heading, for blocks nobody
 * marked). The bridge then waits for the block to render, hides everything
 * else without unmounting it (so queries and state keep working), pins the
 * block to the top of the frame, and reports its height on every resize as
 * a `block` message (`bridge.ts`). When the block never appears it says so
 * once (`found: false`) and the chat keeps the values it already showed.
 * The chat's `space-block.tsx` pins the message; keep the two in step.
 */

import { blockMessage, type EmbedToShellMessage } from "./bridge";

export const BLOCK_PARAM = "viktor-block";
export const ANCHOR_PARAM = "viktor-anchor";
export const BLOCK_ATTRIBUTE = "data-viktor-block";
export const BLOCK_TITLE_ATTRIBUTE = "data-viktor-title";
export const BLOCK_FOCUS_ATTRIBUTE = "data-viktor-block-focus";
export const BLOCK_MODE_ATTRIBUTE = "data-viktor-block-mode";
/** How long the block may take to render (data loads) before it is reported missing. */
export const BLOCK_WAIT_MS = 10_000;
const BLOCK_CONTAINERS = `[${BLOCK_ATTRIBUTE}], section, article, [data-slot="card"]`;
const BLOCK_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export type BlockTarget = { id: string | null; anchor: string | null };

/** The block a frame URL asks for, or null when it asks for none. */
export function blockTarget(search: string): BlockTarget | null {
  const params = new URLSearchParams(search);
  const rawId = params.get(BLOCK_PARAM)?.trim() ?? "";
  const id = BLOCK_ID_PATTERN.test(rawId) ? rawId : null;
  const anchor =
    normalizedText(params.get(ANCHOR_PARAM) ?? "").slice(0, 200) || null;
  return id === null && anchor === null ? null : { id, anchor };
}

export function normalizedText(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Whether a heading's text names the anchor (case and spacing aside). */
export function headingMatches(text: string, anchor: string): boolean {
  return normalizedText(text).toLowerCase() === anchor.toLowerCase();
}

/** The marked block, else the container of the heading the anchor names. */
export function findBlock(
  root: ParentNode,
  target: BlockTarget,
): HTMLElement | null {
  if (target.id !== null) {
    const marked = root.querySelector<HTMLElement>(
      `[${BLOCK_ATTRIBUTE}="${target.id}"]`,
    );
    if (marked !== null) return marked;
  }
  if (target.anchor === null) return null;
  const anchor = target.anchor;
  const titled = [
    ...root.querySelectorAll<HTMLElement>(`[${BLOCK_TITLE_ATTRIBUTE}]`),
  ].find(element =>
    headingMatches(element.getAttribute(BLOCK_TITLE_ATTRIBUTE) ?? "", anchor),
  );
  if (titled !== undefined) return titled;
  const heading = [
    ...root.querySelectorAll<HTMLElement>("h1, h2, h3, h4, [aria-label]"),
  ].find(element =>
    headingMatches(
      element.getAttribute("aria-label") ?? element.textContent ?? "",
      anchor,
    ),
  );
  if (heading === undefined) return null;
  return (
    heading.closest<HTMLElement>(BLOCK_CONTAINERS) ?? heading.parentElement
  );
}

export const BLOCK_MODE_CSS = `
html[${BLOCK_MODE_ATTRIBUTE}], html[${BLOCK_MODE_ATTRIBUTE}] body { overflow: hidden !important; background: transparent !important; }
html[${BLOCK_MODE_ATTRIBUTE}] body * { visibility: hidden !important; }
html[${BLOCK_MODE_ATTRIBUTE}] [${BLOCK_FOCUS_ATTRIBUTE}], html[${BLOCK_MODE_ATTRIBUTE}] [${BLOCK_FOCUS_ATTRIBUTE}] * { visibility: visible !important; }
html[${BLOCK_MODE_ATTRIBUTE}] [${BLOCK_FOCUS_ATTRIBUTE}] { position: fixed !important; inset: 0 auto auto 0 !important; width: 100vw !important; max-width: none !important; margin: 0 !important; z-index: 2147483647 !important; box-sizing: border-box !important; }
`;

/**
 * Wait for the block, then show it alone and report its size. Returns a
 * stop function; a target that never renders is reported once as missing.
 */
export function startBlockMode({
  target,
  post,
  doc = document,
  waitMs = BLOCK_WAIT_MS,
}: {
  target: BlockTarget;
  post: (message: EmbedToShellMessage) => void;
  doc?: Document;
  waitMs?: number;
}): () => void {
  let resize: ResizeObserver | null = null;
  let style: HTMLStyleElement | null = null;
  let focused: HTMLElement | null = null;

  const show = (element: HTMLElement) => {
    focused = element;
    style = doc.createElement("style");
    style.textContent = BLOCK_MODE_CSS;
    doc.head.appendChild(style);
    doc.documentElement.setAttribute(BLOCK_MODE_ATTRIBUTE, "");
    element.setAttribute(BLOCK_FOCUS_ATTRIBUTE, "");
    // offsetHeight counts the block's border, scrollHeight its overflowing content.
    const report = () =>
      post(
        blockMessage(
          target.id,
          true,
          Math.max(element.offsetHeight, element.scrollHeight),
        ),
      );
    resize = new ResizeObserver(report);
    resize.observe(element);
    report();
  };

  const immediate = findBlock(doc, target);
  let watcher: MutationObserver | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  if (immediate !== null) {
    show(immediate);
  } else {
    watcher = new MutationObserver(() => {
      const found = findBlock(doc, target);
      if (found === null) return;
      watcher?.disconnect();
      if (timer !== null) clearTimeout(timer);
      show(found);
    });
    watcher.observe(doc.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });
    timer = setTimeout(() => {
      watcher?.disconnect();
      post(blockMessage(target.id, false, 0));
    }, waitMs);
  }

  return () => {
    watcher?.disconnect();
    if (timer !== null) clearTimeout(timer);
    resize?.disconnect();
    style?.remove();
    focused?.removeAttribute(BLOCK_FOCUS_ATTRIBUTE);
    doc.documentElement.removeAttribute(BLOCK_MODE_ATTRIBUTE);
  };
}
