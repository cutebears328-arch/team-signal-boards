import { Navigate } from "react-router";

export { DashboardPage } from "./Board";
export { LoginPage } from "./LoginPage";
export { SettingsPage } from "./SettingsPage";
export { SignupPage } from "./SignupPage";
export function LandingPage() {
  return <Navigate to="/dashboard" replace />;
}
