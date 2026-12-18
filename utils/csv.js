'use strict';

function safeCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return s;
}

function csvEscape(value) {
  const s = safeCell(value);
  if (/[",\r\n]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

function buildCsv(columns, rows) {
  const lines = [columns.map(c => csvEscape(c.label)).join(',')];
  for (const row of rows) {
    const cells = columns.map(col => {
      const value = typeof col.get === 'function' ? col.get(row) : row[col.key];
      return csvEscape(value);
    });
    lines.push(cells.join(','));
  }
  return '\uFEFF' + lines.join('\r\n') + '\r\n';
}

module.exports = { csvEscape, buildCsv };
