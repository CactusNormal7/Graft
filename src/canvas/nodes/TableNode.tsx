import { type NodeProps } from "@xyflow/react";
import { Eye, KeyRound, Link, Table2, Trash2 } from "lucide-react";
import { useGraftStore, type TableNode as TableNodeType } from "../../store/useGraftStore";
import { PassiveAnchors } from "./BlockConnectors";

/**
 * A table of the database drawn on the canvas (schema diagram). Its columns
 * come from the introspected schema, so it follows the database after a
 * refresh. Foreign keys and the blocks using it are drawn as links.
 */
export function TableNode({ id, data, selected }: NodeProps<TableNodeType>) {
  const table = useGraftStore((state) => state.dbSchema.find((candidate) => candidate.name === data.table));
  const actions = useGraftStore.getState;
  const foreignKeyColumns = new Set(table?.foreign_keys.map((key) => key.column));
  const Icon = table?.kind === "view" ? Eye : Table2;

  return (
    <div className={`table-node${selected ? " is-selected" : ""}${table ? "" : " is-missing"}`}>
      <PassiveAnchors />
      <header
        className="table-node__header"
        title="Double-click to preview its rows in a new block"
        onDoubleClick={() => actions().addSelectBlock(data.table)}
      >
        <Icon size={13} className="table-node__icon" />
        <span className="table-node__name">{data.table}</span>
        <button
          className="icon-button icon-button--xs nodrag table-node__remove"
          title="Remove from the canvas (the table stays in the database)"
          onClick={() => actions().deleteNodes([id])}
        >
          <Trash2 size={11} />
        </button>
      </header>
      {table ? (
        <ul className="table-node__columns">
          {table.columns.map((column) => (
            <li key={column.name} className="table-node__column">
              <span className="table-node__marker">
                {column.pk ? (
                  <KeyRound size={11} className="is-key" />
                ) : foreignKeyColumns.has(column.name) ? (
                  <Link size={11} className="is-foreign" />
                ) : null}
              </span>
              <span className="table-node__column-name">{column.name}</span>
              <span className="table-node__type">{column.data_type.toLowerCase()}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="table-node__missing">Not in the database anymore. Refresh the schema, or remove it.</p>
      )}
    </div>
  );
}
