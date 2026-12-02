# Team Signal design

## Product and content structure
An internal, frequently operated app for teammates. One screen: orient with
the team summary → publish your own update in a compact left rail → scan
the live roster on the right. Settings remains a secondary account route.
No fake teammates or seeded activity; a new board explains its empty state.

## Direction
Mood: focused, approachable, quietly energetic.
Candidates: technical dark dispatch / soft green team room / dense neutral table.
Selected: soft green team room, with a precise row-based work surface.
The signature is the split personal check-in / shared pulse composition:
an evergreen composer, open roster rows and a compact distribution strip.
No ornamental photography: people's actual status is the content.

## References and extraction
- Notion: information architecture and density; 14px body, 24px internal gaps,
  background-shift separation, 12px borderless surfaces.
- Linear: scanning and craft; 13px secondary labels, 4px grid, 44px controls,
  consistent 160ms state transitions, one-line metadata.
- Deliberate deviation: evergreen personal rail beside a low-chrome roster,
  rather than a sidebar and interchangeable card grid.

## Tokens
Geist throughout, Geist Mono for counts and timestamps. Scale 12/14/16/20/32px.
Body 14px/1.5, title 32px/1.1 at 600 with -0.04em tracking.
4px spacing, 32px desktop main gap, 24px section gap, 8/16px radius family.
Value first, then saturation contrast: cool green-gray neutral fields,
deep evergreen primary action. Semantic amber for blocked, blue for available,
muted slate for away. All colors live in index.css.
Rounded surfaces have fill separation, never visible border strokes.
Light/dark are distinct palettes. Focus rings visible; 44px hit targets.
Voice: direct, kind, useful. No invented activity and no quantified claims.

## Review log
Round 1: responsive review clean at four viewports in both themes, grayscale
hierarchy preserved. Weakest dimensions: mobile IA hid team updates below a
long form; profile density repeated fields after posting. Fix: mobile roster
first with a check-in jump link, collapsible identity fields after first post.
Settings gained a quiet filled account surface aligned with the board.
Geist is intentionally retained for an operational app, not a default display
choice. Rounded filled surfaces have no visible strokes.
Round 2: inspected updated mobile/desktop working screenshots and empty-state
contact sheet. Mobile now reveals shared work first, check-in remains one tap
away, repeat profile fields are collapsed, and settings belongs to the same
surface family. No blocking contrast, overflow or serious accessibility issues.
Production smoke test passed: Viktor sign-in, post, persisted reload, one-click
refresh, and removal. Temporary automation status was removed.
