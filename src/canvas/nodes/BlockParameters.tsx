import type { ParameterValue } from "../../domain/queryParameters";
import { useGraftStore } from "../../store/useGraftStore";

interface BlockParametersProps {
  blockId: string;
  /** The `:name` parameters of the block's SQL, each once. */
  names: string[];
  values: Readonly<Record<string, ParameterValue>> | undefined;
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
      {names.map((name) => {
        const value = values?.[name];
        const isNull = value === null;
        return (
          <div key={name} className={`block-parameter${isNull ? " is-null" : ""}`}>
            <label className="block-parameter__name" htmlFor={`${blockId}-parameter-${name}`}>
              :{name}
            </label>
            <input
              id={`${blockId}-parameter-${name}`}
              className="block-parameter__input"
              value={value ?? ""}
              placeholder={isNull ? "NULL" : "value"}
              disabled={isNull}
              spellCheck={false}
              onChange={(event) => actions().setParameterValue(blockId, name, event.target.value)}
              onKeyDown={runOnEnter}
            />
            <button
              className="block-parameter__null"
              title={isNull ? "Type a value instead of NULL" : "Use NULL"}
              aria-pressed={isNull}
              onClick={() => actions().setParameterValue(blockId, name, isNull ? "" : null)}
            >
              NULL
            </button>
          </div>
        );
      })}
    </div>
  );
}
