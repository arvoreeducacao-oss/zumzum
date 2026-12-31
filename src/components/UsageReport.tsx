import type { UsageColumn, UsageMonthRow, UsageSummary } from "@/lib/usage/summary";
import { WarningIcon } from "./icons";
import { InfoTip } from "./InfoTip";

function cellOf(row: UsageMonthRow, column: UsageColumn) {
  switch (column.key) {
    case "month":
      return (
        <th scope="row" key={column.key}>
          {row.month}
          {row.current ? <span className="usage-cell-detail">até hoje</span> : null}
        </th>
      );
    case "total":
      return (
        <td key={column.key} className="usage-total" data-label={column.label}>
          {row.total}
        </td>
      );
    default:
      return (
        <td key={column.key} data-label={column.label}>
          {row[column.key]}
        </td>
      );
  }
}

export function UsageReport({ summary }: { summary: UsageSummary }) {
  const lastColumn = summary.columns.length - 1;
  return (
    <>
      {summary.warning ? (
        <div className="usage-warning" role="status" data-el="aviso-de-fonte">
          <WarningIcon />
          <span>{summary.warning}</span>
        </div>
      ) : null}
      <div className="usage-tiles" data-el="numeros-do-mes">
        {summary.tiles.map((tile) => (
          <div className={`usage-tile usage-tile-${tile.group}`} key={tile.key} data-el={`indicador-${tile.key}`}>
            <span className="usage-tile-label">
              {tile.label}
              {tile.tip ? <InfoTip text={tile.tip} /> : null}
            </span>
            <span className="usage-tile-value">{tile.value}</span>
            {tile.detail ? <span className="usage-tile-detail">{tile.detail}</span> : null}
          </div>
        ))}
      </div>
      <section className="settings-card usage-months" data-el="mes-a-mes">
        <b className="settings-card-title">Mês a mês</b>
        <table className="usage-table">
          <thead>
            <tr>
              {summary.columns.map((column, index) => (
                <th scope="col" key={column.key}>
                  {column.label}
                  {column.tip ? <InfoTip text={column.tip} align={index === lastColumn ? "end" : "center"} /> : null}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {summary.rows.map((row) => (
              <tr key={row.key} data-el="linha-mes">
                {summary.columns.map((column) => cellOf(row, column))}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
    </>
  );
}
