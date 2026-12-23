/**
 * Small replacement for date-fns `format` and `parse`, which together with their default English
 * locale are too large for the startup bundle. Behaves like date-fns 4 for the tokens below
 * (see date-format.spec.ts, which compares both):
 *   yyyy yy MMM MM M EEE dd d HH mm ss, 'quoted text' and non-letter literals.
 * Any other letter throws — add it here (and to the spec) before using it.
 */

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** one group per part: a supported token, a quoted text, or any single other character */
const TOKENS = /yyyy|yy|MMM|MM|M|EEE|dd|d|HH|mm|ss|'[^']*'|[^]/g;

function isLetter(part: string): boolean {
  return /^[a-zA-Z']$/.test(part);
}

function pad(value: number, length: number): string {
  return String(value).padStart(length, '0');
}

export function formatPattern(value: Date | number, pattern: string): string {
  const date = new Date(typeof value === 'number' ? value : value.getTime());
  if (Number.isNaN(date.getTime())) throw new RangeError('Invalid time value');
  // years before 1 AD count backwards from 1 (year 0 is 1 BC)
  const year = date.getFullYear() > 0 ? date.getFullYear() : 1 - date.getFullYear();

  return (pattern.match(TOKENS) ?? []).map(part => {
    switch (part) {
      case 'yyyy': return pad(year, 4);
      case 'yy': return pad(year % 100, 2);
      case 'MMM': return MONTHS[date.getMonth()];
      case 'MM': return pad(date.getMonth() + 1, 2);
      case 'M': return String(date.getMonth() + 1);
      case 'EEE': return WEEKDAYS[date.getDay()];
      case 'dd': return pad(date.getDate(), 2);
      case 'd': return String(date.getDate());
      case 'HH': return pad(date.getHours(), 2);
      case 'mm': return pad(date.getMinutes(), 2);
      case 'ss': return pad(date.getSeconds(), 2);
    }
    if (part.length > 1) return part.slice(1, -1);
    if (isLetter(part)) throw new RangeError(`formatPattern: unsupported character \`${part}\` in ${pattern}`);
    return part;
  }).join('');
}

/** what each numeric token accepts — as lenient as date-fns, e.g. 'dd' also reads one digit */
const DIGITS: Record<string, RegExp> = {
  yyyy: /^\d{1,4}/,
  yy: /^\d{1,2}/,
  MM: /^\d{1,2}/,
  M: /^(1[0-2]|0?\d)/,
  dd: /^\d{1,2}/,
  d: /^(3[01]|[0-2]?\d)/,
  HH: /^\d{1,2}/,
  mm: /^\d{1,2}/,
  ss: /^\d{1,2}/,
};
const MONTH_NAME = /^(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|[jfmasond])/i;
/** the weekday is read but ignored: the day of month decides the date */
const WEEKDAY_NAME = /^(sun|mon|tue|wed|thu|fri|sat|su|mo|tu|we|th|fr|sa|[smtwf])/i;

interface ParsedParts {
  year?: number;
  isTwoDigitYear?: boolean;
  month?: number;
  day?: number;
  hour?: number;
  minute?: number;
  second?: number;
}

/**
 * Returns an Invalid Date (never throws, never null) for input that does not match the pattern or
 * names a date that does not exist. Parts the pattern lacks come from `referenceDate`.
 */
export function parsePattern(value: string, pattern: string, referenceDate: Date): Date {
  const parts: ParsedParts = {};
  let rest = value;

  for (const token of pattern.match(TOKENS) ?? []) {
    const regex = token === 'MMM' ? MONTH_NAME : token === 'EEE' ? WEEKDAY_NAME : DIGITS[token];
    if (!regex) {
      if (token.length === 1 && isLetter(token)) throw new RangeError(`parsePattern: unsupported character \`${token}\` in ${pattern}`);
      const literal = token.length > 1 ? token.slice(1, -1) : token;
      if (!rest.startsWith(literal)) return new Date(NaN);
      rest = rest.slice(literal.length);
      continue;
    }
    const match = regex.exec(rest);
    if (!match) return new Date(NaN);
    const text = match[0];
    rest = rest.slice(text.length);
    switch (token) {
      case 'yyyy': parts.year = Number(text); break;
      case 'yy': parts.year = Number(text); parts.isTwoDigitYear = true; break;
      case 'MMM': parts.month = monthFromName(text); break;
      case 'MM':
      case 'M': parts.month = Number(text) - 1; break;
      case 'dd':
      case 'd': parts.day = Number(text); break;
      case 'HH': parts.hour = Number(text); break;
      case 'mm': parts.minute = Number(text); break;
      case 'ss': parts.second = Number(text); break;
    }
  }
  if (rest.trim().length > 0) return new Date(NaN);
  return buildDate(parts, referenceDate);
}

function monthFromName(name: string): number {
  const lower = name.toLowerCase();
  return MONTHS.findIndex(month => month.toLowerCase().startsWith(lower));
}

/** applies the parts from the largest to the smallest unit, checking each against what is set so far */
function buildDate(parts: ParsedParts, referenceDate: Date): Date {
  const { year, isTwoDigitYear, month, day, hour, minute, second } = parts;
  const date = new Date(referenceDate.getTime());
  const invalid = new Date(NaN);
  if (Number.isNaN(date.getTime())) return invalid;

  if (year !== undefined) {
    if (!isTwoDigitYear && year <= 0) return invalid;
    date.setFullYear(isTwoDigitYear ? fullYear(year, date.getFullYear()) : year, 0, 1);
    date.setHours(0, 0, 0, 0);
  }
  if (month !== undefined) {
    if (month < 0 || month > 11) return invalid;
    date.setMonth(month, 1);
    date.setHours(0, 0, 0, 0);
  }
  if (day !== undefined) {
    const y = date.getFullYear();
    const isLeap = y % 400 === 0 || (y % 4 === 0 && y % 100 !== 0);
    const max = date.getMonth() === 1 && isLeap ? 29 : DAYS_IN_MONTH[date.getMonth()];
    if (day < 1 || day > max) return invalid;
    date.setDate(day);
    date.setHours(0, 0, 0, 0);
  }
  if (hour !== undefined) {
    if (hour > 23) return invalid;
    date.setHours(hour, 0, 0, 0);
  }
  if (minute !== undefined) {
    if (minute > 59) return invalid;
    date.setMinutes(minute, 0, 0);
  }
  if (second !== undefined) {
    if (second > 59) return invalid;
    date.setSeconds(second, 0);
  }
  return date;
}

/** a two-digit year means the matching year within 50 years around the reference year */
function fullYear(twoDigitYear: number, referenceYear: number): number {
  if (referenceYear <= 50) return twoDigitYear || 100;
  const rangeEnd = referenceYear + 50;
  const century = Math.trunc(rangeEnd / 100) * 100;
  return twoDigitYear + century - (twoDigitYear >= rangeEnd % 100 ? 100 : 0);
}
