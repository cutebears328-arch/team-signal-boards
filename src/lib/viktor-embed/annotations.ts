/**
 * The events are those of the dashboard's layer for Pages
 * (`components/annotations/page-bridge.ts` there), carried in the bridge's
 * `annotation` envelope; keep the two in step. This layer reads each item's
 * `target` where that one reads its location fields, only this one starts
 * on `configure`, and only this one reports the discussions its route does
 * not show (`missing`). What a panel asks for in `configure` (a theme,
 * `features`) and the messages that follow are opt-in: a panel that asks
 * for none gets the layer as it always was.
 *
 * Nothing stamps a Space's markup, so element ids are computed here: a
 * hash of the element's DOM id, or of its tag, its text and its occurrence
 * among elements with the same tag and text. An id finds its element
 * again while the content holds. When the content changes, a text target
 * is found by its quote and context, and an element target by its text.
 */

import {
  ANNOTATION_CONFIGURE,
  type AnnotationEvent,
  safeAppPath,
} from "./bridge";

/** The elements annotations point at; the dashboard's Pages use the same set. */
export const ELEMENT_TAGS = [
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "dt",
  "dd",
  "pre",
  "td",
  "th",
  "caption",
  "figure",
  "figcaption",
  "img",
  "svg",
  "canvas",
  "blockquote",
  "summary",
  "div",
  "section",
] as const;
const SELECTOR = ELEMENT_TAGS.join(",");
const MAX_QUOTE = 20000;
const CONTEXT = 40;
export const FOCUS_WAIT_MS = 5000;
const FOCUS_RETRY_MS = 250;
const MISSING_RETRY_MS = 1000;
const HOLD_MS = 500;
const RING_DELAY_MS = 120;
const HOLD_SLOP_PX = 6;
const FADE_MS = 600;
const MARKER_GAP_PX = 4;
const PIN_H = 22;
/** `[data-annotation-active]`'s outline sits this far outside the box. */
const PIN_OUTSET = 6;
const PIN_GAP = 6;
const PIN_EDGE = 8;
/** The band right of a block a pin and a card beside it take: 6px, the 340px card, 8px to the edge. */
const CARD_SPAN = 354;
/** Blocks whose first line runs to their right edge, so a pin without room beside them goes over their top edge. */
const TEXT_BLOCKS = new Set([
  "p",
  "li",
  "dt",
  "dd",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "blockquote",
  "figcaption",
  "caption",
  "summary",
]);
/** A discussion the route still does not show this long after it went missing is reported. */
export const MISSING_GRACE_MS = 3000;
/** What a panel can ask for in `configure`; the layer answers with those asked for. */
export const LAYER_FEATURES = [
  "pick",
  "markers",
  "keys",
  "fade",
  "missing",
  "pins",
] as const;
const PANEL_KEYS = ["j", "k", "r", "e", "?", "Enter", "Escape"];
const INTERACTIVE =
  'a[href],button,input,textarea,select,label,summary,[contenteditable=""],[contenteditable=true],[role=button],[role=link]';
const EDITABLE =
  'input,textarea,select,[contenteditable=""],[contenteditable=true]';

export type AnnotationTarget = {
  kind: "element" | "text";
  element_id: string;
  end_element_id?: string | null;
  exact: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
  revision: string;
  path?: string | null;
};

export type AnnotationLayerOptions = {
  post: (event: AnnotationEvent) => void;
  navigate: (path: string) => void;
  /** The app-relative route the reader is on (`/orders?tab=open`). */
  route: () => string;
};

export type AnnotationLayer = {
  receive: (event: AnnotationEvent) => void;
  stop: () => void;
};

export function normalizeText(value: string): string {
  return value.replace(/\s+/gu, " ").trim();
}

/** cyrb53: a fast 53-bit string hash, spread well enough for element ids. */
export function hash53(value: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

export function elementKey(tag: string, domId: string, text: string): string {
  return domId ? `#${domId}` : `${tag}:${text.slice(0, 500)}:${text.length}`;
}

export function elementId(key: string, occurrence: number): string {
  return `s-${hash53(`${key}:${occurrence}`)}`;
}

const routeKey = (path: string) => safeAppPath(path) ?? path;

/** A target without a route is on every route. */
export function sameRoute(a: string | null | undefined, b: string): boolean {
  return !a || routeKey(a) === routeKey(b);
}

const squash = (value: string) => value.replace(/\s+/gu, "");

/**
 * The span (code points into the blocks' texts joined by one newline) the
 * quote occupies, taken at the stored offsets when they still hold the
 * quote, else wherever the quote occurs exactly once.
 */
export function quoteSpan(
  texts: readonly string[],
  exact: string,
  start: number,
  end: number,
): [number, number] | null {
  const joined = Array.from(texts.join("\n"));
  if (
    end > start &&
    normalizeText(joined.slice(start, end).join("")) === normalizeText(exact)
  ) {
    return [start, end];
  }
  const flat = joined.join("");
  const needle = exact.replace(/^\n+|\n+$/gu, "");
  const at = needle ? flat.indexOf(needle) : -1;
  if (at < 0 || flat.indexOf(needle, at + 1) >= 0) return null;
  const from = Array.from(flat.slice(0, at)).length;
  return [from, from + Array.from(needle).length];
}

/**
 * Where a quote sits among all the blocks' texts (joined by one newline),
 * in code points: the one occurrence, or the one its prefix and suffix
 * single out. Null when it is absent or stays ambiguous.
 */
export function findQuote(
  texts: readonly string[],
  exact: string,
  prefix: string,
  suffix: string,
): { start: number; end: number } | null {
  const needle = exact.replace(/^\n+|\n+$/gu, "");
  if (!needle.trim()) return null;
  const full = texts.join("\n");
  let best = -1;
  let bestScore = -1;
  let tied = false;
  for (
    let at = full.indexOf(needle);
    at >= 0;
    at = full.indexOf(needle, at + 1)
  ) {
    const score =
      (prefix && full.slice(Math.max(0, at - prefix.length), at) === prefix
        ? 1
        : 0) +
      (suffix &&
      full.slice(at + needle.length, at + needle.length + suffix.length) ===
        suffix
        ? 1
        : 0);
    if (score > bestScore) {
      best = at;
      bestScore = score;
      tied = false;
    } else if (score === bestScore) {
      tied = true;
    }
  }
  if (best < 0 || tied) return null;
  const start = Array.from(full.slice(0, best)).length;
  return { start, end: start + Array.from(needle).length };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const asCount = (value: unknown) =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;
const asString = (value: unknown) => (typeof value === "string" ? value : "");

export function parseTarget(value: unknown): AnnotationTarget | null {
  if (!isRecord(value)) return null;
  if (value.kind !== "element" && value.kind !== "text") return null;
  if (typeof value.element_id !== "string") return null;
  return {
    kind: value.kind,
    element_id: value.element_id,
    end_element_id:
      typeof value.end_element_id === "string" ? value.end_element_id : null,
    exact: asString(value.exact),
    prefix: asString(value.prefix),
    suffix: asString(value.suffix),
    start: asCount(value.start),
    end: asCount(value.end),
    revision: asString(value.revision),
    path: typeof value.path === "string" ? value.path : null,
  };
}

/** The features of `LAYER_FEATURES` a `configure` asks for; null when it asks for none. */
export function offeredFeatures(requested: unknown): string[] | null {
  return Array.isArray(requested)
    ? LAYER_FEATURES.filter(name => requested.includes(name))
    : null;
}

export function isPanelKey(key: string, altKey: boolean): boolean {
  return altKey
    ? key === "ArrowUp" || key === "ArrowDown"
    : PANEL_KEYS.includes(key);
}

export type LayerScheme = {
  surface: string;
  text: string;
  muted: string;
  hover: string;
  border: string;
  accent: string;
};
export type LayerTheme = {
  light: LayerScheme;
  dark: LayerScheme;
  warning: string;
};
const SCHEME_KEYS = [
  "surface",
  "text",
  "muted",
  "hover",
  "border",
  "accent",
] as const;
// Nothing that closes the function or the rule: the colors go into style sheets.
const COLOR =
  /^(?:#[0-9a-f]{3,8}|(?:rgba?|color|oklch|oklab|lch|lab)\([0-9a-z.,%\s/+-]{1,120}\))$/iu;
const isColor = (value: unknown): value is string =>
  typeof value === "string" && COLOR.test(value);

/**
 * The dashboard's design tokens a `configure` carries, colors only. Whoever
 * frames the Space can send one, so a value that is not a plain color drops
 * the whole theme, and icons come from this file, never from the message.
 */
export function parseTheme(value: unknown): LayerTheme | null {
  if (!isRecord(value) || !isColor(value.warning)) return null;
  const scheme = (raw: unknown): LayerScheme | null => {
    if (!isRecord(raw)) return null;
    const colors: Partial<LayerScheme> = {};
    for (const key of SCHEME_KEYS) {
      const color = raw[key];
      if (!isColor(color)) return null;
      colors[key] = color;
    }
    return colors as LayerScheme;
  };
  const light = scheme(value.light);
  const dark = scheme(value.dark);
  return light && dark ? { light, dark, warning: value.warning } : null;
}

/** A CSS color's perceived lightness (0–1), or null when it is unreadable or mostly transparent. */
export function lightness(value: string): number | null {
  const match = /^(rgba?|color|oklch|oklab|lch|lab)\((.*)\)$/u.exec(
    value.trim(),
  );
  if (!match || (match[1] === "color" && !/^srgb\s/u.test(match[2]))) {
    return null;
  }
  const [channels, alpha] = match[2].replace(/^srgb\s+/u, "").split("/");
  const parts = channels.trim().split(/[\s,]+/u);
  const number = (part: string, scale: number) =>
    part.endsWith("%")
      ? Number.parseFloat(part) / 100
      : Number.parseFloat(part) / scale;
  if (!(number((alpha ?? parts[3] ?? "1").trim(), 1) >= 0.5)) return null;
  if (match[1].startsWith("ok")) return number(parts[0], 1);
  if (match[1].startsWith("l")) return number(parts[0], 100);
  const scale = match[1] === "color" ? 1 : 255;
  const linear = (channel: number) =>
    channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
  return Math.cbrt(
    0.2126 * linear(number(parts[0], scale)) +
      0.7152 * linear(number(parts[1], scale)) +
      0.0722 * linear(number(parts[2], scale)),
  );
}

/**
 * Of the discussions missing since the given times, those missing for the
 * grace period (content still loading is not changed content), and how long
 * until the next one will have been.
 */
export function stillMissing(
  lostSince: ReadonlyMap<string, number>,
  now: number,
  grace = MISSING_GRACE_MS,
): { ids: string[]; wait: number | null } {
  const ids: string[] = [];
  let wait: number | null = null;
  for (const [id, since] of lostSince) {
    const left = since + grace - now;
    if (left <= 0) ids.push(id);
    else wait = wait === null ? left : Math.min(wait, left);
  }
  return { ids: ids.sort(), wait };
}

const NAMES: Record<string, string> = {
  p: "Paragraph",
  h1: "Heading",
  h2: "Heading",
  h3: "Heading",
  h4: "Heading",
  h5: "Heading",
  h6: "Heading",
  li: "List item",
  dt: "Term",
  dd: "Description",
  td: "Cell",
  th: "Header cell",
  caption: "Caption",
  img: "Image",
  svg: "Graphic",
  canvas: "Chart",
  figure: "Figure",
  figcaption: "Caption",
  section: "Section",
  blockquote: "Quote",
  pre: "Code block",
  summary: "Summary",
  div: "Block",
};
const GENERIC = new Set(["div", "section", "li", "td", "th"]);

const STYLE =
  ":host{color-scheme:light}*{box-sizing:border-box}svg{width:14px;height:14px;flex:none}" +
  '.surface{position:fixed;display:none;pointer-events:auto;font:500 13px/18px system-ui,-apple-system,"Segoe UI",sans-serif;animation:pop .16s cubic-bezier(.2,.8,.2,1) both}' +
  ".surface.open{display:flex}" +
  "button{border:0;background:none;color:inherit;font:inherit;cursor:pointer;display:flex;align-items:center;gap:8px;white-space:nowrap}" +
  ".toolbar{align-items:center;gap:2px;padding:3px;border-radius:10px;background:#292330;color:#fff;box-shadow:0 6px 20px #1c1a1838}" +
  '.toolbar:after{content:"";position:absolute;left:50%;bottom:-5px;width:10px;height:10px;border-radius:2px;background:#292330;transform:translateX(-50%) rotate(45deg)}' +
  ".toolbar button{height:28px;padding:0 10px;border-radius:7px;font-size:12.5px;gap:6px}" +
  ".toolbar button:hover,.toolbar button:focus-visible{background:#ffffff1f;outline:none}" +
  ".toolbar .in{padding:0 8px 0 4px;color:#ffffff99;font-size:11.5px;font-weight:400;white-space:nowrap}" +
  ".menu{flex-direction:column;min-width:224px;max-width:300px;padding:6px;border-radius:12px;background:#fff;color:#292330;box-shadow:0 10px 30px #1c1a182e,0 0 0 1px #e8e3ec}" +
  ".menu .head{padding:4px 10px 6px;color:#8a8494;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}" +
  ".menu button{height:32px;padding:0 10px;border-radius:8px;font-size:13.5px;text-align:left}" +
  ".menu button:hover,.menu button:focus-visible{background:#f4f0ff;outline:none}" +
  ".menu button svg{color:#8a8494}" +
  ".menu .sep{height:1px;margin:4px 6px;background:#eee9f0}" +
  ".box{position:fixed;display:none;pointer-events:none;border-radius:8px;outline:1.5px solid #9b7cff;outline-offset:3px;background:#9b7cff0d;transition:left .14s,top .14s,width .14s,height .14s}" +
  ".box.open{display:block}.box.hover{outline-color:#9b7cff80;background:none}" +
  ".box .tag{position:absolute;left:-4px;top:-27px;padding:2px 7px;border-radius:6px;background:#7749ff;color:#fff;font:600 11px/16px system-ui,-apple-system,sans-serif;white-space:nowrap}" +
  ".ring{position:fixed;display:none;width:44px;height:44px;margin:-22px 0 0 -22px;border-radius:50%;place-items:center;background:#9b7cff2e;box-shadow:0 0 0 1.5px #9b7cff73;pointer-events:none}" +
  ".ring.open{display:grid;animation:grow .38s cubic-bezier(.2,.7,.2,1) both}" +
  ".ring i{width:8px;height:8px;border-radius:50%;background:#7749ff;animation:fill .38s cubic-bezier(.2,.7,.2,1) both}" +
  '.marker{position:fixed;right:8px;display:none;justify-content:center;min-width:20px;height:20px;padding:0 6px;border-radius:10px;pointer-events:auto;background:#7749ff;color:#fff;box-shadow:0 1px 3px #1c1a1829;font:600 11px/20px system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums;transition:box-shadow .12s,transform .12s}' +
  ".marker.shown{display:flex}.marker:hover,.marker.hover{transform:scale(1.1)}" +
  ".marker[data-tone=needs]{background:#f59e0b;color:#1c1a18}" +
  ".marker[data-tone=resolved]{background:#fff;color:#8a8494;box-shadow:0 0 0 1px #e8e3ec}" +
  ".marker.hover,.marker.active,.marker:focus-visible{outline:none;box-shadow:0 0 0 2px #fff,0 0 0 4px #7749ff}" +
  '.pin{position:fixed;display:none;align-items:center;justify-content:center;height:22px;min-width:22px;padding:0 5px;border-radius:11px;pointer-events:auto;background:#7749ff;color:#fff;box-shadow:0 1px 3px #1c1a1829;font:700 12px/1 system-ui,-apple-system,"Segoe UI",sans-serif;font-variant-numeric:tabular-nums;transition:box-shadow .12s,border-radius .18s}' +
  ".pin.shown{display:flex}.pin[data-corner=bl]{border-bottom-left-radius:3px}.pin[data-corner=br]{border-bottom-right-radius:3px}.pin[data-corner=tr]{border-top-right-radius:3px}" +
  ".pin[data-tone=needs]{background:#f59e0b;color:#1c1a18}.pin[data-tone=resolved]{background:#8a8494;color:#fff}" +
  ".pin.inside{box-shadow:0 0 0 2px #fff,0 1px 3px #1c1a1829}" +
  ".pin.hover,.pin.active,.pin:focus-visible{outline:none;box-shadow:0 0 0 2px #fff,0 0 0 4px #c4b5fd}" +
  ".pin .dot{position:absolute;top:-2px;right:-2px;width:8px;height:8px;border-radius:50%;background:#7749ff;box-shadow:0 0 0 2px #fff}.pin[data-corner=tr] .dot{right:auto;left:-2px}" +
  '.pin.replying:after{content:"";position:absolute;inset:0;border-radius:inherit;box-shadow:0 0 0 2px #a78bfa;pointer-events:none;animation:ping 1.2s cubic-bezier(0,0,.2,1) infinite}' +
  "@keyframes ping{to{transform:scale(1.7);opacity:0}}" +
  "@keyframes pop{from{opacity:0;transform:scale(.985) translateY(6px)}to{opacity:1;transform:none}}" +
  "@keyframes grow{0%{opacity:0;transform:scale(.2)}25%{opacity:1}to{opacity:1;transform:scale(1)}}" +
  "@keyframes fill{from{transform:scale(.4)}to{transform:scale(2.6)}}" +
  "@media (prefers-reduced-motion:reduce){*{animation-duration:1ms!important;transition-duration:1ms!important}}";
const DOCUMENT_STYLE =
  "::highlight(annotation-tint){background:#9b7cff1f;color:inherit}[data-annotation-tint]{outline:1px solid #9b7cff4d;outline-offset:3px}" +
  "::highlight(annotation){background:#e3d7ff;color:inherit}::highlight(annotation-pending){background:#e3d7ff;color:inherit}[data-annotation-active]{outline:2px solid #9569ec;outline-offset:4px;background-color:#9569ec12;scroll-margin:40px}[data-viktor-holding],[data-viktor-holding] *{user-select:none!important;-webkit-user-select:none!important}" +
  ":root [data-annotation-fading]{outline:2px solid transparent;outline-offset:4px;background-color:transparent;transition:outline-color .6s ease,background-color .6s ease}" +
  "[data-viktor-picking],[data-viktor-picking] *{cursor:crosshair!important;user-select:none!important;-webkit-user-select:none!important}";
const ICON_DISCUSS =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M21 11.5a8.4 8.4 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.4 8.4 0 0 1-3.8-.9L3 21l1.9-5.7a8.4 8.4 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.4 8.4 0 0 1 3.8-.9h.5a8.5 8.5 0 0 1 8 8v.5Z"/></svg>';
const ICON_COPY =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/></svg>';
const VIKTOR_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">';
/** Viktor's own `chat` and `copy` drawings, which a themed layer draws; the dashboard's theme carries the same. */
export const THEMED_ICONS = {
  discuss: `${VIKTOR_SVG}<g data-part="part" data-move="tilt" style="transform-origin:4.0px 20.0px;--vk-r:-6deg"><path d="M7 4.5H17A3 3 0 0 1 20 7.5V13.5A3 3 0 0 1 17 16.5H11L7 19.75V16.5A3 3 0 0 1 4 13.5V7.5A3 3 0 0 1 7 4.5Z"></path></g></svg>`,
  copy: `${VIKTOR_SVG}<g class="vk-still"><path d="M11.0 8.5H18.0A2.5 2.5 0 0 1 20.5 11.0V18.0A2.5 2.5 0 0 1 18.0 20.5H11.0A2.5 2.5 0 0 1 8.5 18.0V11.0A2.5 2.5 0 0 1 11.0 8.5ZM5.5 15.5A2 2 0 0 1 3.5 13.5V5.5A2 2 0 0 1 5.5 3.5H13.5A2 2 0 0 1 15.5 5.5"></path></g><g class="vk-anim" visibility="hidden" aria-hidden="true"><path d="M5.5 15.5A2 2 0 0 1 3.5 13.5V5.5A2 2 0 0 1 5.5 3.5H13.5A2 2 0 0 1 15.5 5.5"></path><g data-part="part" data-move="nudge" style="transform-origin:14.5px 14.5px;--vk-dx:1px;--vk-dy:1px"><path d="M11.0 8.5H18.0A2.5 2.5 0 0 1 20.5 11.0V18.0A2.5 2.5 0 0 1 18.0 20.5H11.0A2.5 2.5 0 0 1 8.5 18.0V11.0A2.5 2.5 0 0 1 11.0 8.5Z"></path></g></g></svg>`,
};

const mix = (color: string, percent: number) =>
  `color-mix(in srgb,${color} ${percent}%,transparent)`;
const schemeCss = (scope: string, s: LayerScheme, theme: LayerTheme) =>
  `${scope}.menu{background:${s.surface};color:${s.text};box-shadow:0 10px 30px #0000002e,0 0 0 1px ${s.border}}` +
  `${scope}.menu .head,${scope}.menu button svg{color:${s.muted}}` +
  `${scope}.menu button:hover,${scope}.menu button:focus-visible{background:${s.hover}}` +
  `${scope}.menu .sep{background:${s.border}}` +
  `${scope}.box{outline-color:${s.accent};background:${mix(s.accent, 5)}}` +
  `${scope}.box.hover{outline-color:${mix(s.accent, 50)};background:none}` +
  `${scope}.box .tag,${scope}.ring i,${scope}.marker{background:${s.accent};color:${s.surface}}` +
  `${scope}.ring{background:${mix(s.accent, 18)};box-shadow:0 0 0 1.5px ${mix(s.accent, 45)}}` +
  `${scope}.marker[data-tone=needs]{background:${theme.warning};color:${theme.light.text}}` +
  `${scope}.marker[data-tone=resolved]{background:${s.surface};color:${s.muted};box-shadow:0 0 0 1px ${s.border}}` +
  `${scope}.marker.hover,${scope}.marker.active,${scope}.marker:focus-visible{box-shadow:0 0 0 2px ${s.surface},0 0 0 4px ${s.accent}}` +
  `${scope}.pin{background:${s.accent};color:${s.surface}}` +
  `${scope}.pin[data-tone=needs]{background:${theme.warning};color:${theme.light.text}}` +
  `${scope}.pin[data-tone=resolved]{background:${s.muted};color:${s.surface}}` +
  `${scope}.pin.inside{box-shadow:0 0 0 2px ${s.surface},0 1px 3px #1c1a1829}` +
  `${scope}.pin.hover,${scope}.pin.active,${scope}.pin:focus-visible{box-shadow:0 0 0 2px ${s.surface},0 0 0 4px ${mix(s.accent, 45)}}` +
  `${scope}.pin .dot{background:${s.accent};box-shadow:0 0 0 2px ${s.surface}}` +
  `${scope}.pin.replying:after{box-shadow:0 0 0 2px ${mix(s.accent, 60)}}`;
const toolbarCss = (s: LayerScheme) =>
  `:host .toolbar,:host .toolbar:after{background:${s.surface}}` +
  `:host .toolbar{color:${s.text};box-shadow:0 6px 20px #0000003d,0 0 0 1px ${s.border}}` +
  `:host .toolbar button:hover,:host .toolbar button:focus-visible{background:${s.hover}}` +
  `:host .toolbar .in{color:${s.muted}}` +
  `.toolbar .sep{width:1px;height:16px;margin:0 2px;background:${s.border}}` +
  ".toolbar .icon{width:28px;padding:0;justify-content:center}";
const documentCss = (s: LayerScheme) =>
  `::highlight(annotation),::highlight(annotation-pending){background:${mix(s.accent, 22)}}` +
  `::highlight(annotation-tint){background:${mix(s.accent, 10)}}` +
  `[data-annotation-tint]{outline-color:${mix(s.accent, 35)}}` +
  `[data-annotation-active]{outline-color:${s.accent};background-color:${mix(s.accent, 7)}}`;

type Index = {
  elements: Element[];
  ids: Map<Element, string>;
  byId: Map<string, Element>;
  quotable: Set<Element>;
};
type Spot = { block: Element; range: Range | null };
type Pending = {
  element: Element;
  range: Range | null;
  dx: number;
  dy: number;
};
type Selected = { range: Range; block: Element; target: AnnotationTarget };
type Hold = {
  x: number;
  y: number;
  armed: boolean;
  pointerId: number;
  source: Element;
  ringTimer: ReturnType<typeof setTimeout>;
  timer: ReturnType<typeof setTimeout>;
};
type Tracked = {
  id: string;
  target: AnnotationTarget;
  quote: string;
  route: string | null;
};
const trackedOf = (id: string, target: AnnotationTarget): Tracked => ({
  id,
  target,
  quote: squash(target.exact),
  route: target.path ? routeKey(target.path) : null,
});
type Marker = {
  item: Tracked;
  tone: "open" | "needs" | "resolved";
  unread: boolean;
  replying: boolean;
  /** Its button in the column; null in pin mode, where one pin stands for a block's markers. */
  view: HTMLButtonElement | null;
};
type PinSpot = {
  rect: DOMRect;
  width: number;
  outside: boolean;
  free: number;
  corner: "bl" | "br" | "tr";
  left: number;
  top: number;
};
type Pin = {
  view: HTMLButtonElement;
  ids: string[];
  /** What the pin shows, so a placement that changes none of it keeps the button. */
  key: string;
  spot: PinSpot | null;
};
type PinFit = {
  key: string;
  band: boolean;
  free: number;
  outside: boolean;
  onTop: boolean;
};

export function startAnnotationLayer(
  options: AnnotationLayerOptions,
): AnnotationLayer {
  let revision = "";
  let canEdit = false;
  let reportMissing = false;
  const removers: (() => void)[] = [];
  const listen = (
    target: EventTarget,
    type: string,
    handler: (event: any) => void,
    capture = false,
  ) => {
    target.addEventListener(type, handler, capture);
    removers.push(() => target.removeEventListener(type, handler, capture));
  };
  const { route } = options;
  const post = (type: string, data: Record<string, unknown> = {}) =>
    options.post({ ...data, type });
  const reducedMotion = () =>
    matchMedia("(prefers-reduced-motion: reduce)").matches;
  const box = (rect: DOMRect) => ({
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height,
  });

  const host = document.createElement("div");
  host.dataset.viktorAnnotationUi = "";
  host.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:2147483647";
  const ui = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = STYLE;
  ui.append(style);

  const text = (element: Element): string => {
    if (element.localName === "img") {
      return element.getAttribute("alt") || "Image";
    }
    const own = normalizeText(element.textContent || "");
    return own || normalizeText(element.getAttribute("aria-label") || "");
  };
  const isCandidate = (element: Element) =>
    element !== host &&
    !(
      element.localName === "svg" &&
      (element.parentElement?.closest("svg") ||
        element.parentElement?.closest(INTERACTIVE))
    );
  const candidateOf = (node: Node | null): Element | null => {
    let element =
      node === null
        ? null
        : node.nodeType === Node.ELEMENT_NODE
          ? (node as Element)
          : node.parentElement;
    element = element?.closest(SELECTOR) ?? null;
    while (element && !isCandidate(element)) {
      element = element.parentElement?.closest(SELECTOR) ?? null;
    }
    return element;
  };

  let index: Index | null = null;
  const getIndex = (): Index => {
    if (index) return index;
    const elements = [...document.body.querySelectorAll(SELECTOR)].filter(
      isCandidate,
    );
    const ids = new Map<Element, string>();
    const byId = new Map<string, Element>();
    const quotable = new Set(elements);
    const seen = new Map<string, number>();
    for (const element of elements) {
      const parent = candidateOf(element.parentElement);
      if (parent) quotable.delete(parent);
      const key = elementKey(element.localName, element.id, text(element));
      const occurrence = seen.get(key) ?? 0;
      seen.set(key, occurrence + 1);
      const id = elementId(key, occurrence);
      ids.set(element, id);
      if (!byId.has(id)) byId.set(id, element);
    }
    index = { elements, ids, byId, quotable };
    return index;
  };
  const idOf = (element: Element) => getIndex().ids.get(element) ?? "";
  const isQuotable = (element: Element) => getIndex().quotable.has(element);
  const quotables = () => {
    const current = getIndex();
    return current.elements.filter(element => current.quotable.has(element));
  };
  const blockOf = (node: Node | null) => {
    let element = candidateOf(node);
    while (element && !isQuotable(element)) {
      element = candidateOf(element.parentElement);
    }
    return element;
  };
  const nameOf = (element: Element) =>
    NAMES[element.localName] ?? element.localName;
  const snippet = (element: Element) => {
    const value =
      normalizeText((element as HTMLElement).innerText || "") || text(element);
    return value.length > 26 ? `${value.slice(0, 25).trimEnd()}…` : value;
  };
  const genericSnippet = (element: Element) =>
    GENERIC.has(element.localName) ? snippet(element) : "";
  const labelOf = (element: Element) => {
    const words = genericSnippet(element);
    return words ? `“${words}”` : nameOf(element);
  };
  const headOf = (element: Element) => {
    const words = genericSnippet(element);
    return words ? `${nameOf(element)} · ${words}` : nameOf(element);
  };
  const elementTarget = (element: Element): AnnotationTarget => ({
    kind: "element",
    element_id: idOf(element),
    exact: text(element).slice(0, MAX_QUOTE),
    prefix: "",
    suffix: "",
    start: 0,
    end: 0,
    revision,
    path: route(),
  });

  const make = <K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    parent: ParentNode = ui,
  ): HTMLElementTagNameMap[K] => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    parent.append(element);
    return element;
  };
  const button = (
    parent: ParentNode,
    icon: string,
    label: string,
    onActivate: () => void,
  ) => {
    const element = make("button", "", parent);
    element.type = "button";
    element.innerHTML = icon;
    element.append(document.createTextNode(label));
    element.addEventListener("click", event => {
      event.stopPropagation();
      onActivate();
    });
    return element;
  };
  const pendingBox = make("div", "box");
  make("span", "tag", pendingBox);
  const hoverBox = make("div", "box hover");
  const pickBox = make("div", "box");
  make("span", "tag", pickBox);
  const ring = make("div", "ring");
  make("i", "", ring);
  const menu = make("div", "surface menu");
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", "Element actions");
  const toolbar = make("div", "surface toolbar");
  toolbar.setAttribute("role", "toolbar");
  toolbar.setAttribute("aria-label", "Text selection actions");
  document.body.append(host);
  const documentStyle = document.createElement("style");
  documentStyle.textContent = DOCUMENT_STYLE;
  document.head.append(documentStyle);
  const fadeStyle = document.createElement("style");
  document.head.append(fadeStyle);

  let theme: LayerTheme | null = null;
  let scheme: "light" | "dark" | "" = "";
  const themeStyle = document.createElement("style");
  const pageScheme = () => {
    for (const element of [document.body, document.documentElement]) {
      const value = lightness(getComputedStyle(element).backgroundColor || "");
      if (value !== null) return value < 0.55 ? "dark" : "light";
    }
    return "light";
  };
  const shade = () => {
    if (!theme) return;
    const next = pageScheme();
    if (next === scheme) return;
    scheme = next;
    host.dataset.viktorScheme = next;
    themeStyle.textContent = documentCss(theme[next]);
  };
  const applyTheme = (value: unknown) => {
    if (theme) return;
    theme = parseTheme(value);
    if (!theme) return;
    const sheet = document.createElement("style");
    sheet.textContent =
      ":host([data-viktor-scheme=dark]){color-scheme:dark}" +
      schemeCss(":host ", theme.light, theme) +
      schemeCss(":host([data-viktor-scheme=dark]) ", theme.dark, theme) +
      toolbarCss(theme.dark);
    ui.append(sheet);
    document.head.append(themeStyle);
    shade();
  };
  const icon = (name: keyof typeof THEMED_ICONS) =>
    theme ? THEMED_ICONS[name] : name === "copy" ? ICON_COPY : ICON_DISCUSS;

  const place = (
    element: HTMLElement,
    x: number,
    y: number,
    above: boolean,
  ) => {
    const bounds = element.getBoundingClientRect();
    element.style.left = `${Math.max(8, Math.min(innerWidth - bounds.width - 8, x))}px`;
    const top =
      above && y - bounds.height - 10 >= 8 ? y - bounds.height - 10 : y + 8;
    element.style.top = `${Math.max(8, Math.min(innerHeight - bounds.height - 8, top))}px`;
  };
  const outline = (
    target: HTMLElement,
    element: Element | null,
    tag?: string,
  ) => {
    if (!element) {
      target.classList.remove("open");
      return;
    }
    const rect = element.getBoundingClientRect();
    Object.assign(target.style, {
      left: `${rect.left}px`,
      top: `${rect.top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    const label = target.querySelector(".tag");
    if (tag !== undefined && label) label.textContent = tag;
    target.classList.add("open");
  };

  let menuOpen = false;
  let hovered: Element | null = null;
  let pending: Pending | null = null;
  let picking = false;
  let pickHovered: Element | null = null;
  let anchored = "";
  const closeSurfaces = () => {
    menu.classList.remove("open");
    toolbar.classList.remove("open");
    if (menuOpen && !pending) outline(pendingBox, null);
    menuOpen = false;
  };
  const clearPending = () => {
    pending = null;
    CSS.highlights?.delete("annotation-pending");
    outline(pendingBox, null);
  };
  const geometry = () => {
    if (!pending || !pending.element.isConnected) return null;
    const rect = (pending.range ?? pending.element).getBoundingClientRect();
    return {
      rect: box(rect),
      point: { x: rect.left + pending.dx, y: rect.top + pending.dy },
    };
  };
  const offer = (
    target: AnnotationTarget,
    element: Element,
    label: string,
    x: number,
    y: number,
    range: Range | null = null,
  ) => {
    const rect = (range ?? element).getBoundingClientRect();
    pending = { element, range, dx: x - rect.left, dy: y - rect.top };
    CSS.highlights?.delete("annotation-pending");
    if (range && CSS.highlights) {
      CSS.highlights.set("annotation-pending", new Highlight(range));
    }
    outline(pendingBox, element, label);
    const where = geometry();
    anchored = JSON.stringify(where);
    return { target, label, ...where };
  };
  const pick = (
    target: AnnotationTarget,
    element: Element,
    label: string,
    x: number,
    y: number,
    range: Range | null = null,
  ) => {
    closeSurfaces();
    post(
      "viktor:annotation:selection",
      offer(target, element, label, x, y, range),
    );
    getSelection()?.removeAllRanges();
  };

  const selectedText = (): Selected | undefined => {
    const selection = getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    const first = blockOf(range.startContainer);
    const last = blockOf(range.endContainer);
    if (!first || !last) return;
    const blocks = quotables();
    const from = blocks.indexOf(first);
    const to = blocks.indexOf(last);
    if (from < 0 || to < from) return;
    const before = range.cloneRange();
    before.selectNodeContents(first);
    before.setEnd(range.startContainer, range.startOffset);
    const through = range.cloneRange();
    through.selectNodeContents(last);
    through.setEnd(range.endContainer, range.endOffset);
    const offset = (value: string) =>
      value.replace(/\s+/gu, " ").trimStart().length;
    const start = offset(before.toString());
    const end =
      blocks.slice(from, to).reduce((sum, b) => sum + text(b).length + 1, 0) +
      offset(through.toString());
    const full = blocks
      .slice(from, to + 1)
      .map(text)
      .join("\n");
    const exact = full.slice(start, end);
    if (!exact.trim() || exact.length > MAX_QUOTE) return;
    const startCodePoints = Array.from(full.slice(0, start)).length;
    return {
      range: range.cloneRange(),
      block: first,
      target: {
        kind: "text",
        element_id: idOf(first),
        end_element_id: idOf(last),
        exact,
        start: startCodePoints,
        end: startCodePoints + Array.from(exact).length,
        prefix: full.slice(Math.max(0, start - CONTEXT), start),
        suffix: full.slice(end, end + CONTEXT),
        revision,
        path: route(),
      },
    };
  };
  const pickText = (selected: Selected) => {
    const rect = selected.range.getBoundingClientRect();
    pick(
      selected.target,
      selected.block,
      nameOf(selected.block),
      rect.left + rect.width / 2,
      rect.bottom,
      selected.range,
    );
  };
  const showSelection = () => {
    if (!canEdit) return;
    const selected = selectedText();
    if (!selected) {
      if (!menuOpen) closeSurfaces();
      return;
    }
    closeSurfaces();
    toolbar.replaceChildren();
    button(toolbar, icon("discuss"), "Discuss", () => pickText(selected));
    make("span", "in", toolbar).textContent = `in ${nameOf(selected.block)}`;
    if (theme) {
      make("span", "sep", toolbar);
      const copy = button(toolbar, icon("copy"), "", () => copyText(selected));
      copy.className = "icon";
      copy.title = "Copy";
      copy.setAttribute("aria-label", "Copy");
    }
    toolbar.classList.add("open");
    const bounds = selected.range.getBoundingClientRect();
    const width = toolbar.getBoundingClientRect().width;
    place(
      toolbar,
      bounds.left + bounds.width / 2 - width / 2,
      bounds.top,
      true,
    );
  };

  const copyText = (selected: Selected) => {
    navigator.clipboard?.writeText(selected.range.toString()).catch(() => {});
    closeSurfaces();
  };
  const openMenu = (
    element: Element,
    x: number,
    y: number,
    selected: Selected | null,
  ) => {
    toolbar.classList.remove("open");
    shade();
    menuOpen = true;
    menu.replaceChildren();
    make("div", "head", menu).textContent = headOf(element);
    const discuss = button(menu, icon("discuss"), "Discuss with Viktor", () =>
      selected
        ? pickText(selected)
        : pick(elementTarget(element), element, labelOf(element), x, y),
    );
    if (selected) {
      make("div", "sep", menu);
      button(menu, icon("copy"), "Copy", () => copyText(selected));
    }
    for (const item of menu.querySelectorAll("button")) {
      item.setAttribute("role", "menuitem");
    }
    menu.classList.add("open");
    place(menu, x, y, false);
    outline(pendingBox, element, labelOf(element));
    discuss.focus({ preventScroll: true });
  };

  let hold: Hold | null = null;
  const swallowClick = (event: Event) => {
    event.preventDefault();
    event.stopPropagation();
  };
  const endHold = (phase: "end" | "cancel" | "blur") => {
    if (!hold) return;
    clearTimeout(hold.ringTimer);
    clearTimeout(hold.timer);
    ring.classList.remove("open");
    document.documentElement.removeAttribute("data-viktor-holding");
    if (hold.armed) {
      post("viktor:annotation:hold", { phase });
      if (phase === "cancel") clearPending();
      addEventListener("click", swallowClick, { capture: true, once: true });
      setTimeout(() => removeEventListener("click", swallowClick, true), 0);
    }
    hold = null;
  };
  const setPicking = (on: boolean) => {
    const next = on && canEdit;
    if (next === picking) return;
    picking = next;
    pickHovered = null;
    outline(pickBox, null);
    if (next) {
      closeSurfaces();
      endHold("cancel");
      getSelection()?.removeAllRanges();
      shade();
      document.documentElement.setAttribute("data-viktor-picking", "");
    } else {
      document.documentElement.removeAttribute("data-viktor-picking");
    }
    placeMarkers();
  };
  const stopPicking = () => {
    setPicking(false);
    post("viktor:annotation:pick", { on: false });
  };
  const sourceOf = (event: Event) =>
    event.target instanceof Element && !event.composedPath().includes(host)
      ? event.target
      : null;
  listen(
    window,
    "click",
    (event: MouseEvent) => {
      if (!picking) return;
      event.preventDefault();
      event.stopPropagation();
      const element = candidateOf(sourceOf(event));
      if (!element) return;
      stopPicking();
      pick(
        elementTarget(element),
        element,
        labelOf(element),
        event.clientX,
        event.clientY,
      );
    },
    true,
  );
  listen(
    window,
    "pointerdown",
    (event: PointerEvent) => {
      if (event.composedPath().includes(host) || picking) {
        event.preventDefault();
        return;
      }
      if (pinMode && markerActive) {
        post("viktor:annotation:marker", { id: markerActive, action: "away" });
      }
      closeSurfaces();
      const source = event.target instanceof Element ? event.target : null;
      if (
        !canEdit ||
        event.button !== 0 ||
        event.pointerType === "touch" ||
        !source ||
        source.closest(INTERACTIVE)
      ) {
        return;
      }
      const element = candidateOf(source);
      if (!element) return;
      const x = event.clientX;
      const y = event.clientY;
      const ringTimer = setTimeout(() => {
        Object.assign(ring.style, { left: `${x}px`, top: `${y}px` });
        ring.classList.add("open");
      }, RING_DELAY_MS);
      const timer = setTimeout(() => {
        if (!hold) return;
        hold.armed = true;
        ring.classList.remove("open");
        getSelection()?.removeAllRanges();
        document.documentElement.setAttribute("data-viktor-holding", "");
        try {
          hold.source.setPointerCapture(hold.pointerId);
        } catch {
          // The pointer may already be gone; the hold still ends on release.
        }
        post("viktor:annotation:hold", {
          phase: "start",
          ...offer(elementTarget(element), element, labelOf(element), x, y),
        });
      }, HOLD_MS);
      hold = {
        x,
        y,
        armed: false,
        pointerId: event.pointerId,
        source,
        ringTimer,
        timer,
      };
    },
    true,
  );
  listen(
    window,
    "pointermove",
    (event: PointerEvent) => {
      if (picking) {
        const element = candidateOf(sourceOf(event));
        if (element !== pickHovered) {
          pickHovered = element;
          outline(pickBox, element, element ? labelOf(element) : undefined);
        }
        return;
      }
      if (!hold) return;
      if (hold.armed && event.buttons === 0) endHold("end");
      else if (
        !hold.armed &&
        Math.hypot(event.clientX - hold.x, event.clientY - hold.y) >
          HOLD_SLOP_PX
      ) {
        endHold("cancel");
      }
    },
    true,
  );
  listen(
    window,
    "pointerup",
    (event: PointerEvent) => {
      if (picking) return;
      const wasArmed = hold?.armed;
      endHold("end");
      if (
        !wasArmed &&
        event.button === 0 &&
        !event.composedPath().includes(host)
      ) {
        showSelection();
      }
    },
    true,
  );
  listen(window, "pointercancel", () => endHold("cancel"), true);
  // A microphone permission prompt takes focus mid-hold: keep the draft and its recording.
  listen(window, "blur", () => endHold(hold?.armed ? "blur" : "cancel"));
  let forwardKeys = false;
  const forward = (event: KeyboardEvent) => {
    const source = event.target instanceof Element ? event.target : null;
    if (
      !forwardKeys ||
      event.defaultPrevented ||
      event.isComposing ||
      event.ctrlKey ||
      event.metaKey ||
      menuOpen ||
      toolbar.classList.contains("open") ||
      hold ||
      picking ||
      source?.closest(EDITABLE) ||
      !isPanelKey(event.key, event.altKey) ||
      (event.key === "Enter" && source?.closest(INTERACTIVE))
    ) {
      return;
    }
    post("viktor:annotation:key", {
      key: event.key,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    });
  };
  listen(document, "keydown", (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      if (picking) stopPicking();
      else if (hold) endHold("cancel");
      else if (menuOpen || toolbar.classList.contains("open")) closeSurfaces();
      else if (pending) {
        clearPending();
        post("viktor:annotation:dismiss");
      } else forward(event);
      return;
    }
    if (event.key === "Tab") {
      closeSurfaces();
      return;
    }
    if (menuOpen && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      const items = [...menu.querySelectorAll("button")];
      const at = items.indexOf(ui.activeElement as HTMLButtonElement);
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(at + step + items.length) % items.length]?.focus();
      return;
    }
    forward(event);
  });
  listen(document, "keyup", (event: KeyboardEvent) => {
    if (
      event.shiftKey &&
      [
        "ArrowLeft",
        "ArrowRight",
        "ArrowUp",
        "ArrowDown",
        "Home",
        "End",
      ].includes(event.key)
    ) {
      showSelection();
    }
  });
  listen(document, "selectionchange", () => {
    if (toolbar.classList.contains("open") && getSelection()?.isCollapsed) {
      closeSurfaces();
    }
  });
  listen(document, "contextmenu", (event: MouseEvent) => {
    if (picking) {
      event.preventDefault();
      return;
    }
    const source = event.target instanceof Element ? event.target : null;
    if (
      !canEdit ||
      !source ||
      event.composedPath().includes(host) ||
      source.closest(EDITABLE)
    ) {
      return;
    }
    const element = candidateOf(source);
    if (!element) return;
    event.preventDefault();
    endHold("cancel");
    const selected = selectedText();
    const onSelection = selected?.range.intersectsNode(source)
      ? selected
      : null;
    const bounds = element.getBoundingClientRect();
    openMenu(
      element,
      event.clientX || bounds.left,
      event.clientY || bounds.top,
      onSelection,
    );
  });

  const positions = (element: Element) => {
    const result: {
      node: Node;
      offset: number;
      end: number;
      space: boolean;
    }[] = [];
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    let whitespace = false;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      let offset = 0;
      for (const character of node.textContent ?? "") {
        if (/\s/u.test(character)) {
          if (result.length && !whitespace) {
            result.push({
              node,
              offset,
              end: offset + character.length,
              space: true,
            });
          }
          whitespace = true;
        } else {
          result.push({
            node,
            offset,
            end: offset + character.length,
            space: false,
          });
          whitespace = false;
        }
        offset += character.length;
      }
    }
    if (result.at(-1)?.space) result.pop();
    return result;
  };
  const locate = (elements: readonly Element[], at: number) => {
    let base = 0;
    for (const element of elements) {
      const length = Array.from(text(element)).length;
      if (at < base + length) return { element, local: at - base };
      base += length + 1;
    }
    return null;
  };
  const rangeFor = (
    elements: readonly Element[],
    start: number,
    end: number,
  ) => {
    const first = locate(elements, start);
    const last = locate(elements, end - 1);
    if (!first || !last) return null;
    const from = positions(first.element)[first.local];
    const to = positions(last.element)[last.local];
    if (!from || !to) return null;
    const range = document.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.end);
    return range;
  };
  const locateTarget = (target: AnnotationTarget): Spot | null => {
    const current = getIndex();
    const first = current.byId.get(target.element_id) ?? null;
    if (target.kind === "element") {
      if (first) return { block: first, range: null };
      if (!normalizeText(target.exact)) return null;
      const matches = current.elements.filter(
        element => text(element).slice(0, MAX_QUOTE) === target.exact,
      );
      return matches.length === 1 ? { block: matches[0], range: null } : null;
    }
    const blocks = quotables();
    const last = target.end_element_id
      ? (current.byId.get(target.end_element_id) ?? null)
      : first;
    if (first && last) {
      const from = blocks.indexOf(first);
      const to = blocks.indexOf(last);
      if (from >= 0 && to >= from) {
        const slice = blocks.slice(from, to + 1);
        const span = quoteSpan(
          slice.map(text),
          target.exact,
          target.start,
          target.end,
        );
        const range = span && rangeFor(slice, span[0], span[1]);
        if (range) return { block: first, range };
      }
    }
    const found = findQuote(
      blocks.map(text),
      target.exact,
      target.prefix,
      target.suffix,
    );
    const range = found && rangeFor(blocks, found.start, found.end);
    const block = found && locate(blocks, found.start)?.element;
    return range && block ? { block, range } : null;
  };
  const holds = (spot: Spot, item: Tracked) =>
    spot.block.isConnected &&
    (spot.range === null || squash(spot.range.toString()) === item.quote);

  let tracked: Tracked[] = [];
  const spots = new Map<string, Spot>();
  const missedAt = new Map<string, number>();
  let spotsStale = true;
  const spotOf = (item: Tracked): Spot | null => {
    const known = spots.get(item.id);
    if (known && (!spotsStale || holds(known, item))) return known;
    spots.delete(item.id);
    const now = Date.now();
    if (now - (missedAt.get(item.id) ?? 0) < MISSING_RETRY_MS) return null;
    const spot = locateTarget(item.target);
    if (spot) {
      spots.set(item.id, spot);
      missedAt.delete(item.id);
    } else {
      missedAt.set(item.id, now);
    }
    return spot;
  };
  const onRoute = () => {
    const here = routeKey(route());
    return tracked.filter(item => item.route === null || item.route === here);
  };

  let markers: Marker[] = [];
  let markerActive: string | null = null;
  let markerHovered: string | null = null;
  let tintRanges: Range[] = [];
  let tintBlocks: Element[] = [];
  const same = (a: readonly unknown[], b: readonly unknown[]) =>
    a.length === b.length && a.every((value, at) => value === b[at]);
  const tint = (ranges: Range[], blocks: Element[]) => {
    if (same(ranges, tintRanges) && same(blocks, tintBlocks)) return;
    for (const block of tintBlocks)
      block.removeAttribute("data-annotation-tint");
    for (const block of blocks) block.setAttribute("data-annotation-tint", "");
    CSS.highlights?.delete("annotation-tint");
    if (ranges.length && CSS.highlights) {
      CSS.highlights.set("annotation-tint", new Highlight(...ranges));
    }
    tintRanges = ranges;
    tintBlocks = blocks;
  };
  let pinMode = false;
  let markerItems: unknown = [];
  const pins = new Map<Element, Pin>();
  const fits = new WeakMap<Element, PinFit>();
  const viewWidth = () => document.documentElement.clientWidth || innerWidth;
  const hits = (x: number, y: number): Element[] =>
    x >= 0 && y >= 0 && x < innerWidth && y < innerHeight
      ? (document.elementsFromPoint?.(x, y) ?? [])
      : [];
  // A hit that is the block, inside it, around it, or only passing over it (fixed or sticky) is not content beside it.
  const besideBlock = (element: Element, block: Element) => {
    if (element === host || element.contains(block) || block.contains(element))
      return false;
    for (
      let node: Element | null = element;
      node && !node.contains(block);
      node = node.parentElement
    ) {
      const { position } = getComputedStyle(node);
      if (position === "fixed" || position === "sticky") return false;
    }
    return true;
  };
  // Whether the band right of the block, as wide as a card beside it, is empty on its rows; null while they are out of view.
  const bandClear = (block: Element, rect: DOMRect, room: number) => {
    const top = Math.max(rect.top + 4, 4);
    const bottom = Math.min(rect.bottom - 4, innerHeight - 4);
    if (bottom < top) return null;
    const right = rect.right + PIN_OUTSET;
    const span = Math.min(room, CARD_SPAN);
    for (const y of [top, (top + bottom) / 2, bottom]) {
      for (const x of [right + 2, right + span / 2, right + span - 2]) {
        if (hits(x, y).some(element => besideBlock(element, block)))
          return false;
      }
    }
    return true;
  };
  type Area = { left: number; right: number; top: number; bottom: number };
  const textIn = (element: Element, area: Area) => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let seen = 0;
    for (
      let node = walker.nextNode();
      node && seen++ < 400;
      node = walker.nextNode()
    ) {
      if (!node.textContent?.trim()) continue;
      range.selectNodeContents(node);
      for (const line of range.getClientRects?.() ?? []) {
        if (
          line.width &&
          line.right > area.left &&
          line.left < area.right &&
          line.bottom > area.top &&
          line.top < area.bottom
        )
          return true;
      }
    }
    return false;
  };
  // Whether a pin over the block's top edge covers no text (a heading's empty end, the ragged end of the block before); null out of view.
  const edgeClear = (block: Element, rect: DOMRect, width: number) => {
    const area = {
      left: rect.right + PIN_OUTSET - width,
      right: rect.right + PIN_OUTSET,
      top: rect.top - PIN_OUTSET - 2 - PIN_H,
      bottom: rect.top - PIN_OUTSET + 2,
    };
    if (area.top < 0 || area.bottom > innerHeight) return null;
    const y = (area.top + area.bottom) / 2;
    const seen = new Set<Element>();
    for (const x of [
      area.left + 2,
      (area.left + area.right) / 2,
      area.right - 2,
    ]) {
      for (const element of hits(x, y)) {
        if (seen.has(element) || element === host || element.contains(block))
          continue;
        seen.add(element);
        if (textIn(element, area)) return false;
      }
    }
    return true;
  };
  const pinWidth = (count: number) => (count >= 10 ? 28 : PIN_H);
  // Outside the top-right corner when the band right of the block takes the pin; else over the top edge of a text block, whose
  // first line fills its corner, or inside the corner. Held within the block's visible rows.
  const pinSpotOf = (block: Element, count: number): PinSpot => {
    const rect = block.getBoundingClientRect();
    const width = pinWidth(count);
    const key = [
      rect.left,
      rect.top + scrollY,
      rect.width,
      rect.height,
      innerWidth,
      innerHeight,
      width,
    ]
      .map(Math.round)
      .join();
    let known = fits.get(block);
    if (!known || known.key !== key) {
      const room = Math.max(0, viewWidth() - rect.right - PIN_OUTSET);
      const band = room > 0 ? bandClear(block, rect, room) : true;
      const free = (band ?? known?.band ?? true) ? room : 0;
      const outside = free >= PIN_GAP + width + PIN_EDGE;
      const text = !outside && TEXT_BLOCKS.has(block.localName);
      const edge = text ? edgeClear(block, rect, width) : true;
      known = {
        key: band === null || edge === null ? "" : key,
        band: band ?? known?.band ?? true,
        free,
        outside,
        onTop: text && (edge ?? known?.onTop ?? true),
      };
      fits.set(block, known);
    }
    const lifted = known.outside || known.onTop;
    const ideal = lifted ? rect.top - PIN_OUTSET - 2 - PIN_H : rect.top;
    const last = lifted
      ? rect.bottom + PIN_OUTSET - PIN_H
      : rect.bottom - PIN_H;
    return {
      rect,
      width,
      outside: known.outside,
      free: known.free,
      corner: known.outside ? "bl" : known.onTop ? "br" : "tr",
      left: known.outside
        ? rect.right + PIN_OUTSET + PIN_GAP
        : known.onTop
          ? rect.right + PIN_OUTSET - width
          : rect.right - width,
      top: Math.max(ideal, Math.min(PIN_EDGE, last)),
    };
  };
  const makePin = (group: Marker[], key: string): Pin => {
    const view = make("button", "pin");
    view.type = "button";
    const needs = group.filter(marker => marker.tone === "needs").length;
    const unread = group.filter(marker => marker.unread).length;
    const replying = group.some(marker => marker.replying);
    view.dataset.tone = needs
      ? "needs"
      : group.every(marker => marker.tone === "resolved")
        ? "resolved"
        : "open";
    view.classList.toggle("replying", replying);
    view.textContent = String(group.length);
    if (unread) make("span", "dot", view);
    view.setAttribute(
      "aria-label",
      `${group.length} ${group.length === 1 ? "discussion" : "discussions"}${
        needs ? `, ${needs} needs you` : ""
      }${unread ? `, ${unread} unread` : ""}${replying ? ", Viktor is replying" : ""}`,
    );
    const primary = (
      group.find(marker => marker.tone === "needs") ??
      group.find(marker => marker.unread) ??
      group[0]
    ).item.id;
    const ids = group.map(marker => marker.item.id);
    const tell = (action: string) => () =>
      post("viktor:annotation:marker", { id: primary, ids, action });
    view.addEventListener("click", event => {
      event.stopPropagation();
      tell("open")();
    });
    view.addEventListener("pointerenter", tell("enter"));
    view.addEventListener("pointerleave", tell("leave"));
    return { view, ids, key, spot: null };
  };
  const clearPins = () => {
    for (const pin of pins.values()) pin.view.remove();
    pins.clear();
  };
  const placePins = (rows: { marker: Marker; spot: Spot | null }[]) => {
    const groups = new Map<Element, Marker[]>();
    for (const { marker, spot } of rows) {
      if (!spot) continue;
      const group = groups.get(spot.block);
      if (group) group.push(marker);
      else groups.set(spot.block, [marker]);
    }
    for (const [block, pin] of pins) {
      if (!groups.has(block)) {
        pin.view.remove();
        pins.delete(block);
      }
    }
    for (const [block, group] of groups) {
      const key = group
        .map(m => `${m.item.id}:${m.tone}:${m.unread}:${m.replying}`)
        .join();
      let pin = pins.get(block);
      if (!pin || pin.key !== key) {
        pin?.view.remove();
        pin = makePin(group, key);
        pins.set(block, pin);
      }
      const spot =
        block.isConnected && !picking ? pinSpotOf(block, group.length) : null;
      const shown =
        !!spot &&
        (spot.rect.width > 0 || spot.rect.height > 0) &&
        spot.rect.bottom + PIN_OUTSET > 0 &&
        spot.rect.top - PIN_OUTSET < innerHeight;
      pin.spot = spot;
      const { view, ids } = pin;
      view.classList.toggle("shown", shown);
      view.classList.toggle(
        "active",
        !!markerActive && ids.includes(markerActive),
      );
      view.classList.toggle(
        "hover",
        !!markerHovered && ids.includes(markerHovered),
      );
      if (!shown || !spot) continue;
      view.dataset.corner = spot.corner;
      view.classList.toggle("inside", !spot.outside);
      Object.assign(view.style, {
        left: `${spot.left}px`,
        top: `${spot.top}px`,
        minWidth: `${spot.width}px`,
      });
    }
  };
  const pinGeometry = () => {
    const viewport = { width: viewWidth(), height: innerHeight };
    const [block, pin] = markerActive
      ? ([...pins.entries()].find(([, entry]) =>
          entry.ids.includes(markerActive ?? ""),
        ) ?? [])
      : [];
    const spot = pin?.spot;
    return {
      viewport,
      open:
        block && pin && spot
          ? {
              id: markerActive,
              ids: pin.ids,
              name: nameOf(block),
              block: box(spot.rect),
              pin: {
                left: spot.left,
                top: spot.top,
                width: spot.width,
                height: PIN_H,
              },
              outside: spot.outside,
              free: Math.round(spot.free),
            }
          : null,
    };
  };
  const placeMarkers = () => {
    const here = routeKey(route());
    const ranges: Range[] = [];
    const blocks: Element[] = [];
    const located = markers.map(marker => {
      const { item } = marker;
      const spot =
        item.route === null || item.route === here ? spotOf(item) : null;
      if (spot && marker.tone !== "resolved") {
        if (spot.range) ranges.push(spot.range);
        else blocks.push(spot.block);
      }
      return { marker, spot };
    });
    tint(ranges, blocks);
    if (pinMode) {
      placePins(located);
      return;
    }
    const rows = located
      .map(({ marker, spot }) => {
        const rect =
          spot && !picking
            ? (spot.range ?? spot.block).getBoundingClientRect()
            : null;
        const top =
          rect &&
          (rect.width || rect.height) &&
          rect.bottom >= 0 &&
          rect.top <= innerHeight
            ? rect.top
            : null;
        return { marker, top };
      })
      .sort((a, b) => (a.top ?? 0) - (b.top ?? 0));
    let floor = Number.NEGATIVE_INFINITY;
    for (const { marker, top } of rows) {
      const { view, item } = marker;
      if (!view) continue;
      view.classList.toggle("shown", top !== null);
      view.classList.toggle("active", item.id === markerActive);
      view.classList.toggle("hover", item.id === markerHovered);
      if (top === null) continue;
      floor = Math.max(top, floor);
      view.style.top = `${Math.max(4, floor)}px`;
      floor += view.getBoundingClientRect().height + MARKER_GAP_PX;
    }
  };
  const setMarkers = (items: unknown) => {
    markerItems = items;
    for (const marker of markers) marker.view?.remove();
    markers = [];
    clearPins();
    shade();
    for (const raw of Array.isArray(items) ? items : []) {
      const target = isRecord(raw) ? parseTarget(raw.target) : null;
      if (!target || typeof raw.id !== "string") continue;
      const id = raw.id;
      const number = asCount(raw.number);
      const tone =
        raw.tone === "needs" || raw.tone === "resolved" ? raw.tone : "open";
      const unread = raw.unread === true;
      const replying = raw.replying === true;
      if (pinMode) {
        markers.push({
          item: trackedOf(id, target),
          tone,
          unread,
          replying,
          view: null,
        });
        continue;
      }
      const view = make("button", "marker");
      view.type = "button";
      view.dataset.tone = tone;
      view.textContent = String(number);
      view.setAttribute("aria-label", `Discussion ${number}`);
      const tell = (action: string) => () =>
        post("viktor:annotation:marker", { id, action });
      view.addEventListener("click", event => {
        event.stopPropagation();
        tell("open")();
      });
      view.addEventListener("pointerenter", tell("enter"));
      view.addEventListener("pointerleave", tell("leave"));
      markers.push({
        item: trackedOf(id, target),
        tone,
        unread,
        replying,
        view,
      });
    }
    placeMarkers();
    if (pinMode) schedule();
  };

  let fading = 0;
  const clearFade = () => {
    fading++;
    CSS.highlights?.delete("annotation-fading");
    for (const element of document.querySelectorAll(
      "[data-annotation-fading]",
    )) {
      element.removeAttribute("data-annotation-fading");
    }
    fadeStyle.textContent = "";
  };
  const fade = () => {
    clearFade();
    const run = fading;
    const blocks = [...document.querySelectorAll("[data-annotation-active]")];
    const highlight = CSS.highlights?.get("annotation");
    clearFocus();
    focusing = null;
    markerActive = null;
    placeMarkers();
    if (reducedMotion()) return;
    for (const block of blocks)
      block.setAttribute("data-annotation-fading", "");
    if (highlight) CSS.highlights.set("annotation-fading", highlight);
    const color = theme ? mix(theme[scheme || "light"].accent, 22) : "#e3d7ff";
    let started = 0;
    const step = (now: number) => {
      if (run !== fading) return;
      started ||= now;
      const left = Math.max(0, 1 - (now - started) / FADE_MS);
      fadeStyle.textContent = `::highlight(annotation-fading){background:${mix(color, Math.round(left * 100))};color:inherit}`;
      if (left > 0) requestAnimationFrame(step);
      else clearFade();
    };
    requestAnimationFrame(step);
  };

  const clearFocus = () => {
    for (const element of document.querySelectorAll(
      "[data-annotation-active]",
    )) {
      element.removeAttribute("data-annotation-active");
    }
    CSS.highlights?.delete("annotation");
  };
  let focusing: {
    target: AnnotationTarget;
    scroll: boolean;
    until: number;
  } | null = null;
  let focusTimer: ReturnType<typeof setTimeout> | undefined;
  const tryFocus = () => {
    clearTimeout(focusTimer);
    if (!focusing) return;
    const { target, scroll, until } = focusing;
    const spot = sameRoute(target.path, route()) ? locateTarget(target) : null;
    if (!spot) {
      if (Date.now() < until) focusTimer = setTimeout(tryFocus, FOCUS_RETRY_MS);
      else focusing = null;
      return;
    }
    focusing = null;
    clearFade();
    shade();
    if (spot.range && CSS.highlights) {
      const highlight = new Highlight(spot.range);
      highlight.priority = 1;
      CSS.highlights.set("annotation", highlight);
    }
    spot.block.setAttribute("data-annotation-active", "");
    const rect = (spot.range ?? spot.block).getBoundingClientRect();
    const behavior = reducedMotion() ? "instant" : "smooth";
    if (scroll && pinMode) {
      // The card follows the view, so only an anchor out of view scrolls: the block's top to a third from the top.
      const top = (spot.range?.getClientRects?.()[0] ?? rect).top;
      if (top < PIN_EDGE + PIN_H + 2 || top + 24 > innerHeight - PIN_EDGE) {
        const block = spot.block as HTMLElement;
        const margin = block.style.scrollMarginTop;
        block.style.scrollMarginTop = `${Math.round(innerHeight / 3)}px`;
        block.scrollIntoView({ block: "start", behavior });
        block.style.scrollMarginTop = margin;
      }
    } else if (scroll && (rect.top < 24 || rect.bottom > innerHeight - 24)) {
      spot.block.scrollIntoView({ block: "center", behavior });
    }
    if (pinMode) schedule();
  };
  const focus = (event: AnnotationEvent) => {
    closeSurfaces();
    clearFocus();
    const target = parseTarget(event.target);
    focusing = null;
    markerActive = target && typeof event.id === "string" ? event.id : null;
    placeMarkers();
    if (pinMode) schedule();
    if (!target) return;
    if (!sameRoute(target.path, route())) {
      const path = safeAppPath(target.path);
      if (path !== null) options.navigate(path);
    }
    focusing = {
      target,
      scroll: event.scroll !== false,
      until: Date.now() + FOCUS_WAIT_MS,
    };
    tryFocus();
  };

  const lostSince = new Map<string, number>();
  let reportedMissing = "";
  let missingTimer: ReturnType<typeof setTimeout> | undefined;
  const noteMissing = (lost: ReadonlySet<string>, changed: boolean) => {
    const now = Date.now();
    for (const id of [...lostSince.keys()]) {
      if (!lost.has(id)) lostSince.delete(id);
    }
    for (const id of lost) if (!lostSince.has(id)) lostSince.set(id, now);
    const { ids, wait } = stillMissing(lostSince, now);
    clearTimeout(missingTimer);
    // After a change, a target is searched again only once `MISSING_RETRY_MS` has passed.
    const next = Math.min(
      wait ?? Number.POSITIVE_INFINITY,
      changed && lost.size ? MISSING_RETRY_MS : Number.POSITIVE_INFINITY,
    );
    if (Number.isFinite(next)) missingTimer = setTimeout(schedule, next);
    const serialized = JSON.stringify(ids);
    if (serialized !== reportedMissing) {
      reportedMissing = serialized;
      post("viktor:annotation:missing", { ids });
    }
  };

  let frame = 0;
  let reported = "";
  let reportedRoute = route();
  const report = () => {
    frame = 0;
    const changed = spotsStale;
    shade();
    const here = route();
    if (here !== reportedRoute) {
      reportedRoute = here;
      if (!focusing) clearFocus();
      if (hovered && !hovered.isConnected) hovered = null;
    }
    if (pending) {
      const where = geometry();
      if (where) {
        const serialized = JSON.stringify(where);
        if (serialized !== anchored) {
          anchored = serialized;
          post("viktor:annotation:anchor", where);
        }
        outline(pendingBox, pending.element);
      }
    }
    outline(hoverBox, hovered);
    if (pickHovered) outline(pickBox, pickHovered);
    const placed: Record<string, number> = {};
    const lost = new Set<string>();
    for (const item of onRoute()) {
      const spot = spotOf(item);
      if (!spot) lost.add(item.id);
      const rect = spot && (spot.range ?? spot.block).getBoundingClientRect();
      if (rect && (rect.width || rect.height)) {
        placed[item.id] = Math.round(rect.top);
      }
    }
    spotsStale = false;
    placeMarkers();
    if (reportMissing) noteMissing(lost, changed);
    const message = pinMode
      ? { positions: placed, geometry: pinGeometry() }
      : { positions: placed };
    const serialized = JSON.stringify(message);
    if (serialized !== reported) {
      reported = serialized;
      post("viktor:annotation:positions", message);
    }
  };
  const schedule = () => {
    if (!frame) frame = requestAnimationFrame(report);
  };
  const changes = new MutationObserver(() => {
    index = null;
    spotsStale = true;
    schedule();
  });
  changes.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  listen(
    document,
    "scroll",
    () => {
      closeSurfaces();
      schedule();
    },
    true,
  );
  listen(window, "resize", () => {
    closeSurfaces();
    schedule();
  });
  listen(window, "popstate", schedule);
  const resizes =
    typeof ResizeObserver === "function" ? new ResizeObserver(schedule) : null;
  resizes?.observe(document.documentElement);

  const receive = (event: AnnotationEvent) => {
    switch (event.type) {
      case ANNOTATION_CONFIGURE: {
        revision = asString(event.revision);
        canEdit = event.canEdit === true && revision !== "";
        if (!canEdit) {
          closeSurfaces();
          clearPending();
          setPicking(false);
        }
        applyTheme(event.theme);
        const offered = offeredFeatures(event.features);
        if (offered) {
          post("viktor:annotation:features", { features: offered });
          reportMissing = offered.includes("missing");
          reportedMissing = "";
          if (offered.includes("pins") !== pinMode) {
            pinMode = !pinMode;
            reported = "";
            setMarkers(markerItems);
          }
          schedule();
        }
        return;
      }
      case "viktor:annotation:focus":
        focus(event);
        return;
      case "viktor:annotation:hover": {
        const id = asString(event.elementId);
        const item = onRoute().find(entry => entry.target.element_id === id);
        hovered = id ? ((item && spotOf(item)?.block) ?? null) : null;
        outline(hoverBox, hovered);
        markerHovered = typeof event.id === "string" ? event.id : null;
        placeMarkers();
        return;
      }
      case "viktor:annotation:pick":
        setPicking(event.on === true);
        return;
      case "viktor:annotation:markers":
        setMarkers(event.items);
        return;
      case "viktor:annotation:keys":
        forwardKeys = event.on === true;
        return;
      case "viktor:annotation:fade":
        fade();
        return;
      case "viktor:annotation:pending":
        if (event.active !== true) clearPending();
        return;
      case "viktor:annotation:track": {
        const items = Array.isArray(event.items) ? event.items : [];
        tracked = items.flatMap(item => {
          const target = isRecord(item) ? parseTarget(item.target) : null;
          return target && typeof item.id === "string"
            ? [trackedOf(item.id, target)]
            : [];
        });
        const ids = new Set(tracked.map(item => item.id));
        for (const id of [...spots.keys()]) if (!ids.has(id)) spots.delete(id);
        missedAt.clear();
        spotsStale = true;
        reported = "";
        schedule();
        return;
      }
      case "viktor:annotation:scroll":
        scrollBy({ top: Number(event.dy) || 0, behavior: "instant" });
        return;
      case "viktor:annotation:release":
        if (hold?.armed) endHold("end");
        return;
    }
  };

  const stop = () => {
    for (const remove of removers) remove();
    changes.disconnect();
    resizes?.disconnect();
    clearTimeout(focusTimer);
    clearTimeout(missingTimer);
    if (frame) cancelAnimationFrame(frame);
    endHold("cancel");
    setPicking(false);
    clearPending();
    clearFocus();
    clearFade();
    tint([], []);
    host.remove();
    documentStyle.remove();
    fadeStyle.remove();
    themeStyle.remove();
  };

  return { receive, stop };
}
