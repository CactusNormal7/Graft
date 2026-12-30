import { useState, type FormEvent } from "react";
import type { AccessServer } from "../../types";
import { ANY_HOST, createRoleSql } from "../../domain/accessSql";
import type { SchemaChange } from "../../domain/schemaChangeSql";

interface NewRoleFormProps {
  server: AccessServer;
  onReview: (change: SchemaChange) => void;
  onCancel: () => void;
}

/** Describe a role; its CREATE statement opens in a block for review. */
export function NewRoleForm({ server, onReview, onCancel }: NewRoleFormProps) {
  const [name, setName] = useState("");
  const [host, setHost] = useState(ANY_HOST);
  const [canLogin, setCanLogin] = useState(true);
  const hasHost = server !== "postgres" && canLogin;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (name.trim()) onReview(createRoleSql({ name, host, canLogin }, server));
  };

  return (
    <form className="access-form" onSubmit={submit}>
      <label className="field">
        <span className="field__label">Name</span>
        <input autoFocus className="input" value={name} onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="checkbox">
        <input type="checkbox" checked={canLogin} onChange={(event) => setCanLogin(event.target.checked)} />
        <span>
          Someone connects with it
          <span className="field__hint">Otherwise it only gathers rights, to give to others together.</span>
        </span>
      </label>
      {hasHost && (
        <label className="field">
          <span className="field__label">Connects from</span>
          <input className="input" value={host} onChange={(event) => setHost(event.target.value)} />
          <span className="field__hint">A host or an address; % for anywhere.</span>
        </label>
      )}
      <p className="field__hint">
        Opens the CREATE in a block to run.
        {canLogin && " Then come back here to set its password: it is never written in a block."}
      </p>
      <div className="field__actions">
        <button className="button" type="button" onClick={onCancel}>
          Cancel
        </button>
        <button className="button button--primary" type="submit" disabled={!name.trim()}>
          Review SQL
        </button>
      </div>
    </form>
  );
}
