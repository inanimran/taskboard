import type { NewPropertyInput, PropertyType } from "@taskboard/client";
import { BOARD_PROPERTIES_MAX, PROPERTY_NAME_MAX } from "@taskboard/core/browser";
import { type LucideIcon, Plus, SlidersHorizontal } from "lucide-react";
import { type FormEvent, type RefObject, useRef, useState } from "react";
import { errorMessage } from "../../../api/client";
import { PROPERTY_TYPE_OPTIONS, useCreateProperty } from "../../../api/hooks/properties";
import { useTypedText } from "../../../lib/unsavedTexts";
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Input,
  Kbd,
  Popover,
  PopoverAnchor,
  PopoverContent,
  Select,
  useToast,
} from "../../../ui";
import { PropertiesDialog } from "../../board/PropertiesDialog";
import { nextOptionColor } from "../../board/TaskMeta";
import { FIELD_ADD_ROW_CLS } from "./Chip";

export type AddableField = {
  key: string;
  label: string;
  icon: LucideIcon;
  /** The key that opens it without this menu. */
  shortcut?: string;
  onSelect: () => void;
};

/** The last chip: everything the task has no value for yet, and new properties for the board. */
export function AddChip({
  boardId,
  fields,
  propertyCount,
  canAttach,
  buttonRef,
}: {
  boardId: string;
  fields: AddableField[];
  propertyCount: number;
  /** Whether attaching a file is one of `fields`. */
  canAttach: boolean;
  buttonRef: RefObject<HTMLButtonElement | null>;
}) {
  const [creating, setCreating] = useState(false);
  const [managerOpen, setManagerOpen] = useState(false);
  const [managerMounted, setManagerMounted] = useState(false);
  // Whatever was picked takes the focus itself; closing the menu must not take it back.
  const pickedRef = useRef(false);

  const pick = (action: () => void) => () => {
    pickedRef.current = true;
    action();
  };
  const openManager = () => {
    setCreating(false);
    setManagerMounted(true);
    setManagerOpen(true);
  };

  return (
    <>
      <Popover open={creating} onOpenChange={setCreating}>
        <PopoverAnchor virtualRef={buttonRef as RefObject<HTMLButtonElement>} />
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <button
              ref={buttonRef}
              type="button"
              aria-label={canAttach ? "Add property or file" : "Add a property"}
              className={FIELD_ADD_ROW_CLS}
            >
              <Plus className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>Add</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-48"
            onCloseAutoFocus={(event) => {
              if (pickedRef.current) event.preventDefault();
              pickedRef.current = false;
            }}
          >
            {fields.map(({ key, label, icon: Icon, shortcut, onSelect }) => (
              <DropdownMenuItem key={key} onSelect={pick(onSelect)}>
                <Icon className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                <span className="min-w-0 flex-1 truncate">{label}</span>
                {shortcut && <Kbd variant="plain">{shortcut}</Kbd>}
              </DropdownMenuItem>
            ))}
            {fields.length > 0 && <DropdownMenuSeparator />}
            {propertyCount < BOARD_PROPERTIES_MAX && (
              <DropdownMenuItem onSelect={pick(() => setCreating(true))}>
                <Plus className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                <span>New property</span>
              </DropdownMenuItem>
            )}
            {propertyCount > 0 && (
              <DropdownMenuItem onSelect={pick(openManager)}>
                <SlidersHorizontal className="h-3.5 w-3.5 shrink-0 text-ink-muted" aria-hidden="true" />
                <span>Manage properties</span>
              </DropdownMenuItem>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
        <PopoverContent
          align="start"
          className="w-64 p-3"
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            if (document.activeElement === document.body) buttonRef.current?.focus({ preventScroll: true });
          }}
        >
          <NewPropertyForm boardId={boardId} onCreated={() => setCreating(false)} />
        </PopoverContent>
      </Popover>
      {managerMounted && (
        <PropertiesDialog boardId={boardId} open={managerOpen} onOpenChange={setManagerOpen} />
      )}
    </>
  );
}

function NewPropertyForm({ boardId, onCreated }: { boardId: string; onCreated: () => void }) {
  const [name, setName] = useState("");
  const [type, setType] = useState<PropertyType>("text");
  const [options, setOptions] = useState("");
  useTypedText("New property", [name, options].filter((part) => part.trim()).join(": "));
  const create = useCreateProperty();
  const { toast } = useToast();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const text = name.trim();
    if (!text || create.isPending) return;
    const input: NewPropertyInput = { name: text, type, showInList: true };
    if (type === "select" || type === "multi_select") {
      const parsed = options
        .split(",")
        .map((part) => part.trim())
        .filter(Boolean);
      if (parsed.length) {
        const created: { name: string; color: string }[] = [];
        input.options = parsed.map((optionName) => {
          const option = { name: optionName, color: nextOptionColor(created) };
          created.push(option);
          return option;
        });
      }
    }
    try {
      await create.mutateAsync({ boardId, input });
      onCreated();
    } catch (err) {
      toast({
        title: "Could not add the property",
        description: errorMessage(err, "Failed to create the property."),
        variant: "danger",
        group: {
          key: "failed:property-option",
          title: (count) => `Could not add ${count} properties`,
        },
      });
    }
  };

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-2">
      <Input
        value={name}
        onChange={(event) => setName(event.target.value)}
        placeholder="Property name"
        aria-label="Property name"
        maxLength={PROPERTY_NAME_MAX}
        autoFocus
      />
      <Select
        value={type}
        onValueChange={(value) => setType(value as PropertyType)}
        options={PROPERTY_TYPE_OPTIONS}
        aria-label="Property type"
      />
      {(type === "select" || type === "multi_select") && (
        <Input
          value={options}
          onChange={(event) => setOptions(event.target.value)}
          placeholder="Options (comma-separated)"
          aria-label="Options (comma-separated)"
        />
      )}
      <div className="flex justify-end pt-1">
        <Button size="sm" variant="primary" type="submit" loading={create.isPending} disabled={!name.trim()}>
          Create
        </Button>
      </div>
    </form>
  );
}
