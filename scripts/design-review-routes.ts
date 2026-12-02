// Pure helpers for design-review.ts, kept apart so tests can import them
// without starting a review.

/**
 * Did the page land on the route asked for? Same pathname, and every query
 * param the route names is still there with its value (the app may add more,
 * e.g. an opened record). Comparing pathnames alone let `/dashboard?view=deals`
 * pass while the app had bounced to the board.
 */
export function landedOnRoute(route: string, landedUrl: string): boolean {
  const want = new URL(route, "http://review.local");
  const got = new URL(landedUrl, "http://review.local");
  if (want.pathname !== got.pathname) return false;
  for (const [key, value] of want.searchParams) {
    if (got.searchParams.get(key) !== value) return false;
  }
  return true;
}
