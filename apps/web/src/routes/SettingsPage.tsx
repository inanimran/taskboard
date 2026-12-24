import { useState } from "react";
import { useTopBar } from "../components/AppShell";
import { AppearanceSection } from "../components/settings/AppearanceSection";
import { ArchivedBoardsSection } from "../components/settings/ArchivedBoardsSection";
import { McpSection } from "../components/settings/McpSection";
import { NewBoardsSection } from "../components/settings/NewBoardsSection";
import { PasswordSection } from "../components/settings/PasswordSection";
import { ProfileSection } from "../components/settings/ProfileSection";
import { SessionSection } from "../components/settings/SessionSection";
import { type CreatedToken, TokensSection } from "../components/settings/TokensSection";
import { UsernameSection } from "../components/settings/UsernameSection";

export function SettingsPage() {
  useTopBar("Settings");
  const [createdToken, setCreatedToken] = useState<CreatedToken | null>(null);

  return (
    <div className="mx-auto max-w-xl space-y-6 pb-8">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
          Settings
        </h1>
        <p className="mt-0.5 text-sm text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-body)] pointer-coarse:leading-5">
          Date and time, username, password, appearance, new boards, API tokens and agent access.
        </p>
      </div>

      <ProfileSection />
      <UsernameSection />
      <PasswordSection />
      <AppearanceSection />
      <NewBoardsSection />
      <TokensSection
        createdToken={createdToken}
        onCreated={setCreatedToken}
        onDismiss={() => setCreatedToken(null)}
      />
      <ArchivedBoardsSection />
      <McpSection token={createdToken?.token ?? null} />
      <SessionSection />
    </div>
  );
}
