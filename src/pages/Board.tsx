import { useConvexConnectionState, useMutation, useQuery } from "convex/react";
import {
  ArrowUpRight,
  Check,
  CheckCheck,
  ChevronRight,
  CircleHelp,
  Clock3,
  Coffee,
  Focus,
  Radio,
  Search,
  Users,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../../convex/_generated/api";
import type { Doc } from "../../convex/_generated/dataModel";

const states = [
  {
    key: "focus",
    label: "Focusing",
    Icon: Focus,
    hint: "Making room for deep work",
  },
  {
    key: "available",
    label: "Available",
    Icon: Coffee,
    hint: "Happy to help or collaborate",
  },
  {
    key: "blocked",
    label: "Blocked",
    Icon: CircleHelp,
    hint: "Could use a hand",
  },
  { key: "away", label: "Away", Icon: Clock3, hint: "Stepping away for a bit" },
] as const;
type State = (typeof states)[number]["key"];
function ago(time: number, now: number) {
  const minutes = Math.max(0, Math.floor((now - time) / 60000));
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return `${Math.floor(minutes / 1440)}d ago`;
}
function initials(name: string) {
  return name
    .split(/\s+/)
    .slice(0, 2)
    .map(n => n[0])
    .join("")
    .toUpperCase();
}

export function DashboardPage() {
  const data = useQuery(api.board.list);
  const connection = useConvexConnectionState();
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  const rows = data?.rows ?? [];
  const shown = rows.filter(
    r =>
      (filter === "all" || r.state === filter) &&
      `${r.name} ${r.role} ${r.work}`
        .toLowerCase()
        .includes(search.toLowerCase()),
  );
  return (
    <main className="board-page">
      <div className="page-heading">
        <div>
          <div className="eyebrow">
            <span className="live-dot" /> Your team, in the loop
          </div>
          <h1>Good work starts with context.</h1>
          <p>
            A shared view of what’s moving, who’s focused, and where a hand
            would help.
          </p>
        </div>
        <span className="live-label">
          <Radio size={15} />{" "}
          {connection.isWebSocketConnected ? "Live board" : "Reconnecting…"}
        </span>
      </div>
      <div className="mobile-jumps">
        <a href="#my-check-in">
          Your check-in <ArrowUpRight size={16} />
        </a>
        <span>Team updates below</span>
      </div>
      <div className="board-layout">
        <aside className="personal-rail">
          {data ? (
            <Composer mine={data.mine} />
          ) : (
            <div className="composer loading" role="status">
              Loading your check-in…
            </div>
          )}
          <div className="rail-note">
            <Users size={18} />
            <p>
              <strong>Small update. Shared clarity.</strong>
              <br />
              Post your focus, then check in again when things change. Everyone
              sees updates automatically.
            </p>
          </div>
        </aside>
        <section className="team-panel" aria-label="Team updates">
          <div className="team-heading">
            <div>
              <h2>
                The team <span className="count">{rows.length}</span>
              </h2>
              <p>One update per person. Always the latest.</p>
            </div>
          </div>
          <div className="pulse-strip" role="group" aria-label="Status summary">
            {states.map(s => (
              <button
                key={s.key}
                aria-pressed={filter === s.key}
                className={`pulse-item ${filter === s.key ? "selected" : ""}`}
                onClick={() => setFilter(filter === s.key ? "all" : s.key)}
              >
                <span className={`state-dot ${s.key}`} />
                <span>{s.label}</span>
                <strong>{rows.filter(r => r.state === s.key).length}</strong>
              </button>
            ))}
          </div>
          <div className="roster-toolbar">
            <button
              className={`all-filter ${filter === "all" ? "active" : ""}`}
              onClick={() => {
                setFilter("all");
                setSearch("");
              }}
            >
              Everyone <span>{rows.length}</span>
            </button>
            <label className="search-box">
              <Search size={16} />
              <input
                aria-label="Search team updates"
                placeholder="Find a teammate or update"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
              {search && (
                <button aria-label="Clear search" onClick={() => setSearch("")}>
                  <X size={14} />
                </button>
              )}
            </label>
          </div>
          {!data ? (
            <div className="empty-board" role="status">
              <Radio size={28} />
              <h3>Connecting to your team…</h3>
            </div>
          ) : rows.length === 0 ? (
            <div className="empty-board">
              <div className="empty-symbol">
                <Users size={30} />
              </div>
              <h3>A clear board. A fresh start.</h3>
              <p>
                Be the first to share what you’re working on.
                <br />
                Your team’s check-ins will appear right here.
              </p>
              <span className="empty-cue">
                Start with your update <ChevronRight size={15} />
              </span>
            </div>
          ) : shown.length === 0 ? (
            <div className="empty-board">
              <Search size={28} />
              <h3>No matching updates</h3>
              <p>Try another name, keyword, or status.</p>
              <button
                className="text-action"
                onClick={() => {
                  setFilter("all");
                  setSearch("");
                }}
              >
                Show everyone
              </button>
            </div>
          ) : (
            <div className="roster">
              {shown.map(r => (
                <StatusRow
                  key={r._id}
                  row={r}
                  own={r._id === data.mine?._id}
                  now={now}
                />
              ))}
            </div>
          )}
          <div className="board-bottom">
            <span className="live-dot" />{" "}
            {connection.isWebSocketConnected
              ? "Updates sync automatically"
              : "Connection lost. Reconnecting…"}{" "}
            <span className="bottom-right">Visible to your workspace</span>
          </div>
        </section>
      </div>
    </main>
  );
}

function StatusRow({
  row,
  own,
  now,
}: {
  row: Doc<"statuses">;
  own: boolean;
  now: number;
}) {
  const s = states.find(s => s.key === row.state)!;
  const stale = now - row.updatedAt > 86400000;
  return (
    <article className="status-row" data-testid="status-row">
      <div className="avatar">{initials(row.name)}</div>
      <div className="status-content">
        <div className="person-line">
          <h3>{row.name}</h3>
          {own && <span className="you-label">You</span>}
          <span className={`state-badge ${row.state}`}>
            <s.Icon size={13} />
            {s.label}
          </span>
        </div>
        {row.role && <div className="person-role">{row.role}</div>}
        <p className="work-text">{row.work}</p>
        <div className="timestamp">
          <Clock3 size={12} />
          <time
            dateTime={new Date(row.updatedAt).toISOString()}
            title={new Date(row.updatedAt).toLocaleString()}
          >
            {ago(row.updatedAt, now)}
          </time>
          {stale && <span className="stale-label">May need a refresh</span>}
        </div>
      </div>
    </article>
  );
}

function Composer({ mine }: { mine: Doc<"statuses"> | null }) {
  const user = useQuery(api.auth.currentUser);
  const save = useMutation(api.board.save),
    refresh = useMutation(api.board.refresh),
    remove = useMutation(api.board.remove);
  const [name, setName] = useState(mine?.name ?? "");
  const [role, setRole] = useState(mine?.role ?? "");
  const [work, setWork] = useState(mine?.work ?? "");
  const [state, setState] = useState<State>(mine?.state ?? "focus");
  const [busy, setBusy] = useState(false),
    [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!name && !mine && user?.name) setName(user.name);
  }, [user?.name]);
  const dirty =
    !mine ||
    name !== mine.name ||
    role !== mine.role ||
    work !== mine.work ||
    state !== mine.state;
  const perform = async (action: () => Promise<unknown>, message: string) => {
    setBusy(true);
    setError("");
    try {
      await action();
      toast.success(message);
      setConfirm(false);
    } catch {
      setError(
        "Your update wasn’t saved. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <section id="my-check-in" className="composer" aria-label="Your update">
      <div className="composer-heading">
        <span className="composer-icon">
          <ArrowUpRight size={20} />
        </span>
        <div>
          <h2>Your check-in</h2>
          <p>A quick note goes a long way.</p>
        </div>
      </div>
      <form
        onSubmit={e => {
          e.preventDefault();
          void perform(
            () => save({ name, role, work, state }),
            "Your update is on the board.",
          );
        }}
      >
        <details className="profile-details" open={!mine}>
          <summary>
            <span>{mine ? name : "Introduce yourself"}</span>
            <span>{mine ? "Edit profile" : "Name & team"}</span>
          </summary>
          <div className="profile-fields">
            <div>
              <label htmlFor="display-name">Your name</label>
              <input
                id="display-name"
                required
                maxLength={60}
                value={name}
                placeholder="How your team knows you"
                onChange={e => setName(e.target.value)}
              />
            </div>
            <div>
              <label htmlFor="role">
                Role or team <span>(optional)</span>
              </label>
              <input
                id="role"
                maxLength={80}
                value={role}
                placeholder="e.g. Design · Product"
                onChange={e => setRole(e.target.value)}
              />
            </div>
          </div>
        </details>
        <fieldset>
          <legend>How’s it going?</legend>
          <div className="status-picker">
            {states.map(s => (
              <button
                key={s.key}
                type="button"
                aria-pressed={state === s.key}
                onClick={() => setState(s.key)}
                className={state === s.key ? "chosen" : ""}
              >
                <s.Icon size={16} />
                {s.label}
                {state === s.key && <Check size={13} />}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="work-label" htmlFor="work">
          What are you working on?
        </label>
        <textarea
          id="work"
          required
          maxLength={280}
          rows={4}
          value={work}
          placeholder="The one thing your team should know…"
          onChange={e => setWork(e.target.value)}
        />
        <div className="character-count">{work.length}/280</div>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <button
          className="publish-button"
          disabled={busy || !name.trim() || !work.trim()}
          type="submit"
        >
          {busy
            ? "Saving…"
            : mine
              ? "Update my status"
              : "Post my first update"}
          <ArrowUpRight size={17} />
        </button>
        {mine && (
          <button
            className="refresh-button"
            type="button"
            disabled={busy || dirty}
            title={
              dirty
                ? "Save your changes first"
                : "Confirm your current update is still accurate"
            }
            onClick={() =>
              void perform(
                () => refresh(),
                "Checked in. Your update is still current.",
              )
            }
          >
            <CheckCheck size={17} />
            Still working on this
          </button>
        )}
        <p className="composer-caption">
          {mine
            ? "One click to check in again. No rewrite needed."
            : "Your update is shared with your workspace."}
        </p>
      </form>
      {mine && (
        <div className="remove-area">
          {confirm ? (
            <>
              <p>Remove your update from the board?</p>
              <button
                disabled={busy}
                onClick={() =>
                  void perform(() => remove(), "Your update was removed.")
                }
              >
                Remove update
              </button>
              <button onClick={() => setConfirm(false)}>Cancel</button>
            </>
          ) : (
            <button className="remove-link" onClick={() => setConfirm(true)}>
              Remove my update
            </button>
          )}
        </div>
      )}
    </section>
  );
}
