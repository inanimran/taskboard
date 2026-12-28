import { ArchivedBoardsSection } from "../../components/settings/ArchivedBoardsSection";
import { NewBoardsSection } from "../../components/settings/NewBoardsSection";
import { SharedTimezoneSection } from "../../components/settings/SharedTimezoneSection";

export function GeneralPage() {
  return (
    <div className="space-y-4 pb-6">
      <div>
        <h1 className="text-xl font-semibold tracking-tight text-ink pointer-coarse:text-[length:var(--tb-text-title)] pointer-coarse:leading-7">
          General
        </h1>
        <p className="mt-0.5 text-xs text-ink-secondary pointer-coarse:mt-1.5 pointer-coarse:text-[length:var(--tb-text-secondary)] pointer-coarse:leading-5">
          Shared settings for everyone on this server.
        </p>
      </div>
      <SharedTimezoneSection />
      <NewBoardsSection />
      <ArchivedBoardsSection />
    </div>
  );
}
