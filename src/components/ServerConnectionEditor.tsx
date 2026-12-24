import { useEffect, useState } from "react";
import { hasPassword } from "../database";
import {
  blankServerConnection,
  detachCredentialIfRetargeted,
  findMissingServerField,
  isServerConnection,
  type DbConnection,
  type ServerConnection,
  type ServerEngine,
} from "../domain/connections";
import { useGraftStore } from "../store/useGraftStore";
import { SavedConnectionPicker } from "./SavedConnectionPicker";
import { ServerConnectionForm } from "./ServerConnectionForm";

interface ServerConnectionEditorProps {
  engine: ServerEngine;
  /** Starting point of the form, when it is a server of this engine. */
  current: DbConnection | null;
  applyLabel: string;
  /** Called with the connection and the password typed; null keeps the saved one. */
  onApply: (connection: ServerConnection, password: string | null) => Promise<void>;
}

/** Edit a server connection; nothing changes until the apply button. */
export function ServerConnectionEditor({ engine, current, applyLabel, onApply }: ServerConnectionEditorProps) {
  const [draft, setDraft] = useState<ServerConnection>(() =>
    isServerConnection(current) && current.engine === engine ? current : blankServerConnection(engine),
  );
  const [password, setPassword] = useState("");
  const [hasSavedPassword, setHasSavedPassword] = useState(false);
  const [pickedConnection, setPickedConnection] = useState<ServerConnection | null>(null);
  const [isApplying, setApplying] = useState(false);
  const notify = useGraftStore((s) => s.notify);

  useEffect(() => {
    if (!draft.credentialId) {
      setHasSavedPassword(false);
      return;
    }
    hasPassword(draft.credentialId)
      .then(setHasSavedPassword)
      .catch((error) => notify("error", "Could not read the keychain.", String(error)));
  }, [draft.credentialId, notify]);

  const apply = async () => {
    setApplying(true);
    // An untouched password field keeps the saved password.
    await onApply(draft, password || (hasSavedPassword ? null : ""));
    setApplying(false);
    setPassword("");
  };

  const pickSavedConnection = (connection: ServerConnection) => {
    setDraft(connection);
    setPickedConnection(connection);
    setPassword("");
  };

  return (
    <>
      <SavedConnectionPicker current={draft} onPick={pickSavedConnection} engine={draft.engine} />
      <ServerConnectionForm
        connection={draft}
        onChange={(edited) => setDraft(detachCredentialIfRetargeted(edited, pickedConnection))}
        password={password}
        onPasswordChange={setPassword}
        hasSavedPassword={hasSavedPassword}
      />
      <div className="field__actions">
        <button
          className="button button--primary"
          disabled={isApplying || findMissingServerField(draft) !== null}
          onClick={() => void apply()}
        >
          {isApplying ? "Connecting…" : applyLabel}
        </button>
      </div>
    </>
  );
}
