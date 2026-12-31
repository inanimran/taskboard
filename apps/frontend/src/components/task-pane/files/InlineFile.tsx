import { useQuery } from "@tanstack/react-query";
import type { TaskFile } from "@taskboard/client";
import { cleanFileName } from "@taskboard/core/browser";
import { Ban, Download, Paperclip } from "lucide-react";
import { type CSSProperties, createContext, useContext, useState } from "react";
import { isApiError } from "../../../api/client";
import { useMe } from "../../../api/hooks";
import type { WorkspaceScope } from "../../../api/scope";
import { atMost } from "../../../lib/atMost";
import { cn } from "../../../lib/cn";
import { downloadUrl, previewUrl, sizeText, typeText } from "../../../lib/files";
import { useScope } from "../../../lib/workspace";
import { openImage } from "./imageView";
import { iconOf } from "./UploadRow";

/** The files a text names, as they came with it, and all images of the task to step through. */
export type TextFiles = { files: readonly TaskFile[]; images: readonly TaskFile[] };
export const TextFilesContext = createContext<TextFiles>({ files: [], images: [] });

/** A text can name many files that did not come with it, such as a draft with links from elsewhere. */
const inTurn = atMost(4);

/**
 * What the server says about a file that did not come with the text; null when it is gone. One of another
 * workspace counts as gone, also for somebody who is in both: to everybody else here it would be.
 */
async function lookUp(id: string, { id: workspaceId, api }: WorkspaceScope): Promise<TaskFile | null> {
  try {
    const file = await inTurn(() => api.files.info(id));
    return file.workspaceId === workspaceId ? file : null;
  } catch (error) {
    if (isApiError(error) && error.status === 404) return null;
    throw error;
  }
}

const FOUND_MS = 5 * 60_000;
const MISSING_MS = 30_000;

function useFile(id: string, isAsked: boolean) {
  const { files } = useContext(TextFilesContext);
  const scope = useScope();
  const canOpen = useMe().data?.files?.canOpen !== false;
  const known = files.find((file) => file.id === id);
  // Also holds what an upload of this tab answered, before the text with the link is saved.
  const { data, isError, refetch } = useQuery({
    queryKey: ["file", id],
    queryFn: () => lookUp(id, scope),
    enabled: canOpen && (!known || isAsked),
    // Asked again when it is shown anew after a while: files come and go.
    staleTime: ({ state }) => (state.data ? FOUND_MS : MISSING_MS),
    retry: (count, error) => isApiError(error) && error.status === 0 && count < 2,
  });
  return {
    canOpen,
    file: isAsked ? data : (known ?? data),
    isError,
    askAgain: () => void refetch({ cancelRefetch: false }),
  };
}

export function FileCard({ file, className }: { file: TaskFile; className?: string }) {
  const Icon = iconOf(file.contentType);
  const facts = [typeText(file), sizeText(file.size)];
  return (
    <a
      data-file=""
      href={downloadUrl(file.id)}
      download={file.name}
      draggable={false}
      aria-label={`Download ${[file.name, ...facts].join(", ")}`}
      title={file.name}
      className={cn("tb-file-card", className)}
    >
      <Icon className="tb-file-icon" aria-hidden="true" />
      <span className="tb-file-text">
        <span className="tb-file-name">{file.name}</span>
        <span className="tb-file-meta">{facts.join(" · ")}</span>
      </span>
      <Download className="tb-file-icon" aria-hidden="true" />
    </a>
  );
}

/**
 * A link to an uploaded file in a text. A picture shows itself, everything else is a card to download it, or
 * a short link in the middle of a sentence.
 */
export function InlineFile({
  id,
  name: written,
  isPicture,
  isAlone,
}: {
  id: string;
  name: string;
  /** Written as `![name](…)`. */
  isPicture: boolean;
  /** Nothing else is on its line. */
  isAlone: boolean;
}) {
  const { images } = useContext(TextFilesContext);
  const [isBroken, setIsBroken] = useState(false);
  const { canOpen, file, isError, askAgain } = useFile(id, isBroken);
  const name = written.trim() ? cleanFileName(written) : "";

  if (!canOpen || file === null) {
    const what = canOpen ? "File removed" : "Files are turned off";
    return (
      <span data-file="" className="tb-file-gone">
        <Ban className="h-3 w-3 shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate">{name ? `${what} · ${name}` : what}</span>
      </span>
    );
  }
  // Its size is not known yet, only that a picture will need room.
  if (!file && isPicture && !isError) {
    return (
      <span
        data-file=""
        role="img"
        aria-label={name || "Picture"}
        aria-busy="true"
        className="tb-file-room"
      />
    );
  }
  if (!file) {
    return (
      <a data-file="" href={downloadUrl(id)} className="tb-file-link" aria-busy={!isError}>
        <Paperclip aria-hidden="true" />
        {name || "File"}
      </a>
    );
  }
  if (isPicture && file.hasPreview && !isBroken) {
    const { width, height } = file;
    return (
      <button
        type="button"
        data-file=""
        aria-label={`View ${file.name} full size`}
        title={file.name}
        onClick={() => openImage(file, images)}
        className="tb-file-image"
        style={
          width && height ? ({ "--w": `${width}px`, "--ratio": width / height } as CSSProperties) : undefined
        }
      >
        <img
          src={previewUrl(id)}
          alt=""
          draggable={false}
          decoding="async"
          onError={() => {
            setIsBroken(true);
            askAgain();
          }}
        />
      </button>
    );
  }
  if (isPicture || isAlone) return <FileCard file={file} />;
  return (
    <a
      data-file=""
      href={downloadUrl(id)}
      download={file.name}
      draggable={false}
      aria-label={`Download ${file.name}`}
      className="tb-file-link"
    >
      <Paperclip aria-hidden="true" />
      {name || file.name}
    </a>
  );
}
