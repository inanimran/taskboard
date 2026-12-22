import { useTopBar } from "../components/AppShell";
import { AppearanceSection } from "../components/settings/AppearanceSection";
import { ArchivedBoardsSection } from "../components/settings/ArchivedBoardsSection";
import { McpSection } from "../components/settings/McpSection";
import { PasswordSection } from "../components/settings/PasswordSection";
import { ProfileSection } from "../components/settings/ProfileSection";
import { SessionSection } from "../components/settings/SessionSection";
import { TokensSection } from "../components/settings/TokensSection";

export function SettingsPage() {
  useTopBar("Settings");

  return (
    <div className="mx-auto max-w-xl space-y-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink">Settings</h1>
        <p className="mt-0.5 text-sm text-ink-secondary">
          Date and time, password, appearance, API tokens and agent access.
        </p>
      </div>

      <ProfileSection />
      <PasswordSection />
      <AppearanceSection />
      <TokensSection />
      <ArchivedBoardsSection />
      <McpSection />
      <SessionSection />
    </div>
  );
}
