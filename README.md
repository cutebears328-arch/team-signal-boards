# Team Signal

Live team status board where each person posts what they are working on, sets their state (`Focusing`, `Available`, `Blocked`, `Away`), and checks in again in one click.

Live deployment: https://team-signal-board-cute-bears-s-team.viktor.space

## Features
- Real-time shared board synced via Convex
- One current 280-character update per person with one-click re-check-in
- Search and status filters (`Focusing`, `Available`, `Blocked`, `Away`)
- Workspace-only Viktor sign-in, responsive light and dark UI

## Development

```bash
bun install --frozen-lockfile
bun run check
bun run test:viktor-spaces-access
```

Copy `.env.example` to `.env.local` and set your Convex and Viktor Spaces environment variables before running `bun run dev`.
