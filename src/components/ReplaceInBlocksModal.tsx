import { useMemo, useState } from "react";
import type { TextQuery } from "../domain/textReplace";
import { pagesWithActiveCommitted } from "../store/projectSnapshot";
import { countMatchesInBlocks } from "../store/slices/pagesSlice";
import { useGraftStore } from "../store/useGraftStore";
import { Modal } from "./ui/Modal";

/** Find and replace in the SQL of every block, on every page. */
export function ReplaceInBlocksModal() {
  const isOpen = useGraftStore((s) => s.isReplaceInBlocksOpen);
  // Mounted only while open, so the fields start empty each time.
  return isOpen ? <ReplaceInBlocksDialog /> : null;
}

function ReplaceInBlocksDialog() {
  const nodes = useGraftStore((s) => s.nodes);
  const pages = useGraftStore((s) => s.pages);
  const actions = useGraftStore.getState;
  const [query, setQuery] = useState<TextQuery>({ text: "", isCaseSensitive: false, isWholeWord: false });
  const [replacement, setReplacement] = useState("");

  // `nodes` and `pages` are dependencies so the count follows the canvas.
  const found = useMemo(
    () => countMatchesInBlocks(pagesWithActiveCommitted(actions()), query),
    [nodes, pages, query, actions],
  );
  const close = () => actions().setReplaceInBlocksOpen(false);
  const replaceAll = () => {
    if (found.matchCount === 0) return;
    const replaced = actions().replaceInAllBlocks(query, replacement);
    actions().notify("success", `Replaced ${replaced.matchCount} occurrence(s) in ${replaced.blockCount} block(s).`);
    close();
  };

  return (
    <Modal
      title="Replace in all blocks"
      subtitle="Every page of the project"
      onClose={close}
      footer={
        <>
          <span className="text-muted">
            {query.text === ""
              ? "Type the text to find"
              : `${found.matchCount} match(es) in ${found.blockCount} block(s)`}
          </span>
          <span className="modal__footer-spacer" />
          <button className="button" onClick={close}>
            Cancel
          </button>
          <button className="button button--primary" disabled={found.matchCount === 0} onClick={replaceAll}>
            Replace all
          </button>
        </>
      }
    >
      <label className="field">
        <span className="field__label">Find</span>
        <input
          autoFocus
          className="input"
          value={query.text}
          onChange={(event) => setQuery({ ...query, text: event.target.value })}
        />
      </label>
      <label className="field">
        <span className="field__label">Replace with</span>
        <input
          className="input"
          value={replacement}
          onChange={(event) => setReplacement(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && replaceAll()}
        />
      </label>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={query.isWholeWord}
          onChange={(event) => setQuery({ ...query, isWholeWord: event.target.checked })}
        />
        <span>
          Whole words only
          <span className="field__hint">Renaming users leaves users_archive alone.</span>
        </span>
      </label>
      <label className="checkbox">
        <input
          type="checkbox"
          checked={query.isCaseSensitive}
          onChange={(event) => setQuery({ ...query, isCaseSensitive: event.target.checked })}
        />
        <span>Match case</span>
      </label>
    </Modal>
  );
}
