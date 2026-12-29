import { errorMessage } from "../../api/client";
import { useBoards, useMe, useSettings, useUpdateSettings } from "../../api/hooks";
import { activeWorkspaces } from "../../lib/places";
import { activeDefaultBoard, boardOptionsForDefault } from "../../lib/preferencesLogic";
import { useWorkspace } from "../../lib/workspace";
import { Select, Spinner, useToast } from "../../ui";
import { CARD_SUBTITLE_CLASS, CARD_TITLE_CLASS } from "./formStyles";

export function DefaultBoardSection() {
  const { name } = useWorkspace();
  const { data: me } = useMe();
  const several = activeWorkspaces(me?.workspaces).length > 1;
  const { data: settings, isLoading } = useSettings();
  const { data: boards = [] } = useBoards();
  const updateSettings = useUpdateSettings();
  const { toast } = useToast();

  const options = boardOptionsForDefault(boards);
  const value = activeDefaultBoard(settings?.personal.defaultBoardId, boards);

  const choose = async (boardId: string) => {
    if (!boardId || boardId === value) return;
    try {
      await updateSettings.mutateAsync({ personal: { defaultBoardId: boardId } });
    } catch (err) {
      toast({
        title: "Could not change the default board",
        description: errorMessage(err, "Failed to save settings."),
        variant: "danger",
      });
    }
  };

  return (
    <section className="rounded-[var(--radius-lg)] border border-border bg-surface p-4">
      <div className="flex flex-col gap-2 pointer-coarse:gap-3 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          <h2 className={CARD_TITLE_CLASS}>Default board</h2>
          <p className={CARD_SUBTITLE_CLASS}>
            Where quick-add tasks go{several && ` in ${name}`} when you don’t pick a board.
          </p>
        </div>
        <div className="w-full sm:w-44 sm:shrink-0 pointer-coarse:w-full">
          {isLoading || !settings ? (
            <div className="flex items-center gap-2 text-xs text-ink-secondary">
              <Spinner size="sm" />
              <span>Loading…</span>
            </div>
          ) : (
            <Select
              aria-label="Default board"
              value={value}
              onValueChange={(next) => void choose(next)}
              options={options}
              placeholder={options.length ? "Select…" : "No active boards"}
              disabled={options.length === 0 || updateSettings.isPending}
            />
          )}
        </div>
      </div>
    </section>
  );
}
