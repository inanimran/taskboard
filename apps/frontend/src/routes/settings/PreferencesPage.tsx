import { AppearanceSection } from "../../components/settings/AppearanceSection";
import { DefaultBoardSection } from "../../components/settings/DefaultBoardSection";
import { ProfileSection } from "../../components/settings/ProfileSection";
import { useOptionalWorkspace } from "../../lib/workspace";

export function PreferencesPage() {
  const workspace = useOptionalWorkspace();
  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
          Preferences
        </h1>
        <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
          Personal to your account. Doesn’t change anyone else’s view.
        </p>
      </div>
      <ProfileSection />
      <AppearanceSection />
      {workspace && <DefaultBoardSection />}
    </div>
  );
}
