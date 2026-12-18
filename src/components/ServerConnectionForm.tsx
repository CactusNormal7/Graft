import { useState } from "react";
import { CircleCheck, CircleX, Loader2, PlugZap } from "lucide-react";
import { testConnection } from "../database";
import {
  DEFAULT_SSH_PORT,
  SSL_MODE_LABEL,
  findMissingServerField,
  type ServerConnection,
  type SshTunnel,
  type SslMode,
} from "../domain/connections";

const SSL_MODES = Object.keys(SSL_MODE_LABEL) as SslMode[];

type TestOutcome =
  | { state: "idle" }
  | { state: "testing" }
  | { state: "success"; serverVersion: string }
  | { state: "failure"; message: string };

interface ServerConnectionFormProps {
  connection: ServerConnection;
  onChange: (connection: ServerConnection) => void;
  password: string;
  onPasswordChange: (password: string) => void;
  /** A password is already in the keychain: leaving the field empty keeps it. */
  hasSavedPassword?: boolean;
}

/** Host, port, database, user, password, TLS and optional SSH tunnel of a
 *  PostgreSQL / MySQL server, with a "Test connection" button. */
export function ServerConnectionForm({
  connection,
  onChange,
  password,
  onPasswordChange,
  hasSavedPassword = false,
}: ServerConnectionFormProps) {
  const [outcome, setOutcome] = useState<TestOutcome>({ state: "idle" });

  const update = (fields: Partial<ServerConnection>) => {
    setOutcome({ state: "idle" });
    onChange({ ...connection, ...fields });
  };

  const runTest = async () => {
    const missingField = findMissingServerField(connection);
    if (missingField) {
      setOutcome({ state: "failure", message: missingField });
      return;
    }
    setOutcome({ state: "testing" });
    try {
      // An empty field with a saved password lets the backend use the keychain.
      const typedPassword = password || (hasSavedPassword ? null : "");
      const serverVersion = await testConnection(connection, typedPassword);
      setOutcome({ state: "success", serverVersion });
    } catch (error) {
      setOutcome({ state: "failure", message: String(error) });
    }
  };

  return (
    <div className="server-form">
      <div className="server-form__row">
        <label className="field server-form__host">
          <span className="field__label">Host</span>
          <input
            className="input"
            value={connection.host}
            placeholder="localhost"
            onChange={(event) => update({ host: event.target.value })}
          />
        </label>
        <label className="field server-form__port">
          <span className="field__label">Port</span>
          <input
            className="input"
            inputMode="numeric"
            value={Number.isNaN(connection.port) ? "" : String(connection.port)}
            onChange={(event) => update({ port: Number.parseInt(event.target.value, 10) })}
          />
        </label>
      </div>

      <label className="field">
        <span className="field__label">Database</span>
        <input
          className="input"
          value={connection.database}
          placeholder="app_development"
          onChange={(event) => update({ database: event.target.value })}
        />
      </label>

      <div className="server-form__row">
        <label className="field">
          <span className="field__label">User</span>
          <input
            className="input"
            value={connection.user}
            autoComplete="off"
            onChange={(event) => update({ user: event.target.value })}
          />
        </label>
        <label className="field">
          <span className="field__label">Password</span>
          <input
            className="input"
            type="password"
            value={password}
            autoComplete="new-password"
            placeholder={hasSavedPassword ? "Saved in the keychain" : "None"}
            onChange={(event) => {
              setOutcome({ state: "idle" });
              onPasswordChange(event.target.value);
            }}
          />
        </label>
      </div>

      <div className="field">
        <span className="field__label">Encryption (TLS)</span>
        <div className="segmented segmented--large">
          {SSL_MODES.map((mode) => (
            <button
              key={mode}
              type="button"
              className={`segmented__option${connection.sslMode === mode ? " is-active" : ""}`}
              onClick={() => update({ sslMode: mode })}
            >
              {SSL_MODE_LABEL[mode]}
            </button>
          ))}
        </div>
        <span className="field__hint">The password is stored in your system keychain, never in the project file.</span>
      </div>

      <SshTunnelFields ssh={connection.ssh} onChange={(ssh) => update({ ssh })} />

      <div className="server-form__test">
        <button type="button" className="button" disabled={outcome.state === "testing"} onClick={() => void runTest()}>
          {outcome.state === "testing" ? <Loader2 size={14} className="spin" /> : <PlugZap size={14} />}
          Test connection
        </button>
        {outcome.state === "success" && (
          <span className="test-outcome is-success">
            <CircleCheck size={14} /> Connected · {outcome.serverVersion}
          </span>
        )}
        {outcome.state === "failure" && (
          <span className="test-outcome is-failure">
            <CircleX size={14} /> {outcome.message}
          </span>
        )}
      </div>
    </div>
  );
}

interface SshTunnelFieldsProps {
  ssh: SshTunnel | undefined;
  onChange: (ssh: SshTunnel | undefined) => void;
}

/** "Connect through an SSH bastion": host, port and user of the bastion. */
function SshTunnelFields({ ssh, onChange }: SshTunnelFieldsProps) {
  const toggle = (isOn: boolean) => onChange(isOn ? { host: "", port: DEFAULT_SSH_PORT, user: "" } : undefined);

  return (
    <div className="field">
      <label className="checkbox">
        <input type="checkbox" checked={ssh !== undefined} onChange={(event) => toggle(event.target.checked)} />
        <span>Connect through an SSH bastion</span>
      </label>
      {ssh && (
        <>
          <div className="server-form__row">
            <label className="field server-form__host">
              <span className="field__label">SSH host</span>
              <input
                className="input"
                value={ssh.host}
                placeholder="bastion.example.com"
                onChange={(event) => onChange({ ...ssh, host: event.target.value })}
              />
            </label>
            <label className="field server-form__port">
              <span className="field__label">SSH port</span>
              <input
                className="input"
                inputMode="numeric"
                value={Number.isNaN(ssh.port) ? "" : String(ssh.port)}
                onChange={(event) => onChange({ ...ssh, port: Number.parseInt(event.target.value, 10) })}
              />
            </label>
          </div>
          <label className="field">
            <span className="field__label">SSH user</span>
            <input
              className="input"
              value={ssh.user}
              placeholder="deploy"
              autoComplete="off"
              onChange={(event) => onChange({ ...ssh, user: event.target.value })}
            />
          </label>
          <span className="field__hint">
            Uses your system&apos;s ssh with your keys, agent and ~/.ssh/config: no password is asked. Host and port
            above are then seen from the bastion.
          </span>
        </>
      )}
    </div>
  );
}
