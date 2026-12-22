import { useGraftStore } from "../../store/useGraftStore";

interface BlockParametersProps {
  blockId: string;
  /** The `:name` parameters of the block's SQL, each once. */
  names: string[];
  values: Readonly<Record<string, string>> | undefined;
  onRun: () => void;
}

/** One input per `:name` parameter. The values are bound when the block runs, never written into its SQL. */
export function BlockParameters({ blockId, names, values, onRun }: BlockParametersProps) {
  const actions = useGraftStore.getState;
  const runOnEnter = (event: React.KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    onRun();
  };
  return (
    <div className="block-parameters nodrag" title="Bound as query parameters when the block runs">
      {names.map((name) => (
        <label key={name} className="block-parameter">
          <span className="block-parameter__name">:{name}</span>
          <input
            className="block-parameter__input"
            value={values?.[name] ?? ""}
            placeholder="value"
            spellCheck={false}
            aria-label={`Value of the :${name} parameter`}
            onChange={(event) => actions().setParameterValue(blockId, name, event.target.value)}
            onKeyDown={runOnEnter}
          />
        </label>
      ))}
    </div>
  );
}
