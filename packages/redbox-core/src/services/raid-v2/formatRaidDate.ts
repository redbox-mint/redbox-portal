import { types } from 'node:util';
import luxon = require('luxon');
import DateTime = luxon.DateTime;
import type { DateTimeJSOptions } from 'luxon' with { 'resolution-mode': 'require' };

const calendarOptions: DateTimeJSOptions = {
  zone: 'utc',
  locale: 'en-US',
  numberingSystem: 'latn',
};
const dateUnits = {
  year: ['year', 'years', 'y'],
  month: ['month', 'months', 'M'],
  day: ['day', 'days', 'd'],
  date: ['date', 'dates', 'D'],
  hour: ['hour', 'hours', 'h'],
  minute: ['minute', 'minutes', 'm'],
  second: ['second', 'seconds', 's'],
  millisecond: ['millisecond', 'milliseconds', 'ms'],
};
const unitByAlias = new Map(
  Object.entries(dateUnits).flatMap(([unit, aliases]) => aliases.map(alias => [alias, unit] as const))
);
type DatePart = number | '' | false | null | undefined;

function calendarSurrogate(year: number): number {
  return year >= 0 && year < 100 ? year + 400 : year;
}

function nextDayAtMidnight(date: DateTime): DateTime {
  // The former helper advances 24:00 inside the surrogate and then restores
  // the input year, even when the surrogate advanced across New Year's Eve.
  const year = date.year;
  const surrogate = calendarSurrogate(year);
  return surrogate === year ? date.plus({ days: 1 }) : date.set({ year: surrogate }).plus({ days: 1 }).set({ year });
}

function localMillis(date: DateTime): number {
  // Use Date's local-time disambiguation for the repeated hour at the end of DST.
  return date.isValid ? new Date(date.toISO({ includeOffset: false })!).getTime() : NaN;
}

function parseParts(parts: readonly DatePart[]): number {
  if (parts.some(part => typeof part === 'number' && !Number.isFinite(part))) return NaN;
  // The end-of-day form 24:00 requires zero or absent sub-hour parts.
  if (parts[3] === 24 && parts.slice(4).some(part => part != null && part !== 0)) return NaN;
  const now = new Date(Date.now());
  const [year, month, day, hour, minute, second, millisecond] = parts.map(part =>
    part == null ? undefined : Number(part)
  );
  const endOfDay = hour === 24;
  const date = DateTime.fromObject(
    {
      year: year ?? now.getFullYear(),
      month: month != null ? month + 1 : year == null ? now.getMonth() + 1 : 1,
      day: day ?? (year == null && month == null ? now.getDate() : 1),
      hour: endOfDay ? 0 : hour,
      minute,
      second,
      millisecond,
    },
    { zone: 'utc' }
  );
  return localMillis(endOfDay ? nextDayAtMidnight(date) : date);
}

// The legacy helper distinguishes basic and extended ISO forms. A time is
// valid after a complete calendar, ordinal, or week date.
const extendedIso =
  /^((?:[+-]\d{6}|\d{4})-\d{2}-\d{2}|\d{4}-(?:W\d{2}-\d|\d{3}|W\d{2}|\d{2}))(?:(T| )(\d{2}(?::\d{2}(?::\d{2}(?:[.,]\d+)?)?)?)(Z|\s+Z|[+-]\d{2}(?::?\d{2})?)?)?$/;
const basicIso =
  /^([+-]\d{10}|\d{4}(?:\d{4}|W\d{3}|\d{3}|W\d{2}|\d{2})?)(?:(T| )(\d{2}(?:\d{2}(?:\d{2}(?:[.,]\d+)?)?)?)(Z|\s+Z|[+-]\d{2}(?::?\d{2})?)?)?$/;
const completeIsoDate = /^(?:[+-]\d{6}-?\d{2}-?\d{2}|\d{4}(?:-?\d{2}-?\d{2}|-?W\d{2}-?\d|-?\d{3}))$/;
const isoWeekDate = /^(\d{4})-?W(\d{2})(?:-?(\d))?$/;

function parseIsoDate(date: string, time?: string, zone?: string): number | undefined {
  const isoWeek = isoWeekDate.exec(date);
  if (isoWeek) {
    const [, year, weekText, weekdayText = '1'] = isoWeek;
    const week = Number(weekText);
    const weekday = Number(weekdayText);
    if (week < 1 || week > weeksInYear(Number(year), 1, 4) || weekday < 1 || weekday > 7) return NaN;
  }
  if (time && !completeIsoDate.test(date)) return undefined;

  const endOfDay = time !== undefined && time.startsWith('24');
  const clock = endOfDay ? `00${time.slice(2)}` : time;
  const iso = clock ? `${date}T${clock}${zone?.trimStart() ?? ''}` : date;
  const parsed = DateTime.fromISO(iso, { zone: 'utc', setZone: true });
  if (parsed.invalidReason === 'unparsable') return undefined;
  if (!parsed.isValid) return NaN;
  const offset = /([+-])\d{2}(?::?(\d{2}))?$/.exec(zone ?? '');
  if (offset && (Number(offset[2]) > 59 || Math.abs(parsed.offset) > (offset[1] === '+' ? 14 : 12) * 60)) return NaN;
  if (endOfDay && (parsed.minute !== 0 || parsed.second !== 0 || parsed.millisecond !== 0)) return NaN;
  const result = endOfDay ? nextDayAtMidnight(parsed) : parsed;
  return zone ? result.toMillis() : localMillis(result);
}

const rfc2822 =
  /^(?:(Mon|Tue|Wed|Thu|Fri|Sat|Sun),?\s)?(\d{1,2})\s(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s(\d{2,4})\s(\d{2}):(\d{2})(?::(\d{2}))?\s(UT|GMT|[ECMP][SD]T|[Zz]|[+-]\d{4})$/;
const rfcMonths = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const rfcWeekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const rfcOffsets: Readonly<Record<string, number>> = {
  EDT: -240,
  EST: -300,
  CDT: -300,
  CST: -360,
  MDT: -360,
  MST: -420,
  PDT: -420,
  PST: -480,
};

function parseRfcDate(input: string): number | undefined {
  const rfcInput = input
    .replace(/\([^()]*\)|[\n\t]/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();
  const match = rfc2822.exec(rfcInput);
  if (!match) return undefined;
  const [, weekday, dayText, monthText, yearText, hourText, minuteText, secondText = '0', zone] = match;
  const rawYear = Number(yearText);
  const year = rawYear < 50 ? 2000 + rawYear : rawYear < 1000 ? 1900 + rawYear : rawYear;
  const month = rfcMonths.indexOf(monthText);
  const day = Number(dayText);
  // The former helper checks weekdays using the process's local calendar.
  if (weekday && new Date(year, month, day).getDay() !== rfcWeekdays.indexOf(weekday)) return NaN;
  const hour = Number(hourText);
  if (hour > 23) return NaN;
  const date = DateTime.utc(year, month + 1, day, hour, Number(minuteText), Number(secondText));
  const numericOffset = Number(zone);
  const minutes = Number.isNaN(numericOffset)
    ? (rfcOffsets[zone] ?? 0)
    : Math.trunc(numericOffset / 100) * 60 + (numericOffset % 100);
  return date.toMillis() - minutes * 60_000;
}

function parseString(input: string): number {
  if (input === '') return NaN;
  const serialized = /^\/?Date\((-?\d+)/i.exec(input);
  if (serialized) return Number(serialized[1]);

  const trimmed = input.trimStart();
  const isoMatch = extendedIso.exec(trimmed) ?? basicIso.exec(trimmed);
  const iso = isoMatch && parseIsoDate(isoMatch[1], isoMatch[3], isoMatch[4]);
  return iso ?? parseRfcDate(input) ?? Date.parse(input);
}

function parseDate(input: unknown): number {
  if (input === undefined) return Date.now();
  if (input === null) return NaN;
  if (types.isDate(input)) return Date.prototype.getTime.call(input);
  if (typeof input === 'number' || types.isNumberObject(input)) return Number(input);
  if (typeof input === 'string') return parseString(input);
  if (Array.isArray(input)) {
    // Components within the array's length must parse, including holes.
    return input.length
      ? parseParts(Array.from(input.slice(0, 7), value => Number.parseInt(String(value), 10)))
      : Date.now();
  }
  if (Object.prototype.toString.call(input) === '[object Object]') {
    const object = input as Record<string, unknown>;
    if (Object.getOwnPropertyNames(object).length === 0) return Date.now();
    const units: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(object)) {
      const unit = unitByAlias.get(key) ?? unitByAlias.get(key.toLowerCase());
      if (unit !== undefined) units[unit] = value;
    }
    const { year, month, day, date, hour, minute, second, millisecond } = units;
    return parseParts(
      [year, month, day === undefined ? date : day, hour, minute, second, millisecond].map(value =>
        value == null || value === false || value === '' ? value : Number.parseInt(String(value), 10)
      )
    );
  }
  return Date.parse(String(input));
}

const englishFormats: Readonly<Record<string, string>> = {
  LT: 'h:mm A',
  LTS: 'h:mm:ss A',
  L: 'MM/DD/YYYY',
  LL: 'MMMM D, YYYY',
  LLL: 'MMMM D, YYYY h:mm A',
  LLLL: 'dddd, MMMM D, YYYY h:mm A',
  l: 'M/D/YYYY',
  ll: 'MMM D, YYYY',
  lll: 'MMM D, YYYY h:mm A',
  llll: 'ddd, MMM D, YYYY h:mm A',
};

const luxonTokens: Readonly<Record<string, string>> = {
  M: 'L',
  MM: 'LL',
  MMM: 'LLL',
  MMMM: 'LLLL',
  D: 'd',
  DD: 'dd',
  ddd: 'ccc',
  dddd: 'cccc',
  a: 'a',
  A: 'a',
  H: 'H',
  HH: 'HH',
  h: 'h',
  hh: 'hh',
  Hmm: 'Hmm',
  Hmmss: 'Hmmss',
  hmm: 'hmm',
  hmmss: 'hmmss',
  m: 'm',
  mm: 'mm',
  s: 's',
  ss: 'ss',
  E: 'c',
};

const formatTokens =
  /\[[^\[]*\]|\\e|\\?(?:eHHmm|[Hh]mm(?:ss)?|Mo|M{1,4}|DDDo|Do|D{1,4}|do|d{1,4}|w[ow|]?|W[oW|]?|Qo?|N{1,5}|YYYYYY|YYYYY|YYYY|YY|y{2,4}|yo?|gg(?:ggg?)?|GG(?:GGG?)?|e|E|a|A|hh?|HH?|kk?|mm?|ss?|S{1,9}|x|X|zz?|ZZ?|.)/g;

function pad(value: number, length: number, signed = false): string {
  const sign = value >= 0 ? (signed ? '+' : '') : '-';
  return sign + String(Math.abs(value)).padStart(length, '0');
}

function ordinal(value: number): string {
  const suffix = Math.trunc((value % 100) / 10) === 1 ? 'th' : (['th', 'st', 'nd', 'rd'][value % 10] ?? 'th');
  return value + suffix;
}

const millisecondsPerDay = 86_400_000;

function localMidnight(year: number, month: number, day: number): number {
  // Avoid Date's 1900 offset for years 0 through 99 using a full Gregorian cycle.
  if (year >= 0 && year < 100) {
    return new Date(year + 400, month, day).getTime() - 146_097 * millisecondsPerDay;
  }
  return new Date(year, month, day).getTime();
}

function firstWeekStart(year: number, firstWeekday: number, januaryAnchor: number): number {
  const anchorWeekday = new Date(Date.UTC(calendarSurrogate(year), 0, januaryAnchor)).getUTCDay();
  return januaryAnchor - ((anchorWeekday - firstWeekday + 7) % 7);
}

function weeksInYear(year: number, firstWeekday: number, januaryAnchor: number): number {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const thisStart = firstWeekStart(year, firstWeekday, januaryAnchor);
  const nextStart = firstWeekStart(year + 1, firstWeekday, januaryAnchor);
  return ((leap ? 366 : 365) + nextStart - thisStart) / 7;
}

function weekOfYear(year: number, ordinalDay: number, firstWeekday: number, januaryAnchor: number) {
  const week = Math.floor((ordinalDay - firstWeekStart(year, firstWeekday, januaryAnchor)) / 7) + 1;
  if (week < 1) return { year: year - 1, week: week + weeksInYear(year - 1, firstWeekday, januaryAnchor) };
  const weekCount = weeksInYear(year, firstWeekday, januaryAnchor);
  if (week > weekCount) return { year: year + 1, week: week - weekCount };
  return { year, week };
}

function formatToken(date: DateTime, instant: Date, ordinalDay: number, hasEra: boolean, token: string): string {
  if (token.startsWith('[') && token.endsWith(']')) return token.slice(1, -1);
  if (token.startsWith('\\')) return token.replace(/\\/g, '');
  if (luxonTokens[token]) {
    const formatted = date.toFormat(luxonTokens[token]);
    return token === 'a' ? formatted.toLowerCase() : formatted;
  }

  const weekday = date.weekday % 7;
  const year = instant.getFullYear();
  const eraYear = year > 0 || !hasEra ? year : 1 - year;
  switch (token) {
    case 'Y':
      return year > 9999 ? `+${year}` : pad(year, 4);
    case 'YY':
      return pad(year % 100, 2);
    case 'YYYY':
    case 'YYYYY':
    case 'YYYYYY':
      return pad(year, token.length, token.length === 6);
    case 'y':
    case 'yy':
    case 'yyy':
    case 'yyyy':
      return pad(eraYear, token.length);
    case 'yo':
      return ordinal(eraYear);
    case 'N':
    case 'NN':
    case 'NNN':
    case 'NNNNN':
      return hasEra ? (year > 0 ? 'AD' : 'BC') : '';
    case 'NNNN':
      return hasEra ? (year > 0 ? 'Anno Domini' : 'Before Christ') : '';
    case 'Mo':
      return ordinal(date.month);
    case 'Do':
      return ordinal(date.day);
    case 'DDD':
      return String(ordinalDay);
    case 'DDDD':
      return pad(ordinalDay, 3);
    case 'DDDo':
      return ordinal(ordinalDay);
    case 'do':
      return ordinal(weekday);
    case 'd':
    case 'e':
      return String(weekday);
    case 'dd':
      return date.toFormat('ccc').slice(0, 2);
    case 'eHHmm':
      return weekday + date.toFormat('HHmm');
    case 'Q':
      return String(date.quarter);
    case 'Qo':
      return ordinal(date.quarter);
    case 'w':
    case 'W':
    case 'ww':
    case 'WW':
    case 'wo':
    case 'Wo':
    case 'gg':
    case 'gggg':
    case 'ggggg':
    case 'GG':
    case 'GGGG':
    case 'GGGGG': {
      const iso = token[0] === 'W' || token[0] === 'G';
      const { year: weekYear, week } = weekOfYear(year, ordinalDay, iso ? 1 : 0, iso ? 4 : 1);
      if (token.length === 1) return String(week);
      if (token.endsWith('o')) return ordinal(week);
      if (token === 'ww' || token === 'WW') return pad(week, 2);
      return pad(token.length === 2 ? weekYear % 100 : weekYear, token.length);
    }
    case 'k':
    case 'kk':
      return pad(date.hour || 24, token.length);
    case 'X':
      return String(Math.floor(instant.getTime() / 1000));
    case 'x':
      return String(instant.getTime());
    case 'Z':
    case 'ZZ': {
      const offset = -instant.getTimezoneOffset();
      const hours = Math.trunc(Math.abs(offset) / 60);
      const minutes = Math.abs(offset) % 60;
      return (offset < 0 ? '-' : '+') + pad(hours, 2) + (token === 'Z' ? ':' : '') + pad(minutes, 2);
    }
    case 'z':
    case 'zz':
      return '';
    default:
      return /^S+$/.test(token) ? pad(date.millisecond, 3).padEnd(token.length, '0').slice(0, token.length) : token;
  }
}

function renderDate(instant: Date, format: string): string {
  const year = instant.getFullYear();
  const month = instant.getMonth();
  const day = instant.getDate();
  const dayStart = localMidnight(year, month, day);
  const yearStart = localMidnight(year, 0, 1);
  // The legacy week tokens count elapsed days between local midnights. Whole
  // days skipped or repeated by a timezone change shift that count.
  const ordinalDay = Math.round((dayStart - yearStart) / millisecondsPerDay) + 1;
  // Read the local wall time from Date so historical offsets keep their seconds.
  // Gregorian weekdays repeat every 400 years. Represent the calendar fields
  // away from the timestamp limit.
  const date = DateTime.fromObject(
    {
      year: 2000 + (year % 400),
      month: month + 1,
      day,
      hour: instant.getHours(),
      minute: instant.getMinutes(),
      second: instant.getSeconds(),
      millisecond: instant.getMilliseconds(),
    },
    calendarOptions
  );
  const expanded = (format || 'YYYY-MM-DDTHH:mm:ssZ').replace(
    /\[[^\[]*\]|\\?(?:LTS|LT|L{1,4}|l{1,4})/g,
    token => englishFormats[token] ?? token
  );
  return expanded
    .match(formatTokens)!
    .map(token => formatToken(date, instant, ordinalDay, !Number.isNaN(dayStart), token))
    .join('');
}

/** Render the Moment-style date patterns used by existing RAiD Handlebars mappings. */
export function formatRaidDate(input: unknown, format: string): string {
  try {
    const instant = new Date(parseDate(input));
    return Number.isNaN(instant.getTime()) ? 'Invalid date' : renderDate(instant, format);
  } catch {
    // Invalid date inputs and format values must not abort a Handlebars mapping.
    return 'Invalid date';
  }
}
