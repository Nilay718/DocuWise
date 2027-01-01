import { useState } from 'react';
import { Plus, Trash2, AlertTriangle, Sheet } from 'lucide-react';
import Button from '../common/Button';

const toColLabel = (index) => {
  let n = index + 1;
  let label = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
};

const SpreadsheetStudioEditor = ({
  mode = 'csv', // 'csv' | 'xlsx'
  csvData,
  xlsxData,
  truncated = false,
  onChangeCsv,
  onChangeXlsx,
}) => {
  const [activeSheetIdx, setActiveSheetIdx] = useState(0);

  const sheets = mode === 'xlsx'
    ? (xlsxData?.sheets?.length ? xlsxData.sheets : [{ name: 'Sheet1', rows: [['Column 1', 'Column 2'], ['', '']] }])
    : [{ name: 'CSV Table', rows: csvData?.rows?.length ? csvData.rows : [['Column 1', 'Column 2'], ['', '']] }];

  const safeSheetIdx = Math.min(activeSheetIdx, Math.max(sheets.length - 1, 0));
  const currentSheet = sheets[safeSheetIdx] || sheets[0];
  const rows = currentSheet?.rows || [['']];
  const colCount = Math.max(...rows.map((r) => r.length), 1);

  const commitRows = (nextRows) => {
    if (mode === 'csv') {
      onChangeCsv({
        delimiter: csvData?.delimiter || ',',
        rows: nextRows,
      });
    } else {
      const nextSheets = sheets.map((sh, idx) => (idx === safeSheetIdx ? { ...sh, rows: nextRows } : sh));
      onChangeXlsx({ activeSheetIndex: safeSheetIdx, sheets: nextSheets });
    }
  };

  const handleCellChange = (rIdx, cIdx, val) => {
    const nextRows = rows.map((row, r) => {
      if (r !== rIdx) return row;
      const padded = [...row];
      while (padded.length < colCount) padded.push('');
      padded[cIdx] = val;
      return padded;
    });
    commitRows(nextRows);
  };

  const handleAddRow = () => {
    commitRows([...rows, Array(colCount).fill('')]);
  };

  const handleRemoveRow = (rIdx) => {
    if (rows.length <= 1) return;
    commitRows(rows.filter((_, idx) => idx !== rIdx));
  };

  const handleAddColumn = () => {
    commitRows(rows.map((r) => [...r, '']));
  };

  const handleRemoveColumn = () => {
    if (colCount <= 1) return;
    commitRows(rows.map((r) => r.slice(0, colCount - 1)));
  };

  const handleAddSheet = () => {
    if (mode !== 'xlsx') return;
    const baseName = `Sheet${sheets.length + 1}`;
    const existingNames = new Set(sheets.map((s) => s.name));
    let name = baseName;
    let counter = sheets.length + 1;
    while (existingNames.has(name)) {
      counter += 1;
      name = `Sheet${counter}`;
    }
    const nextSheets = [...sheets, { name, rows: [['Column 1', 'Column 2'], ['', '']] }];
    onChangeXlsx({ activeSheetIndex: nextSheets.length - 1, sheets: nextSheets });
    setActiveSheetIdx(nextSheets.length - 1);
  };

  const handleRemoveSheet = (idxToRemove) => {
    if (mode !== 'xlsx' || sheets.length <= 1) return;
    const nextSheets = sheets.filter((_, i) => i !== idxToRemove);
    const nextIdx = Math.min(safeSheetIdx, nextSheets.length - 1);
    onChangeXlsx({ activeSheetIndex: nextIdx, sheets: nextSheets });
    setActiveSheetIdx(nextIdx);
  };

  return (
    <div className="bg-[#FDFBF7] dark:bg-[#161D27] border border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 rounded-2xl overflow-hidden shadow-sm space-y-0">
      {truncated && (
        <div className="flex items-start gap-2.5 px-4 py-3 bg-[#FFFBEB] dark:bg-[#2C2312] border-b border-[#B45309]/25 dark:border-[#F5B951]/25 text-xs text-[#92400E] dark:text-[#FCD34D]">
          <AlertTriangle className="h-4 w-4 flex-shrink-0 mt-0.5" />
          <span>
            This file exceeds the interactive editor row/column limit. Saving is disabled while truncated to protect your remaining rows from loss.
          </span>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#F7F4EE] dark:bg-[#1C2533] border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10">
        <div className="flex flex-wrap items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={handleAddRow} leftIcon={<Plus className="h-3.5 w-3.5" />}>
            Add row
          </Button>
          <Button type="button" size="sm" variant="outline" onClick={handleAddColumn} leftIcon={<Plus className="h-3.5 w-3.5" />}>
            Add column
          </Button>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={colCount <= 1}
            onClick={handleRemoveColumn}
            leftIcon={<Trash2 className="h-3.5 w-3.5" />}
          >
            Remove last col
          </Button>
        </div>
        <span className="text-xs font-mono text-[#7B7266] dark:text-[#7D8A9C] tabular-nums">
          {rows.length} rows × {colCount} cols
        </span>
      </div>

      {mode === 'xlsx' && (
        <div className="flex flex-wrap items-center gap-1.5 px-3 py-2 bg-[#EFE9DF]/55 dark:bg-[#111720] border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10">
          {sheets.map((sh, idx) => (
            <div
              key={`${sh.name}-${idx}`}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-xs font-medium ${
                idx === safeSheetIdx
                  ? 'bg-[#FDFBF7] text-[#1E40AF] border-[#1E40AF]/30 dark:bg-[#161D27] dark:text-[#7FA4F0] dark:border-[#7FA4F0]/35'
                  : 'bg-transparent text-[#5E554A] border-transparent hover:bg-[#EFE9DF] dark:text-[#A5B1C2] dark:hover:bg-[#1C2533]'
              }`}
            >
              <button
                type="button"
                onClick={() => setActiveSheetIdx(idx)}
                className="inline-flex items-center gap-1.5"
              >
                <Sheet className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{sh.name}</span>
              </button>
              {sheets.length > 1 && (
                <button
                  type="button"
                  onClick={() => handleRemoveSheet(idx)}
                  aria-label={`Remove worksheet ${sh.name}`}
                  className="ml-1 text-[#7B7266] hover:text-[#B91C1C] dark:hover:text-[#F88B8B]"
                >
                  ×
                </button>
              )}
            </div>
          ))}
          <button
            type="button"
            onClick={handleAddSheet}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-medium text-[#1E40AF] hover:bg-[#EEF2FA] dark:text-[#7FA4F0] dark:hover:bg-[#1E2E4A]"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add sheet
          </button>
        </div>
      )}

      <div
        role="region"
        aria-label="Editable data grid"
        tabIndex={0}
        className="overflow-x-auto max-h-[540px] overflow-y-auto focus:outline-none"
      >
        <table className="min-w-full border-collapse text-xs">
          <thead className="sticky top-0 z-10 bg-[#F7F4EE] dark:bg-[#1C2533]">
            <tr>
              <th className="w-12 px-2 py-2 border-b border-r border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 font-mono text-[#7B7266] dark:text-[#7D8A9C]">
                #
              </th>
              {Array.from({ length: colCount }, (_, cIdx) => (
                <th
                  key={cIdx}
                  className="min-w-[140px] px-2 py-2 border-b border-r border-[#1F1B16]/12 dark:border-[#E6EBF2]/12 font-mono font-medium text-[#5E554A] dark:text-[#A5B1C2] text-left"
                >
                  {toColLabel(cIdx)}
                </th>
              ))}
              <th className="w-10 border-b border-[#1F1B16]/12 dark:border-[#E6EBF2]/12" aria-label="Row actions" />
            </tr>
          </thead>
          <tbody>
            {rows.map((row, rIdx) => (
              <tr
                key={rIdx}
                className={rIdx === 0 ? 'bg-[#EFE9DF]/40 dark:bg-[#1C2533]/60 font-medium' : 'hover:bg-[#F7F4EE]/70 dark:hover:bg-[#1C2533]/40'}
              >
                <td className="px-2 py-1 border-b border-r border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 font-mono text-[11px] text-[#7B7266] dark:text-[#7D8A9C] text-center tabular-nums">
                  {rIdx + 1}
                </td>
                {Array.from({ length: colCount }, (_, cIdx) => {
                  const cellVal = row[cIdx] ?? '';
                  const isFormula = typeof cellVal === 'string' && cellVal.startsWith('=');
                  return (
                    <td
                      key={cIdx}
                      className="p-0 border-b border-r border-[#1F1B16]/10 dark:border-[#E6EBF2]/10"
                    >
                      <input
                        type="text"
                        value={cellVal}
                        onChange={(e) => handleCellChange(rIdx, cIdx, e.target.value)}
                        aria-label={`Row ${rIdx + 1} Column ${toColLabel(cIdx)}`}
                        className={`w-full px-2.5 py-1.5 bg-transparent text-xs focus:outline-none focus:bg-[#EEF2FA]/60 dark:focus:bg-[#1E2E4A]/60 ${
                          isFormula
                            ? 'font-mono text-[#1E40AF] dark:text-[#7FA4F0]'
                            : 'text-[#1F1B16] dark:text-[#E8EDF4]'
                        }`}
                      />
                    </td>
                  );
                })}
                <td className="px-1.5 py-1 border-b border-[#1F1B16]/10 dark:border-[#E6EBF2]/10 text-center">
                  <button
                    type="button"
                    disabled={rows.length <= 1}
                    onClick={() => handleRemoveRow(rIdx)}
                    aria-label={`Delete row ${rIdx + 1}`}
                    className="p-1 text-[#7B7266] hover:text-[#B91C1C] dark:hover:text-[#F88B8B] disabled:opacity-30"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export default SpreadsheetStudioEditor;
