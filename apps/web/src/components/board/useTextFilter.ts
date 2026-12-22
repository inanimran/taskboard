import type { BoardCardsQuery } from "@taskboard/client";
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useBoardCardsView } from "../../api/board-hooks";
import { isRelatedSearch } from "./filters";

const URL_DELAY_MS = 200;
const NO_IDS: ReadonlySet<string> = new Set();

/**
 * The board's text filter. `text` follows the keyboard and `deferredText` is what the cards are
 * filtered by. The URL, and with it the server's search of the notes, follows once typing pauses.
 */
export function useTextFilter({
  boardId,
  query,
  urlText,
  onCommit,
}: {
  boardId: string;
  query: BoardCardsQuery;
  urlText: string;
  onCommit: (text: string) => void;
}) {
  const [text, setTextState] = useState(urlText);
  const committed = useRef(urlText);

  // Follow outside changes (back/forward, another board) without clobbering what is being typed.
  useEffect(() => {
    if (urlText !== committed.current) {
      committed.current = urlText;
      setTextState(urlText);
    }
  }, [urlText]);

  const commit = useCallback(
    (next: string) => {
      if (next === committed.current) return;
      committed.current = next;
      onCommit(next);
    },
    [onCommit],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => commit(text), URL_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [text, commit]);

  const setText = useCallback(
    (next: string) => {
      setTextState(next);
      if (!next) commit("");
    },
    [commit],
  );

  const q = urlText.trim();
  const notesQuery = useMemo(() => ({ ...query, q }), [query, q]);
  const { data, isPlaceholderData, isError } = useBoardCardsView(q ? boardId : "", notesQuery);
  const answered = useRef({ boardId, q: "", ids: NO_IDS });
  const answer = useMemo(() => {
    if (q && data && !isPlaceholderData) {
      const ids = new Set(data.columns.flatMap((col) => col.tasks.map((t) => t.id)));
      answered.current = { boardId, q, ids };
    }
    return answered.current;
  }, [boardId, q, data, isPlaceholderData]);

  const deferredText = useDeferredValue(text);
  const notesIds =
    answer.boardId === boardId && isRelatedSearch(answer.q, deferredText) ? answer.ids : NO_IDS;
  const searchingNotes = deferredText.trim() !== "" && deferredText.trim() !== answer.q && !isError;

  return { text, setText, deferredText, notesIds, searchingNotes };
}
