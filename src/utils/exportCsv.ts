function escapeCsvCell(value: unknown): string {
  const str = String(value ?? '').replace(/\r?\n/g, ' ');
  if (/[",]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function downloadCsvFile(params: {
  filename: string;
  headers: string[];
  rows: Array<Array<unknown>>;
}): void {
  const lines = [
    params.headers.map(escapeCsvCell).join(','),
    ...params.rows.map((row) => row.map(escapeCsvCell).join(',')),
  ];
  // UTF-8 BOM guarantees Excel opens Arabic text cleanly without garbled characters
  const csvContent = `\uFEFF${lines.join('\r\n')}`;
  const blob = new Blob([csvContent], {type: 'text/csv;charset=utf-8;'});
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', params.filename.endsWith('.csv') ? params.filename : `${params.filename}.csv`);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
