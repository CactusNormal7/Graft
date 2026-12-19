import { useState } from "react";
import { Plus, X } from "lucide-react";
import { Modal } from "../../components/ui/Modal";
import { parseTags, withTags } from "../../domain/blockTags";

interface BlockTagsModalProps {
  blockTitle: string;
  tags: string[];
  /** Tags already used elsewhere in the project, offered in one click. */
  projectTags: string[];
  onChange: (tags: string[]) => void;
  onClose: () => void;
}

/** Add and remove a block's tags. Every change applies at once. */
export function BlockTagsModal({ blockTitle, tags, projectTags, onChange, onClose }: BlockTagsModalProps) {
  const [draft, setDraft] = useState("");
  const suggestions = projectTags.filter((tag) => !tags.includes(tag));

  const addDraft = () => {
    const added = parseTags(draft);
    if (added.length > 0) onChange(withTags(tags, added));
    setDraft("");
  };

  return (
    <Modal
      title="Tags"
      subtitle={blockTitle}
      onClose={onClose}
      footer={
        <button className="button button--primary" onClick={onClose}>
          Done
        </button>
      }
    >
      <label className="field">
        <span className="field__label">Add tags</span>
        <input
          autoFocus
          className="input"
          value={draft}
          placeholder="perf, v2.3, to-review"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.key === "Enter" && addDraft()}
        />
        <span className="field__hint">Separate tags with commas or spaces, then press Enter.</span>
      </label>

      <div className="tag-list">
        {tags.length === 0 && <p className="text-muted">No tags yet.</p>}
        {tags.map((tag) => (
          <span key={tag} className="tag-chip">
            #{tag}
            <button
              className="tag-chip__remove"
              title={`Remove #${tag}`}
              onClick={() => onChange(tags.filter((existing) => existing !== tag))}
            >
              <X size={11} />
            </button>
          </span>
        ))}
      </div>

      {suggestions.length > 0 && (
        <div className="tag-suggestions">
          <span className="field__label">Used in this project</span>
          <div className="tag-list">
            {suggestions.map((tag) => (
              <button key={tag} className="tag-chip is-suggestion" onClick={() => onChange(withTags(tags, [tag]))}>
                <Plus size={11} />
                {tag}
              </button>
            ))}
          </div>
        </div>
      )}
    </Modal>
  );
}
