import { useAuthActions } from "@convex-dev/auth/react";
import { LogOut, Radio, Settings } from "lucide-react";
import { Link, NavLink, Outlet } from "react-router";

export function AppLayout() {
  const { signOut } = useAuthActions();
  return (
    <div className="app-shell">
      <header className="topbar">
        <Link to="/dashboard" className="wordmark">
          <span className="brand-icon">
            <Radio size={20} />
          </span>
          Team Signal
        </Link>
        <NavLink to="/dashboard" className="board-nav">
          Team board
        </NavLink>
        <div className="top-actions">
          <span className="workspace-tag">Shared workspace</span>
          <Link to="/settings" className="icon-button" aria-label="Settings">
            <Settings size={18} />
          </Link>
          <button
            className="icon-button"
            onClick={() => void signOut()}
            aria-label="Sign out"
          >
            <LogOut size={18} />
          </button>
        </div>
      </header>
      <Outlet />
      <footer className="app-footer">
        <Radio size={14} /> A little context. A more connected team.
      </footer>
    </div>
  );
}
