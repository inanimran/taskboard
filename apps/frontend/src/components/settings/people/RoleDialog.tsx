import type { ReactNode } from "react";
import type { PersonLike } from "../../../lib/peopleLogic";
import { useToast } from "../../../ui";
import { ConfirmDialog } from "../ConfirmDialog";

/** Makes somebody an admin or takes that back, in the workspace or on the server. */
export function RoleDialog({
  person,
  where = "",
  adminText,
  memberText,
  save,
  onClose,
}: {
  person: Pick<PersonLike, "id" | "username" | "role"> | null;
  /** "server" where the role is the one on the server. */
  where?: "" | "server";
  /** What an admin can do. */
  adminText: ReactNode;
  /** What somebody loses who is no longer one. */
  memberText: ReactNode;
  save: (id: string, role: "admin" | "member") => Promise<unknown>;
  onClose: () => void;
}) {
  const { toast } = useToast();
  const toAdmin = person?.role !== "admin";
  const role = toAdmin ? "admin" : "member";
  const name = where ? `${where} ${role}` : role;
  const article = name.startsWith("a") ? "an" : "a";
  return (
    <ConfirmDialog
      open={person !== null}
      title={`Make ${person?.username} ${article} ${name}?`}
      description={toAdmin ? adminText : memberText}
      confirmLabel={`Make ${name}`}
      failure="Could not change the role."
      onClose={onClose}
      onConfirm={async () => {
        if (!person) return;
        await save(person.id, role);
        toast({ title: `${person.username} is now ${article} ${name}` });
        onClose();
      }}
    />
  );
}
