/**
 * CSV/formula injection guard: an export is opened in Excel, which evaluates a cell starting with `=`, `+`, `-`, `@`,
 * tab or CR as a formula. Free text (website applications, trip notes) could therefore run something on the reader's
 * computer. Such a cell gets a leading `'`, so the spreadsheet shows it as text. Phone numbers like `+41 …` are
 * affected too; that is the accepted cost.
 */
export function neutralizeCsvFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}
