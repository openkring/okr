import { END_FUTURE_DATE_STR, MAX_DATES_PER_SERIES } from '@okr/shared-constants';
import { add, sub, compareAsc, differenceInCalendarDays, differenceInHours, Duration, addBusinessDays, format, getISODay, isAfter, isFuture, isLeapYear, isValid, parse } from 'date-fns';
import { die, warn } from './log.util';

export enum DateFormat {
    Date = 'EEE MMM dd yyyy',
    DateTime = 'EEE MMM dd yyyy HH:mm:ss',
    ViewDate = 'dd.MM.yyyy',
    ViewDateTime = 'd.M.yyyy HH:mm',
    Year = 'yyyy',
    StoreDate = 'yyyyMMdd',
    StoreDateTime = 'yyyyMMddHHmmss',
    IsoDate = 'yyyy-MM-dd',
    IsoDateTime = "yyyy-MM-dd'T'HH:mm:ss",
    Time = 'HH:mm',
    DDMM = 'd.M',
    /** zero-padded day and month with a trailing dot, e.g. '05.09.' — date headers without a year */
    ViewDayMonth = 'dd.MM.',
    SrvDate = 'd/M/yy',
}

export const STORE_DATE_FILLER = '0000';

/** Which parts of a StoreDate are actually known. Unknown parts hold STORE_DATE_FILLER. */
export type DatePrecision = 'none' | 'full' | 'yearOnly' | 'dayMonthOnly';

/** Year bounds a StoreDate is accepted in — the same range dateValidations enforces. */
export const MIN_STORE_YEAR = 1850;
export const MAX_STORE_YEAR = 2100;

/**
 * Highest day number each month can hold. February is 29 because a day-month-only
 * date has no year with which to answer the leap question.
 */
const MAX_DAY_PER_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/**
 * Classify a StoreDate (yyyyMMdd) by which of its parts are known, using
 * STORE_DATE_FILLER ('0000') in the unknown positions:
 *   '19850415' -> 'full'   '19850000' -> 'yearOnly'   '00000415' -> 'dayMonthOnly'
 *
 * This is a STRUCTURAL check — shape, year range, month/day bounds — not full calendar
 * validity: '19850229' classifies as 'full' and is rejected later by isValidPartialStoreDate.
 *
 * Every consumer of a possibly-partial date MUST classify it before parsing. '00000415' is
 * a syntactically valid year-0 date, so a forgotten check yields a silently wrong answer
 * rather than an error.
 */
export function classifyStoreDate(value?: string): DatePrecision {
  if (!value || !/^\d{8}$/.test(value)) return 'none';

  const year = value.substring(0, 4);
  const monthDay = value.substring(4);
  const hasYear = year !== STORE_DATE_FILLER;
  const hasMonthDay = monthDay !== STORE_DATE_FILLER;

  if (hasYear) {
    const y = Number(year);
    if (y < MIN_STORE_YEAR || y > MAX_STORE_YEAR) return 'none';
  }
  if (hasMonthDay) {
    const month = Number(monthDay.substring(0, 2));
    const day = Number(monthDay.substring(2));
    if (month < 1 || month > 12) return 'none';
    if (day < 1 || day > MAX_DAY_PER_MONTH[month - 1]) return 'none';
  }

  if (hasYear && hasMonthDay) return 'full';
  if (hasYear) return 'yearOnly';
  if (hasMonthDay) return 'dayMonthOnly';
  return 'none';   // '00000000' — nothing is claimed
}

export enum DatePlaceholders {
    Date = 'dd.mm.yyyy',
    DateTime = 'dd.mm.yyyy hh:mm'
}

export enum DatePart {
    Year = 'yyyy',
    Month = 'MM',
    Day = 'dd',
    Hour = 'HH',
    Minute = 'mm',
    Second = 'ss'
}

/* ------------------- date format conversions ----------------------- */
/**
 * Convert a date from one format to another.
 * @param value the date to convert. It must be of type Date or in a stringified format
 * @param fromFormat the date format that the date value should have
 * @param toFormat the date format for the result
 * @param isStrict the date needs to be a valid format; otherwise, '' is a valid format, too (e.g. for optional date fields)
 */
export function convertDateFormat(value: string, fromFormat: DateFormat, toFormat = DateFormat.StoreDate, isStrict=true): string|Date
{
    const date = parseDate(value, fromFormat, isStrict);
    if (!date) {
        if (isStrict === true) die('date.util/convertDateFormat: invalid date');
        else return '';
    }
    return format(date, toFormat);
}

export function convertDateFormatToString(value: string | undefined, fromFormat: DateFormat, toFormat = DateFormat.StoreDate, isStrict=true): string {
  if (value === undefined || value.length === 0) {
    if (isStrict === true) {
      die('date.util.convertDateFormatToString: invalid date');
    } else {
      return '';
    }
  }
  const result = convertDateFormat(value, fromFormat, toFormat, isStrict);
  if (typeof result !== 'string') die('date.util.convertDateFormatToString: ERROR not a string');
  return result;
}

export function convertStoreDateToIsoWithDefaultToday(storeDate: string | undefined): string {
    if (!storeDate || storeDate.length !== 8 || storeDate.startsWith('9999')) return getTodayStr(DateFormat.IsoDate);
    return convertDateFormatToString(storeDate, DateFormat.StoreDate, DateFormat.IsoDate);
}

export function convertIsoDateWithDefaultToday(isoDate: string | undefined): string {
    return (!isoDate || isoDate.length !== 10 || isoDate.startsWith('9999')) ? getTodayStr(DateFormat.IsoDate) : isoDate;
}

/**
 * Accepts a date in any stringified format (YEAR, STOREDATE, STOREDATETIME) and converts it into a stringified date in the given format.
 * Invalid dates and END_FUTURE_DATE are returned as undefined.
 * @param value 
 * @param toFormat 
 * @returns 
 */
export function convertDateFromAnyFormatToString(value: string, toFormat = DateFormat.StoreDate): string | undefined {
  const dateFormat = getFormatFromDateLength(value);
  if (!dateFormat || value.startsWith('9999')) return undefined;
  const date = parseDate(value, dateFormat, false);
  return !date ? undefined : format(date, toFormat);
}

/**
 * 
 * @param storeDate 
 * @param showYear if true, the year is shown, otherwise not
 * @param shortWeekday if true, the weekday is shown in short form (e.g., "Mo" for Monday), otherwise in long form (e.g., "Monday"). If the parameter is undefined, it is not shown.
 * @returns 
 */
export function prettyFormatDate(storeDate: string | undefined, showYear = true, shortWeekday?: boolean): string {
    if (!storeDate || storeDate.length < 8) return '';
    const precision = classifyStoreDate(storeDate.substring(0, 8));
    if (precision === 'yearOnly') {
      return showYear ? storeDate.substring(0, 4) : '';
    }
    if (precision === 'dayMonthOnly') {
      // no year to show either way — render the day/month via the same partial formatter
      // the person dob/dod input uses, instead of falling through to format() and throwing.
      return formatPartialStoreDate(storeDate.substring(0, 8));
    }
    // 'none' (malformed / all-filler): same reasoning — do not reach convertDateFormatToString
    // with something format() cannot render.
    if (precision !== 'full') return '';
    return convertDateFormatToString(storeDate.substring(0, 8), DateFormat.StoreDate, showYear ? DateFormat.ViewDate : DateFormat.DDMM, false);
  }

/**
 * Render a StoreDateTime (yyyyMMddHHmmss) as '5.9.2026 14:30'.
 *
 * Tolerates the legacy 8-char StoreDate that predates a field's migration to a datetime — such a
 * value has no time to show, so it degrades to the plain pretty date rather than to an empty
 * string. Anything shorter than 8 characters, or a partial/filler date, yields ''.
 *
 * @param storeDateTime the stored value, either 14 (StoreDateTime) or 8 (StoreDate) characters
 * @param showYear if false, the year is dropped from the date part
 */
export function prettyFormatDateTime(storeDateTime: string | undefined, showYear = true): string {
  if (!storeDateTime || storeDateTime.length < 8) return '';
  const datePart = prettyFormatDate(storeDateTime, showYear);
  if (!datePart || storeDateTime.length < 14) return datePart;
  const time = convertDateFormatToString(storeDateTime, DateFormat.StoreDateTime, DateFormat.Time, false);
  return time ? `${datePart} ${time}` : datePart;
}

/**
 * Parses either a Date or a stringified date in a given DateFormat and returns.
 * END_FUTURE_DATE is returned as null.
 * - the Date representation
 * - null for optional date values
 * @param value the value to parse into a date
 * @param fromFormat the format of the stringified date input
 * @param isStrict whether the conversion must be strict
 * @returns either the parsed Date or null if the given value is not correct
 */
export function parseDate(value: string, fromFormat: DateFormat, isStrict=true): Date|null {
    if (!value || value.length === 0) {
        if (isStrict === true) {
            die('date.util/parseDate: invalid value');
        } else {
            return null;
        }
    }
    const date =  parse(value, fromFormat, new Date());
    // date-fns parse() returns an Invalid Date (truthy, NaN time) on unparseable input
    return (!isValid(date) || isEndFutureDate(date)) ? null : date;
}

export function isEndFutureDate(date: Date): boolean {
    return date.getFullYear() === 9999;
}


/**
 * Extracts a part of a date (year, month, day, hour, minute, second).
 * @param value the date; must be of type Date
 * @param part the part to extract as a number
 */
export function extractFromDate(value: unknown, part: DatePart): number {
    if (!value) die('date.util/extractFromDate: invalid date value');
    if (!(value instanceof Date)) die('date.util/extractFromDate: value must be of type Date');
    switch(part) {
        case DatePart.Year: return value.getFullYear();
        case DatePart.Month: return value.getMonth();
        case DatePart.Day: return value.getDate();
        case DatePart.Hour: return value.getHours();
        case DatePart.Minute: return value.getMinutes();
        case DatePart.Second: return value.getSeconds();
    }
} 

/**
 * Converts a birthdate into the current age.
 * @param dateOfBirth the birthdate in StoreDate format (yyyymmdd); a year-only partial
 *  ('19850000') yields the same age as a full date, a year-unknown one ('00000415') yields -1
 * @param byDecade if true, the age is returned in decades, otherwise in years
 * @param refYear the reference year for the calculation (default is the current year)
 */
export function getAge(dateOfBirth: string, byDecade = false, refYear = getYear()): number {
  const ageInYears = getAgeFromBirthYear(getStoreDateYear(dateOfBirth), refYear);
  if (ageInYears === -1) return -1;
  return byDecade === true ? Math.floor(ageInYears / 10) : ageInYears;
}

/**
 * Extract the year (YYYY) from a StoreDate (yyyymmdd). This is the degraded-precision
 * replica every consumer outside the PII vault gets (spec 1.19): memberBirthYear from a
 * dob address, deathYear/memberDeathYear from a dod address.
 *
 * Returns '' — never the filler — when the year is not known, so a year-unknown person
 * does not land in a year-0 cohort.
 */
export function getStoreDateYear(storeDate?: string): string {
  const precision = classifyStoreDate(storeDate);
  if (precision !== 'full' && precision !== 'yearOnly') return '';
  return (storeDate as string).substring(0, 4);
}

/**
 * Extract the birth year (YYYY) from a StoreDate (yyyymmdd) date of birth.
 * Degraded-precision replica for privacy (spec 1.19): replicas carry the year only.
 */
export function getBirthYear(dateOfBirth?: string): string {
  return getStoreDateYear(dateOfBirth);
}

/**
 * Age in years from a birth year (YYYY) replica — same precision as getAge(),
 * which also only evaluates the year (spec 1.19: readers use memberBirthYear).
 */
export function getAgeFromBirthYear(birthYear?: string, refYear = getYear()): number {
  if (!birthYear || birthYear.length !== 4) return -1;
  return refYear - Number(birthYear);
}

/**
 * Full validity of a possibly-partial StoreDate: the structural check from
 * classifyStoreDate, plus real-calendar validity for a 'full' value (29.02.1985
 * is structurally fine but does not exist).
 */
export function isValidPartialStoreDate(value: string): boolean {
  const precision = classifyStoreDate(value);
  if (precision === 'none') return false;
  if (precision !== 'full') return true;
  return checkDate('partialStoreDate', value, DateFormat.StoreDate, MIN_STORE_YEAR, MAX_STORE_YEAR, false);
}

/**
 * True when a StoreDate is a real, complete calendar date — 8 digits, a month and day that
 * exist, and parseable by date-fns. Unlike classifyStoreDate this applies NO year range: it
 * exists so a strict date field renders whatever it holds, while still refusing the Invalid
 * Date that would make format() throw.
 */
export function isRenderableStoreDate(value?: string): boolean {
  if (!value || !/^\d{8}$/.test(value)) return false;
  if (value.substring(0, 4) === STORE_DATE_FILLER || value.substring(4) === STORE_DATE_FILLER) return false;
  const date = parseDate(value, DateFormat.StoreDate, false);
  return !!date && isValid(date);
}

/**
 * True when `later` does not precede `earlier` at the coarsest precision the two share.
 * Two full dates must be strictly ordered; a year-granularity comparison allows the same
 * year (someone can be born and die in 1985). A pair that cannot be compared — either side
 * missing, or either side a birthday with no year — returns true: absence of a comparable
 * year is not evidence of a conflict.
 */
export function isStoreDateOrderValid(earlier: string, later: string): boolean {
  const earlierPrecision = classifyStoreDate(earlier);
  const laterPrecision = classifyStoreDate(later);
  if (earlierPrecision === 'none' || laterPrecision === 'none') return true;
  if (earlierPrecision === 'dayMonthOnly' || laterPrecision === 'dayMonthOnly') return true;
  if (earlierPrecision === 'full' && laterPrecision === 'full') return later > earlier;
  return later.substring(0, 4) >= earlier.substring(0, 4);
}

/**
 * True when two StoreDates agree on every part that BOTH of them specify.
 * '19850000' agrees with '19850415' (same year, no day/month claimed); '19860000' does not.
 * Used to decide whether two half-known dates are in conflict or merely differently precise.
 */
export function storeDatesAgree(a: string, b: string): boolean {
  const precisionA = classifyStoreDate(a);
  const precisionB = classifyStoreDate(b);
  if (precisionA === 'none' || precisionB === 'none') return false;

  const yearsAgree = precisionA === 'dayMonthOnly' || precisionB === 'dayMonthOnly'
    || a.substring(0, 4) === b.substring(0, 4);
  const dayMonthAgree = precisionA === 'yearOnly' || precisionB === 'yearOnly'
    || a.substring(4) === b.substring(4);
  return yearsAgree && dayMonthAgree;
}

export function getDifferenceInHours(date1: Date, date2: Date): number {
  return differenceInHours(date1, date2);
}

/**
 * Returns the weekday of a date.
 * @param date 
 * @returns 7 for Sunday, 1 for Monday, 2 for Tuesday, etc.
 */
export function getWeekday(date: Date | number): number {
  return getISODay(date);
}

export function getWeekdayI18nKey(storeDate: string, shortWeekday = true): string {
  const date = parseDate(storeDate, DateFormat.StoreDate, false);
  const sub = shortWeekday ? 'weekday.abbreviation' : 'weekday.name';
  if (!date) return '';
  switch(getWeekday(date)) {
    case 1: return `@calendar/calevent/feature.${sub}.monday`;
    case 2: return `@calendar/calevent/feature.${sub}.tuesday`;
    case 3: return `@calendar/calevent/feature.${sub}.wednesday`;
    case 4: return `@calendar/calevent/feature.${sub}.thursday`;
    case 5: return `@calendar/calevent/feature.${sub}.friday`;
    case 6: return `@calendar/calevent/feature.${sub}.saturday`;
    case 7: return `@calendar/calevent/feature.${sub}.sunday`;
    default:
      warn('date.util/getWeekdayI18nKey: invalid weekday: ' + storeDate);
      return '';
  }
}

/* ------------------- date format validations ----------------------- */
/**
 * Checks the content of a date field.
 * Returns either true if all checks were successful.
 * @param fieldName the name of the field (for logging purpose only)
 * @param value the value to check
 * @param dateFormat the required date format of the value
 * @param isStrict for optional fields the field may be empty
 */
export function checkDate(fieldName: string, value: string, dateFormat: DateFormat, minYear: number, maxYear: number, isStrict: boolean): boolean {
    const date = parseDate(value, dateFormat, isStrict);
    if (!date) {
        // parseDate returns null both for an empty value and for an unparseable one — only
        // the empty case may pass when the field is optional.
        if (!value || value.length === 0) {
            if (isStrict === false) return true;
            warn(`date.util/checkDate: date ${fieldName} is mandatory`);
            return false;
        }
        warn(`date.util/checkDate: date ${fieldName} is not valid`);
        return false;
    }
    if (checkYearRange(extractFromDate(date, DatePart.Year), minYear, maxYear) === true) {
        return true;
    } else {
        warn(`date.util/checkDate: date ${fieldName} is out of range`);
        return false;
    }
}

/* ------------------- date checks for relationships ----------------------- */
/**
 * Checks whether an object with a validity period from startDate to endDate is ongoing.
 * 'Ongoing' means that the validity period has not yet ended, not in the past nor future.
 * 
 * @param endDate the end of the validity period, can be END_FUTURE_DATE_STR
 * @returns true if the validity period is ongoing, false otherwise
 */
export function isOngoing(endDate: string): boolean {
  return endDate === END_FUTURE_DATE_STR;
}

/**
 * Checks whether an object with a validity period from startDate to endDate is valid at a given date (refDate).
 * @param startDate the start of the validity period
 * @param endDate the end of the validity period, can be END_FUTURE_DATE_STR
 * @param refDate the reference date to check the validity against, default is to check against today
 * @returns true if the refDate is between startDate and endDate, false otherwise
 */
export function isValidAt(startDate: string, endDate: string, refDate = getTodayStr()): boolean {
  if (startDate.length === 0) { // no startDate
    if (endDate === END_FUTURE_DATE_STR || endDate.length === 0) return true;
    return isAfterDate(endDate, refDate);
  } else { // valid startDate
    if (isAfterDate(startDate, refDate)) return false;
    // now, startDate is equal or before refDate
    if (endDate === END_FUTURE_DATE_STR) return true;
    return isAfterDate(endDate, refDate);  
  }
}

/**
 * Validates whether the given year is between the configured min and max values.
 * @param year the given year in number format
 */
export function checkYearRange(year: unknown, minYear: number, maxYear: number): boolean {
    if (!year) die('date.util/checkYearRange: invalid year');
    if (typeof year !== 'number') die('date.util/checkYearRange: year must be a number');
    return year >= minYear && year <= maxYear;
}

/* ------------------- date calculations ----------------------- */
/**
 * Returns the year of a date as a number. 
 * @param yearDiff returns the year(s) before the current year; default is to return the current year.
 */
export function getYear(yearDiff = 0): number {
    return new Date().getFullYear() + yearDiff;
}

export function getYearFromDate(date: string, dateFormat = DateFormat.StoreDate): number {
  const _yearStr = convertDateFormatToString(date, dateFormat, DateFormat.Year, false);    // yyyy
  return parseInt(_yearStr, 10);
}

export function getStartOfYear(yearDiff = 0): number {
    return getYear(yearDiff) * 10000 + 101;
}

export function getEndOfYear(yearDiff = 0): number {
    return getYear(yearDiff) * 10000 + 1231;
}

/**
 * Calculates the difference in years between two dates provided as strings.
 *
 * @param date1 - The first date as a string in the specified date format.
 * @param dateFormat - (Optional) The date format used for parsing and formatting dates. Default is StoreDate.
 * @param date2 - (Optional) The second date as a string in the specified date format. If not provided, the current date is used.
 *
 * @returns The difference in years between the two dates. A positive value indicates date2 is later than date1, and a negative value indicates date2 is earlier than date1.
 */
export function getYearDiff(date1: string, dateFormat = DateFormat.StoreDate, date2?: string): number {
  date2 = date2 || getTodayStr(dateFormat); // use default for undefined or empty string
  const _year1 = Number(convertDateFormat(date1, dateFormat, DateFormat.Year))
  const _year2 = Number(convertDateFormat(date2, dateFormat, DateFormat.Year))
  return _year2 - _year1;
}

/**
 * Compare two dates and return 1 if the first date is after the second, -1 if the first date is before the second, and 0 if they are equal.
 * @param date1 first date
 * @param date2 second date
 * @param dateFormat the date format of the two dates (default is StoreDate = YYYYMMDD)
 * @returns -1, 0 or 1
 */
export function compareDate(date1: string, date2: string, dateFormat = DateFormat.StoreDate): number {
  if (date1 === END_FUTURE_DATE_STR) return 1;
  if (date2 === END_FUTURE_DATE_STR) return -1;
  const date1Parsed = parseDate(date1, dateFormat, false) ?? die('date.util/compareDate: invalid date ' + date1);
  const date2Parsed = parseDate(date2, dateFormat, false) ?? die('date.util/compareDate: invalid date ' + date2);
  return compareAsc(date1Parsed, date2Parsed);
}

/**
 * Add number a duration to a given store date.
 * see https://date-fns.org/v3.3.1/docs/add
 * 
 * @param the date to add days to in dateFormat format
 * @param duration the date-fns duration object, e.g. { days: 1} for one day (years, months, weeks, days, hours, minutes, seconds) 
 * @param dateFormat the date format of the given date (default is StoreDate = YYYYMMDD), the function accepts a date in this format 
 * and returns the new date in the same format.
 * @returns a new storeDate with the added days in dateFormat format
 */
export function addDuration(storeDate: string, duration: Duration, dateFormat = DateFormat.StoreDate): string {
  const date = parseDate(storeDate, dateFormat, false) ?? die('date.util/addDays: invalid date ' + storeDate);
  const dateAfterDuration = add(date, duration);
  return format(dateAfterDuration, dateFormat);
}

/**
 * Subtract number a duration to a given store date.
 * see https://date-fns.org/v3.3.1/docs/sub
 * 
 * @param the date to subtract days from in dateFormat format
 * @param duration the date-fns duration object, e.g. { days: 1} for one day (years, months, weeks, days, hours, minutes, seconds) 
 * @param dateFormat the date format of the given date (default is StoreDate = YYYYMMDD), the function accepts a date in this format 
 * and returns the new date in the same format.
 * @returns a new storeDate with the subtracted days in dateFormat format
 * example: to calculate a date that always starts 30 days before today: subDuration(getTodayStr(), { days: 30})
 */
export function subDuration(storeDate: string, duration: Duration, dateFormat = DateFormat.StoreDate): string {
  const date = parseDate(storeDate, dateFormat, false) ?? die('date.util/subDuration: invalid date ' + storeDate);
  const dateAfterDuration = sub(date, duration);
  return format(dateAfterDuration, dateFormat);
}

/**
 * Same as daily addDuration, but without the weekends.
 * The duration is always 1 business day.
 * @param storeDate
 * @param days number of days to add, default is 1 business day
 * @param dateFormat 
 * @returns 
 */
export function addWorkDays(storeDate: string, days = 1, dateFormat = DateFormat.StoreDate): string {
  const date = parseDate(storeDate, dateFormat, false) ?? die('date.util/addDays: invalid date ' + storeDate);
  const dateAfterDuration = addBusinessDays(date, days);
  return format(dateAfterDuration, dateFormat);
}

const ZURICH_DAY = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Zurich', year: 'numeric', month: '2-digit', day: '2-digit' });

/**
 * The calendar day of `now` in Europe/Zurich as StoreDate (`yyyyMMdd`). Cloud Functions run in UTC,
 * where getTodayStr() still returns yesterday between 00:00 and 01:00/02:00 Zurich time; every
 * function-side "today" that decides what is current (residences, a video's year folder) uses this.
 */
export function zurichStoreDate(now: Date = new Date()): string {
  return ZURICH_DAY.format(now).replace(/-/g, '');
}

const ZURICH_DATETIME = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Zurich',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/**
 * The wall clock of `now` in Europe/Zurich as StoreDateTime (`yyyyMMddHHmmss`). Cloud Functions run
 * in UTC; calevent dates and times are Zurich wall clock, so "now" must be compared in the same frame.
 */
export function zurichStoreDateTime(now: Date = new Date()): string {
  const parts: Record<string, string> = {};
  for (const p of ZURICH_DATETIME.formatToParts(now)) parts[p.type] = p.value;
  return `${parts['year']}${parts['month']}${parts['day']}${parts['hour']}${parts['minute']}${parts['second']}`;
}

export function getTodayStr(dateFormat = DateFormat.StoreDate, yearDiff = 0): string {
    const date = new Date();
    date.setFullYear(getYear(yearDiff));
    return format(date, dateFormat);
}

/**
 * Get the current time.
 * @returns the current time in HH:MM format
 */
export function getCurrentTime(): string {
    return format(new Date(), DateFormat.Time);
}

/**
 * Simplified version of addDuration explicitely for time. Default is to add 1 hour to the current time.
 * @param time  the time to add hours to in HH:MM format
 * @param hours the number of hours to add
 * @param minutes the number of minutes to add
 * @returns the new time in HH:MM format
 */
export function addTime(time?: string, hours = 1, minutes = 0): string {
  if (!time || time.length !== 5) return '';    // time is optional
  const date = parse(time, DateFormat.Time, new Date());
  if (!date) die('date.util/addTime: invalid time ' + time);
  const dateAfterDuration = add(date, { hours, minutes });
  return format(dateAfterDuration, DateFormat.Time);
}

/**
 * This method calculates the number of calendar days until the next birthday of the given birthdate.
 * @param storeDate the birthdate in DateFormat.StoreDate format
 * @returns the number of calendar days until the next birthday
 */
export function getBirthdayDiff(storeDate: string): number {
    const monthDay = storeDate.substring(4);
    // today's birthday is today's (0), not next year's (365) — a birthday list starts with it
    let year = Number(getTodayStr(DateFormat.Year));
    if (String(year) + monthDay < getTodayStr(DateFormat.StoreDate)) year++;
    const _nextBirthdate = parseDate(String(year) + shiftLeapDay(monthDay, year), DateFormat.StoreDate);
    return !_nextBirthdate ? -1 : differenceInCalendarDays(_nextBirthdate, new Date());
}

/**
 * House convention: a 29 February birthday is observed on 28 February in a non-leap year.
 * Without this the strict parse of e.g. '20260229' fails and the person drops off the list.
 */
function shiftLeapDay(monthDay: string, year: number): string {
    return monthDay === '0229' && !isLeapYear(new Date(year, 0, 1)) ? '0228' : monthDay;
}

/**
 * Returns the number of days between two dates.
 * @param fromDate the start date in StoreDate format
 * @param toDate the end date in StoreDate format
 * @returns the number of days between fromDate and toDate
 */
export function getDayDiff(fromDate: string, toDate: string): number {
    const fromStoreDate = parseDate(fromDate, DateFormat.StoreDate);
    const toStoreDate = parseDate(toDate, DateFormat.StoreDate);
    return !fromStoreDate || !toStoreDate ? -1 : differenceInCalendarDays(toStoreDate, fromStoreDate);
}

/**
 * Check if a date lies in the past, i.e. before today. Today itself is not past.
 * An empty or unparsable date is not considered past.
 * @param date a date in StoreDate format (i.e. yyyymmdd)
 * @param dateFormat the format of the date (default is StoreDate)
 * @param today today as a StoreDate (default: the local clock). The Cloud Functions run in UTC and
 *   pass their Europe/Zurich day, so they cut off where the app does.
 */
export function isPastDate(date: string, dateFormat = DateFormat.StoreDate, today: string = getTodayStr(DateFormat.StoreDate)): boolean {
    if (!date || date === END_FUTURE_DATE_STR) return false;
    const parsedDate = parseDate(date, dateFormat, false);
    return !!parsedDate && format(parsedDate, 'yyyyMMdd') < today;
}

/**
 * Check if a date is in the future.
 * @param date a date in StoreDate format (i.e. yyyymmdd)
 * @param dateFormat the format of the date (default is StoreDate)
 * @returns true if the date is in the future, false otherwise
 */
export function isFutureDate(date: string, dateFormat = DateFormat.StoreDate): boolean {
    if (date === END_FUTURE_DATE_STR) return true;
    const parsedDate = parseDate(date, dateFormat);
    if (!parsedDate) die('date.util/isFutureDate: could not parse date ' + date);
    return isFuture(parsedDate);
}

/**
 * Returns true if date1 is after date2.
 * @param date1 a date in StoreDate format
 * @param date2 a date in StoreDate format
 * @returns true if date1 is after date2
 */
export function isAfterDate(date1: string, date2:string): boolean {
  // END_FUTURE_DATE_STR is always after any date
  if (date1 === END_FUTURE_DATE_STR) return true;
  const date1StoreDate = parseDate(date1, DateFormat.StoreDate, false);
  const date2StoreDate = parseDate(date2, DateFormat.StoreDate, false);
  if (!date1StoreDate || !date2StoreDate) return false;
  return isAfter(date1StoreDate, date2StoreDate);
}

export function isAfterOrEqualDate(date1: string, date2:string): boolean {
  if (date1?.startsWith(date2)) return true;
  return isAfterDate(date1, date2);
}

export function copyDate(origDate: Date): Date {
    const copiedDate = new Date();
    copiedDate.setTime(origDate.getTime());
    return copiedDate;
}

/**
 * Year-filter sentinel for the rolling window "Demnächst": the last month plus the next three
 * months around today. Like 99 (= all years) it is below 1000, so `yearMatches` lets every event pass —
 * a list that offers it must apply `isInRollingWindow` itself.
 */
export const YEAR_ROLLING_WINDOW = 98;

/**
 * True if the event [startDate, endDate] overlaps the rolling window from one month before `today` to
 * three months after it (both ends inclusive). Dates are StoreDates (yyyymmdd); a missing or invalid
 * endDate counts as a single-day event. Invalid start dates pass, mirroring `yearMatches`.
 */
export function isInRollingWindow(startDate: string, endDate?: string, today = new Date(), monthsBack = 1, monthsAhead = 3): boolean {
  if (!startDate || startDate.length !== 8) return true;
  const toStoreDate = (d: Date) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  // shift by whole months, clamping the day so that e.g. 31 March - 1 month is 28/29 Feb, not 3 March
  const shift = (months: number) => {
    const lastDay = new Date(today.getFullYear(), today.getMonth() + months + 1, 0).getDate();
    return new Date(today.getFullYear(), today.getMonth() + months, Math.min(today.getDate(), lastDay));
  };
  const from = toStoreDate(shift(-monthsBack));
  const to = toStoreDate(shift(monthsAhead));
  const end = endDate && endDate.length === 8 && endDate >= startDate ? endDate : startDate;
  return end >= from && startDate <= to;
}

/**
 * creates an array of years
 * e.g. [2022, 2021, 2020, 2019, 2018, 2017, 2016, 2015]
 * default is to return the eight last years plus the current year and the following year
 * @param startYear 
 * @param numberOfYears 
 * @returns the array of years
 */
export function getYearList(startYear = getYear() + 1, numberOfYears = 10): number[] {
    const yearList: number[] = [];
    for (let i = 0; i < numberOfYears; i++) {
        yearList.push(startYear - i);
    }
    return yearList;
}

export function getFormatFromDateLength(dateStr: string): DateFormat | undefined {
  if (!dateStr || dateStr.length === 0) return undefined;
  switch(dateStr.length) {
    case 4: return DateFormat.Year;
    case 8: return DateFormat.StoreDate;
    case 14: return DateFormat.StoreDateTime;
    default: 
      warn(`date.util/getFormatFromDateLength: date <${dateStr}> has invalid date length ${dateStr.length}; should be 4, 8 or 14.`);
      return undefined;
  }
}

/**
 * Returns a string showing the duration in years between two dates.
 * e.g. 2018 - 2023,  2020 -, ? - 2021
 * Both dates need to be in a stringified format (YEAR, STORE_DATE or STORE_DATETIME).
 * @param fromDate 
 * @param toDate 
 * @param toFormat the format to convert that date to, default is just a year (YYYY).
 */
export function getDuration(fromDate: string, toDate: string, toFormat = DateFormat.Year): string {
  const fromDateStr = convertDateFromAnyFormatToString(fromDate, toFormat);
  const toDateStr = convertDateFromAnyFormatToString(toDate, toFormat);
  if (!fromDateStr) {
    return !toDateStr ? '' : '? - ' + toDateStr;
  } else if (!toDateStr || toDateStr === END_FUTURE_DATE_STR) {
      return fromDateStr + ' - ...';
  } else {
    return fromDateStr + ' - ' + toDateStr;
  }
}

/**
 * Returns a human-readable duration of a same-day event.
 * examples:
 *     20260604 14:00 16:00 ->  04.06.2026 14:00 - 16:00
 *     20260604 14:00       ->. 04.06.2026 14:00 
 * @param startDate a startDate in StoreDate format yyyymmdd
 * @param startTime a startTime in Time format hh:mm
 * @param endTime an optional end time in Time format hh:mm
 */
export function getDurationLabel(startDate: string, startTime: string, endTime?: string): string {
  if (startDate.length === 0) {
    return '';
  }
  const duration = convertDateFormatToString(startDate, DateFormat.StoreDate, DateFormat.ViewDate);
  if (startTime.length !== 5) return duration;
  if (endTime && endTime.length === 5) {
    return duration + ' ' + startTime + ' - ' + endTime;  
  } else {
    return duration + ' ' + startTime;  
  }
}

/**
 * This method helps to fill out the validFrom and validTo dates if the user only inserted one.
 * Typically, a reservation is same day and the user inputs the validFrom plus startTime and endTime.
 * In such a case, if the validTo date is not set, we set the date to the same as validFrom.
 * In contrast, a memership is typically neither terminated nor same day. Therefore, it uses END_FUTURE_DATE_STR.
 * @param validFrom 
 * @param validTo 
 * @returns two strings in an array:  [validFrom, validTo]
 */
export function fixDuration(validFrom: string, validTo: string, sameDay = true): string[] {
  if (sameDay === true) {
    if (validFrom.length > 0) { // we have a valid validFrom date
      return validTo.length === 0 ? [validFrom, validFrom] : [validFrom, validTo];
    } else {
      return validTo.length === 0 ? ['', ''] : [validTo, validTo];
    }  
  } else if (validFrom.length > 0) { // we have a valid validFrom date
      return validTo.length === 0 ? [validFrom, END_FUTURE_DATE_STR] : [validFrom, validTo];
    } else {
      return validTo.length === 0 ? ['', ''] : [validTo, validTo];
    }
}

// yyyyMMdd -> yyyy
export function getYearStrFromDate(date: string): string {
  if (!date || date.length !== 8) die('date.util/getYearStrFromDate: invalid date ' + date);
  return date.substring(0, 4);
}
// yyyyMMdd -> MM
export function getMonthFromDate(date: string): string {
  if (!date || date.length !== 8) die('date.util/getMonthFromDate: invalid date ' + date);
  return date.substring(4, 6);
}

// yyyyMMdd -> dd
export function getDayFromDate(date: string): string {
  if (!date || date.length !== 8) die('date.util/getMonthFromDate: invalid date ' + date);
  return date.substring(6, 8);
}

// 12:15 -> 12
export function getHourFromTime(time: string): string {
  if (!time || time.length !== 5) die('date.util/getHourFromTime: invalid time ' + time);
  return time.substring(0, 2);
}

// 12:15 -> 15
export function getMinutesFromTime(time: string): string {
  if (!time || time.length !== 5) die('date.util/getMinutesFromTime: invalid time ' + time);
  return time.substring(3, 5);
}

 /**
   * Convert a date in StoreDate format yyyymmdd and time hh:mm to ISO date time string yyyy-mm-ddThh:mm:ss
   * @param date a date in StoreDate format yyyymmdd
   * @param time a time in hh:mm or hhmm format
   * @returns the ISO date time string yyyy-mm-ddThh:mm:ss
   */
export function getIsoDateTime(date: string, time: string): string {
  if (!date || date.length !== 8) return '';
  if (!time) return '';
  if (time.length === 4) time = time.slice(0,2) + ':' + time.slice(2,4);
  if (time.length !== 5) return '';
  return `${date.slice(0,4)}-${date.slice(4,6)}-${date.slice(6,8)}T${time || '00:00'}:00`;
  //return getYearStrFromDate(date) + '-' + getMonthFromDate(date) + '-' + getDayFromDate(date) + 'T' + time + ':00';
}

export function calculateRecurringDates(startDate: string, endDate: string, periodicity: string): string[] {
    const dates: string[] = [];
    if (!startDate || startDate.length !== 8) return dates;
    let currentDate = startDate;
    // one more than a series may hold, so callers can still detect an oversized range
    const maxIterations = MAX_DATES_PER_SERIES; // to avoid infinite loops
    let iteration = 0;

    while (currentDate && (endDate === END_FUTURE_DATE_STR || compareDate(currentDate, endDate) <= 0)) {
        dates.push(currentDate);
        iteration++;
        if (iteration > maxIterations) {
            warn('date.util/calculateRecurringDates: maximum iterations reached, stopping to avoid infinite loop');
            break;
        }
        switch (periodicity) {
            case 'daily':
                currentDate = addDuration(currentDate, { days: 1 });
                break;
            case 'workdays':  // daily without weekends
                currentDate = addWorkDays(currentDate, 1);
                break;
            case 'weekly':
                currentDate = addDuration(currentDate, { weeks: 1 });
                break;
            case 'biweekly':
                currentDate = addDuration(currentDate, { weeks: 2 });
                break;
            case 'monthly':
                currentDate = addDuration(currentDate, { months: 1 });
                break;
            case 'quarterly':
                currentDate = addDuration(currentDate, { months: 3 });
                break;
            case 'yearly':
                currentDate = addDuration(currentDate, { years: 1 });
                break;
            default:
                warn(`date.util/calculateRecurringDates: unknown periodicity ${periodicity}, stopping calculation`);
                currentDate = '';
                break;
        }
    }
    return dates;
}

/**
 * Formats the ISO date-time returned by DateTimeSelectModal into the quick-entry
 * token that is inserted into a text input (e.g. after typing '//').
 * A midnight time is treated as "date only" and omitted.
 * @param isoDateTime e.g. '2026-07-19T14:30' or '2026-07-19'
 * @returns e.g. '19.07.2026 14:30' or '19.07.2026'
 */
export function formatDateToken(isoDateTime: string): string {
    const datePart = isoDateTime.substring(0, 10);
    const viewDate = convertDateFormatToString(datePart, DateFormat.IsoDate, DateFormat.ViewDate);
    const timePart = isoDateTime.length >= 16 ? isoDateTime.substring(11, 16) : '00:00';
    return timePart === '00:00' ? viewDate : `${viewDate} ${timePart}`;
}

/**
 * Parse the partial ViewDate forms the person dob/dod fields accept:
 *   '1985'   -> '19850000'  (year only)
 *   '15.04.' -> '00000415'  (birthday, year unknown — the trailing dot is what marks it finished)
 * Returns '' for anything else, including a fragment still being typed ('15.04' has no
 * trailing dot yet) and a complete date, which the caller converts with convertDateFormatToString.
 */
export function parsePartialViewDate(view: string): string {
  const yearOnly = /^(\d{4})$/.exec(view);
  if (yearOnly) {
    const candidate = `${yearOnly[1]}${STORE_DATE_FILLER}`;
    return classifyStoreDate(candidate) === 'yearOnly' ? candidate : '';
  }

  const dayMonth = /^(\d{1,2})\.(\d{1,2})\.$/.exec(view);
  if (dayMonth) {
    const candidate = `${STORE_DATE_FILLER}${dayMonth[2].padStart(2, '0')}${dayMonth[1].padStart(2, '0')}`;
    return classifyStoreDate(candidate) === 'dayMonthOnly' ? candidate : '';
  }

  return '';
}

/**
 * Parse an unpadded full ViewDate — 'd.M.yyyy', 'dd.M.yyyy', 'd.MM.yyyy' or the already-padded
 * 'dd.MM.yyyy' — into a full StoreDate. Sibling to parsePartialViewDate: ChPartialDate (unlike
 * ChAnyDate's maskitoDateOptionsGenerator) does no auto-padding, so a partial-allowed date field
 * can hold a genuinely complete date ('5.4.1985') that never reaches 10 characters. Returns ''
 * for a still-typing fragment, a nonexistent calendar date (29.2.1985 — 1985 is not a leap year;
 * 31.4.1985 — April has 30 days), or a year outside the accepted StoreDate range (deliberately:
 * '15.4.1700' returns '' here even though the pre-existing 10-char branch in date-input.ts still
 * accepts '15.04.1700' — that asymmetry is harmless because partialDateValidations rejects an
 * out-of-range year either way).
 *
 * Deliberately builds the candidate from the regex groups and classifies/validates it directly —
 * same approach as parsePartialViewDate — instead of round-tripping through
 * convertDateFormatToString. date-fns' parse() does NOT reject a nonexistent date: it returns an
 * Invalid Date object, and parseDate only maps the end-future sentinel to null, not an Invalid
 * Date, so convertDateFormatToString's isStrict=false escape hatch never fires and format()
 * throws RangeError: Invalid time value.
 *
 * classifyStoreDate alone is not enough: it is a STRUCTURAL check only and treats Feb 29 as
 * valid in every year (see its own doc comment — '19850229' classifies as 'full'), so a genuine
 * full date also needs isValidPartialStoreDate's real-calendar check. Neither call reaches
 * format() — isValidPartialStoreDate's checkDate only calls date-fns' isValid() — so nothing
 * here can throw.
 */
export function parseFullViewDate(view: string): string {
  const match = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(view);
  if (!match) return '';
  const [, day, month, year] = match;
  const candidate = `${year}${month.padStart(2, '0')}${day.padStart(2, '0')}`;
  return classifyStoreDate(candidate) === 'full' && isValidPartialStoreDate(candidate) ? candidate : '';
}

/**
 * Render a partial StoreDate back into its ViewDate form — the inverse of
 * parsePartialViewDate. Returns '' for anything that is not partial; a full date goes
 * through convertDateFormatToString instead.
 */
export function formatPartialStoreDate(storeDate: string): string {
  switch (classifyStoreDate(storeDate)) {
    case 'yearOnly':
      return storeDate.substring(0, 4);
    case 'dayMonthOnly':
      return `${storeDate.substring(6, 8)}.${storeDate.substring(4, 6)}.`;
    default:
      return '';
  }
}

/**
 * The day's sun times: '07:12–17:22', location-local as stored. Empty when a time is missing or
 * both are equal (entries saved before polar days were recognised hold '00:00' twice).
 */
export function sunTimesRange(weather: { sunrise?: string; sunset?: string } | undefined): string {
  if (!weather?.sunrise || !weather.sunset || weather.sunrise === weather.sunset) return '';
  return `${weather.sunrise}–${weather.sunset}`;
}

/** The day's sun times as one line of plain text: '☀ 07:12–17:22', empty like `sunTimesRange`. */
export function sunTimesLine(weather: { sunrise?: string; sunset?: string } | undefined): string {
  const range = sunTimesRange(weather);
  return range ? `☀ ${range}` : '';
}
