import { ArchivedBoardsSection } from "../../components/settings/ArchivedBoardsSection";
import { NewBoardsSection } from "../../components/settings/NewBoardsSection";
import { PageHeading } from "../../components/settings/PageHeading";
import { SharedTimezoneSection } from "../../components/settings/SharedTimezoneSection";
import { OwnershipSection } from "../../components/settings/workspaces/OwnershipSection";
import { WorkspaceSection } from "../../components/settings/workspaces/WorkspaceSection";
import { useWorkspace } from "../../lib/workspace";

export function GeneralPage() {
  const { name } = useWorkspace();
  return (
    <div className="space-y-4 pb-6">
      <PageHeading title="General">
        <p className="break-words">Shared settings for {name}.</p>
      </PageHeading>
      <WorkspaceSection />
      <SharedTimezoneSection />
      <NewBoardsSection />
      <ArchivedBoardsSection />
      <OwnershipSection />
    </div>
  );
}
