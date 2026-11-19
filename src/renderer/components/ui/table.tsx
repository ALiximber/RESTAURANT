import type { ReactNode } from 'react';
export interface Column<T> { key: string; label: string; cell: (row: T) => ReactNode }
export function DataTable<T>({ caption, rows, columns, rowKey, empty = 'No hay registros para mostrar.' }: {
  caption: string; rows: readonly T[]; columns: readonly Column<T>[]; rowKey: (row: T) => string; empty?: string;
}) {
  return <div className="table-scroll" tabIndex={0} role="region" aria-label={caption}><table className="ds-table"><caption>{caption}</caption><thead><tr>{columns.map(column => <th key={column.key} scope="col">{column.label}</th>)}</tr></thead><tbody>{rows.length ? rows.map(row => <tr key={rowKey(row)}>{columns.map(column => <td key={column.key}>{column.cell(row)}</td>)}</tr>) : <tr><td colSpan={columns.length} className="empty-state">{empty}</td></tr>}</tbody></table></div>;
}
