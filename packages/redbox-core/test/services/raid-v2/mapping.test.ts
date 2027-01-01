import { sourceDirectory } from '../../support/source-paths.js';
import { expect } from 'chai';
import { Effect, Layer } from 'effect';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { serialize } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { formatRaidDate } from '../../../src/services/raid-v2/formatRaidDate.js';
import { makeMappingLayer } from '../../../src/services/raid-v2/mapping.js';
import { RaidConfigTag, RaidMappingTag, RaidRunContextTag } from '../../../src/services/raid-v2/tags.js';
import type { RaidPublishingConfigData } from '../../../src/configmodels/RaidPublishing.js';
import { raid } from '../../../src/config/raid.config.js';

const config: RaidPublishingConfigData = {
  enabled: true,
  connection: {
    baseUrl: 'https://raid.test',
    token: 'secret',
    timeoutMs: 1000,
    oauth: { url: '', clientId: '', username: '', password: '', timeoutMs: 1000, expirySkewMs: 0 },
    retry: { maxAttempts: 1, baseDelayMs: 1, maxDelayMs: 1, jitter: false, retryOnStatusCodes: [503] },
  },
  durableRetry: { jobName: '', schedule: '', maxAttempts: 0 },
  saveBodyInMeta: true,
  raidFieldName: 'raidUrl',
  orcidBaseUrl: 'https://orcid.org/',
  types: {
    title: { Primary: { id: 'primary', schemaUri: 'title-schema' } },
    contributor: { position: {}, roles: { schemaUri: '', types: {} }, flags: {}, hiearchy: { position: [] } },
    subject: { for: { id: 'for/', schemaUri: 'for-schema' } },
  },
  mapping: {},
};

const runContext = { oid: 'oid-1', brandId: 'brand-1', brandName: 'brand', triggerSource: 'test', attemptCount: 0 };
const base = Layer.merge(Layer.succeed(RaidConfigTag, config), Layer.succeed(RaidRunContextTag, runContext));
const layer = makeMappingLayer().pipe(Layer.provide(base));

function assertRenderedDates(
  timezone: string,
  cases: ReadonlyArray<readonly [input: unknown, format: string, expected: string]>
): void {
  const metadata = Object.fromEntries(cases.map(([input], index) => [`input${index}`, input]));
  const fields = Object.fromEntries(
    cases.map(([, format], index) => [
      `date${index}`,
      {
        dest: `date${index}`,
        engine: 'handlebars',
        template: `{{date record.metadata.input${index} "${format}"}}`,
      },
    ])
  );
  const expected = Object.fromEntries(cases.map(([, , output], index) => [`date${index}`, output]));

  // Start Node in the timezone so unrelated suites cannot affect the native Date zone.
  const cwd = resolve(sourceDirectory(import.meta.dirname), '../../..');
  const actual = execFileSync(
    process.execPath,
    [resolve(sourceDirectory(import.meta.dirname), 'dateMappingFixture.cjs')],
    {
      cwd,
      env: { ...process.env, TZ: timezone },
      input: serialize({ config, runContext, metadata, fields }),
      encoding: 'utf8',
      timeout: 10000,
    }
  );
  expect(JSON.parse(actual)).to.deep.equal(expected);
}

describe('RAiD Effect mapping', () => {
  it('maps typed JSONata values and Handlebars text in declaration order', async () => {
    const program = Effect.gen(function* () {
      const mapper = yield* RaidMappingTag;
      return yield* mapper.map(
        { metadata: { title: 'A title' } },
        {
          title: raid.mapping.dmp.title_text,
          type: { dest: 'title[0].type', engine: 'jsonata', expression: 'types.title.Primary' },
          url: {
            dest: 'alternateUrl[0].url',
            engine: 'handlebars',
            template: 'https://example.test/{{runContext.oid}}',
          },
        },
        {}
      );
    }).pipe(Effect.provide(layer));
    const result = await Effect.runPromise(program);
    expect(result).to.deep.include({
      title: [{ text: 'A title', type: { id: 'primary', schemaUri: 'title-schema' } }],
      alternateUrl: [{ url: 'https://example.test/oid-1' }],
    });
  });

  describe('Handlebars date formatting', function () {
    this.timeout(15000);

    // Expected strings captured from the previous helper with Moment 2.31.0.
    const clock = 'YYYY-MM-DD[T]HH:mm:ss.SSS Z ZZ';
    const offsetInput = '2024-02-29T23:45:00.123456-03:30';
    const date = 'YYYY-MM-DD';
    const time = date + ' HH:mm:ss.SSS';
    const ordinalWeeks = 'DDD DDDD DDDo gggg-ww gg w wo GGGG-WW GG W Wo';

    it('keeps the original date, time, and offset bytes in UTC', () => {
      assertRenderedDates('UTC', [
        [offsetInput, clock, '2024-03-01T03:15:00.123 +00:00 +0000'],
        [offsetInput, '', '2024-03-01T03:15:00+00:00'],
        ['2024-02-29T24:00', clock, '2024-03-01T00:00:00.000 +00:00 +0000'],
        ['2024-02-29', 'YYYY-MM-DD', '2024-02-29'],
        ['2024-02-29', 'YYYYMMDD', '20240229'],
        ['20240229T080000Z', clock, '2024-02-29T08:00:00.000 +00:00 +0000'],
        ['2024-02-29T080000Z', clock, 'Invalid date'],
        ['2024-W09T01:00', clock, 'Invalid date'],
        ['2024-02-30', clock, 'Invalid date'],
        ['2024-12-31T00:00:00+14:01', clock, 'Invalid date'],
        ['Thu, 29 Feb 2024 23:30:00 +0000', clock, '2024-02-29T23:30:00.000 +00:00 +0000'],
        ['Wed, 29 Feb 2024 23:30:00 +0000', clock, 'Invalid date'],
        ['29 Feb 0024 23:30:00 GMT', clock, '2024-02-29T23:30:00.000 +00:00 +0000'],
        [null, clock, 'Invalid date'],
        ['', clock, 'Invalid date'],
        [0, clock, '1970-01-01T00:00:00.000 +00:00 +0000'],
        [-1, 'X x', '-1 -1'],
        [[2024, 1, 29], clock, '2024-02-29T00:00:00.000 +00:00 +0000'],
      ]);
    });

    it('validates RFC 2822 dates before fallback parsing', () => {
      assertRenderedDates('UTC', [
        ['Thu 1 Mar 2024 12:34:56 GMT', time, 'Invalid date'],
        ['Fri 1 Mar 124 12:34:56 GMT', time, '2024-03-01 12:34:56.000'],
        ['Fri 1 Mar (comment) 2024\n\t12:34:56 +0545', time, '2024-03-01 06:49:56.000'],
        ['Fri 29 Feb 24 10:15 EST', time, 'Invalid date'],
        ['Thu 29 Feb 24 10:15 EST', time, '2024-02-29 15:15:00.000'],
        ['Wed 29 Feb 2023 12:34:56 +1100', time, 'Invalid date'],
        ['1 Mar 2024 24:00:00 -0400', time, 'Invalid date'],
        ['1 Mar 2024 12:00:00 +2460', time, '2024-02-29 11:00:00.000'],
        ['1 Mar 049 12:34:56 UT', time, '2049-03-01 12:34:56.000'],
        ['1 Mar 050 12:34:56 Z', time, '1950-03-01 12:34:56.000'],
      ]);
    });

    it('validates ISO week and weekday numbers including in year zero', () => {
      assertRenderedDates('UTC', [
        ['0000-W00', date, 'Invalid date'],
        ['0000W00', date, 'Invalid date'],
        ['0000-W00-0', date, 'Invalid date'],
        ['0000-W00-0T01Z', date, 'Invalid date'],
        ['0000W007', date, 'Invalid date'],
        ['0000W018', date, 'Invalid date'],
        ['2021-W53-7', date, 'Invalid date'],
        ['2020-W53-7', date, '2021-01-03'],
        ['0000-W01', date, '0000-01-03'],
        ['0000W011', date, '0000-01-03'],
        ['0000-000', date, 'Invalid date'],
      ]);
    });

    it('normalizes 24:00 before restoring calendar years 0000 through 0099', () => {
      assertRenderedDates('UTC', [
        ['0000-02-29T24:00', time, '0000-03-01 00:00:00.000'],
        ['0024-02-29T24:00', time, '0024-03-01 00:00:00.000'],
        ['+000000-02-29T24:00', time, '0000-03-01 00:00:00.000'],
        ['00240229T2400', time, '0024-03-01 00:00:00.000'],
        ['0024-02-29T24:00+01:00', time, '0024-02-29 23:00:00.000'],
        ['0000-W01-1T24:00', time, '0000-01-04 00:00:00.000'],
        ['0000W011T24', time, '0000-01-04 00:00:00.000'],
        ['0099-12-31T24:00', time, '0099-01-01 00:00:00.000'],
        ['0024-02-29T24:00:00.0001', time, '0024-03-01 00:00:00.000'],
        ['0024-02-29T24:00:00.001', time, 'Invalid date'],
        [[24, 1, 29, 24], time, '0024-03-01 00:00:00.000'],
        [[99, 11, 31, 24], time, '0099-01-01 00:00:00.000'],
        [{ year: 24, month: 1, day: 29, hour: 24 }, time, '0024-03-01 00:00:00.000'],
      ]);
    });

    it('renders an invalid date for overflowing object and array components', () => {
      const overflowing = '9'.repeat(309);
      assertRenderedDates('UTC', [
        [{ year: overflowing }, date, 'Invalid date'],
        [[overflowing, 1, 29], date, 'Invalid date'],
        [{ second: overflowing }, date, 'Invalid date'],
        [['-' + overflowing], date, 'Invalid date'],
        [{ year: -Infinity }, date, 'Invalid date'],
      ]);
    });

    it('retains epoch milliseconds for boxed numbers and dates from another realm', () => {
      expect(formatRaidDate(Object(0), 'x')).to.equal('0');
      expect(formatRaidDate(Object(1709251200000), 'x')).to.equal('1709251200000');
      expect(formatRaidDate(runInNewContext('new Date(1709251200567)'), 'x')).to.equal('1709251200567');
    });

    it('renders an invalid date when format processing would throw', () => {
      expect(formatRaidDate(0, '\n')).to.equal('Invalid date');
      expect(formatRaidDate(0, 12 as unknown as string)).to.equal('Invalid date');
    });

    it('resolves each object key once and uses date only when day is undefined', () => {
      assertRenderedDates('UTC', [
        [{ y: 2024, m: 45, M: 1, d: 29 }, date + ' HH:mm', '2024-02-29 00:45'],
        [{ y: 2024, M: 1, d: 29 }, date + ' HH:mm', '2024-02-29 00:00'],
        [{ year: 2024, month: 1, day: 29, date: 1 }, date, '2024-02-29'],
        [{ y: 2024, M: 1, D: 1, d: 29 }, date, '2024-02-29'],
        [{ y: 2024, M: 1, D: 29 }, date, '2024-02-29'],
        [{ year: 2024, month: 1, day: undefined, date: 29 }, date, '2024-02-29'],
        [{ year: 2024, month: 1, day: null, date: 29 }, date, '2024-02-01'],
        [{ year: 2024, month: 1, day: '', date: 29 }, date, 'Invalid date'],
        [{ year: 2024, month: 1, date: 29, minute: NaN }, time, 'Invalid date'],
        [
          { YEAR: 2023, years: 2024, MONTHS: 0, M: 1, DAY: 29, H: 2, m: 45, MINUTES: 34, S: 5, MS: 6, W: 1 },
          time,
          '2024-02-29 02:34:05.006',
        ],
        [{ year: 2024, months: 1, days: 29, hour: 24, minute: false }, time, 'Invalid date'],
        [{ year: 2024, months: 1, days: 29, hour: 24, minute: '0' }, time, '2024-03-01 00:00:00.000'],
        [{ year: 2024, MONTH: undefined, hour: 2 }, time, '2024-01-01 02:00:00.000'],
      ]);
    });

    it('defaults omitted trailing components and rejects holes in the supplied array', () => {
      const sparse = (length: number, entries: Record<number, number>) => Object.assign(new Array(length), entries);
      assertRenderedDates('UTC', [
        [[2024], date, '2024-01-01'],
        [[2024, 1], date, '2024-02-01'],
        [[2024, 1, 29, 0], time, '2024-02-29 00:00:00.000'],
        [[2024, undefined, 29], date, 'Invalid date'],
        [sparse(3, { 0: 2024, 2: 29 }), date, 'Invalid date'],
        [sparse(3, { 0: 2024, 1: 1 }), date, 'Invalid date'],
        [sparse(2, { 1: 1 }), date, 'Invalid date'],
        [sparse(1, {}), date, 'Invalid date'],
        [sparse(9, { 0: 2024, 1: 1, 2: 29, 3: 0, 4: 0, 5: 0, 6: 0, 8: 99 }), time, '2024-02-29 00:00:00.000'],
      ]);
    });

    it('uses the local date and resolves both DST transitions in New York', () => {
      assertRenderedDates('America/New_York', [
        [offsetInput, clock, '2024-02-29T22:15:00.123 -05:00 -0500'],
        [new Date('2024-02-29T00:00:00Z'), 'YYYY-MM-DD', '2024-02-28'],
        ['2024-02-29', 'YYYY-MM-DD', '2024-02-29'],
        ['2024-03-10T02:30', clock, '2024-03-10T03:30:00.000 -04:00 -0400'],
        ['2024-11-03T01:30', clock, '2024-11-03T01:30:00.000 -04:00 -0400'],
        ['2024-11-03T01:30-05:00', clock, '2024-11-03T01:30:00.000 -05:00 -0500'],
        ['2024-01-01t00:00:00z', clock, '2023-12-31T19:00:00.000 -05:00 -0500'],
        ['2024-03-11', ordinalWeeks, '71 071 71st 2024-11 24 11 11th 2024-11 24 11 11th'],
        ['2024-11-04', ordinalWeeks, '309 309 309th 2024-45 24 45 45th 2024-45 24 45 45th'],
      ]);
    });

    it('preserves half-hour offsets, literals, locale aliases, and week formats in Adelaide', () => {
      assertRenderedDates('Australia/Adelaide', [
        [offsetInput, clock, '2024-03-01T13:45:00.123 +10:30 +1030'],
        [
          offsetInput,
          'dddd, MMMM Do YYYY [at] h:mm:ss a | L | LT | GGGG-[W]WW-E | X x | S SSSSSS',
          'Friday, March 1st 2024 at 1:45:00 pm | 03/01/2024 | 1:45 PM | 2024-W09-5 | 1709262900 1709262900123 | 1 123000',
        ],
        ['2022-01-01', 'gggg-ww GGGG-WW', '2022-01 2021-52'],
        [{ year: 2024, month: 1, day: 29 }, clock, '2024-02-29T00:00:00.000 +10:30 +1030'],
        ['/Date(0)/', clock, '1970-01-01T09:30:00.000 +09:30 +0930'],
      ]);
    });

    it('counts the skipped and repeated days in Kwajalein for ordinal and week tokens', () => {
      assertRenderedDates('Pacific/Kwajalein', [
        ['1993-08-22', 'DDD gggg-ww', '233 1993-34'],
        ['1993-08-20', ordinalWeeks, '232 232 232nd 1993-34 93 34 34th 1993-33 93 33 33rd'],
        ['1993-08-21', date + ' ' + ordinalWeeks, '1993-08-22 233 233 233rd 1993-34 93 34 34th 1993-33 93 33 33rd'],
        ['1993-08-23', ordinalWeeks, '234 234 234th 1993-35 93 35 35th 1993-33 93 33 33rd'],
        ['1994-01-01', ordinalWeeks, '1 001 1st 1994-01 94 1 1st 1993-52 93 52 52nd'],
        ['1969-09-30T12:00+11:00', ordinalWeeks + ' Z', '273 273 273rd 1969-40 69 40 40th 1969-40 69 40 40th +11:00'],
        ['1969-09-30T12:00-12:00', ordinalWeeks + ' Z', '273 273 273rd 1969-40 69 40 40th 1969-40 69 40 40th -12:00'],
        ['1969-10-01', ordinalWeeks, '275 275 275th 1969-40 69 40 40th 1969-40 69 40 40th'],
        ['1969-10-06', ordinalWeeks, '280 280 280th 1969-41 69 41 41st 1969-41 69 41 41st'],
      ]);
    });

    it('counts the skipped and repeated days in Apia for ordinal and week tokens', () => {
      assertRenderedDates('Pacific/Apia', [
        ['2011-12-29', ordinalWeeks, '363 363 363rd 2011-53 11 53 53rd 2011-52 11 52 52nd'],
        ['2011-12-30', date + ' ' + ordinalWeeks, '2011-12-31 364 364 364th 2011-53 11 53 53rd 2011-52 11 52 52nd'],
        ['2011-12-31', ordinalWeeks, '364 364 364th 2011-53 11 53 53rd 2011-52 11 52 52nd'],
        ['2012-01-01', ordinalWeeks, '1 001 1st 2012-01 12 1 1st 2011-52 11 52 52nd'],
        ['1892-07-04', ordinalWeeks, '186 186 186th 1892-28 92 28 28th 1892-27 92 27 27th'],
        ['1892-07-05', ordinalWeeks, '188 188 188th 1892-28 92 28 28th 1892-27 92 27 27th'],
        ['Fri, 30 Dec 2011 00:00:00 +0000', time, 'Invalid date'],
        ['Sat, 30 Dec 2011 00:00:00 +0000', time, '2011-12-29 14:00:00.000'],
      ]);
    });

    it('uses the correct local and ISO week years across the skipped day in Kiritimati', () => {
      assertRenderedDates('Pacific/Kiritimati', [
        ['1994-12-25', ordinalWeeks, '359 359 359th 1994-53 94 53 53rd 1994-51 94 51 51st'],
        ['1994-12-31', date + ' ' + ordinalWeeks, '1995-01-01 1 001 1st 1995-01 95 1 1st 1994-52 94 52 52nd'],
        ['1995-01-01', ordinalWeeks, '1 001 1st 1995-01 95 1 1st 1994-52 94 52 52nd'],
        ['1995-01-02', ordinalWeeks, '2 002 2nd 1995-01 95 1 1st 1995-01 95 1 1st'],
      ]);
    });
  });

  it('evaluates shared and RAiD-local JSONata functions through the centralized helper', async () => {
    const program = Effect.gen(function* () {
      const mapper = yield* RaidMappingTag;
      return yield* mapper.map(
        { metadata: {} },
        {
          formatted: {
            dest: 'date.startDate',
            engine: 'jsonata',
            expression: '$luxonFormatDate("2026-08-22", "yyyy-LL-dd")',
          },
          subjects: {
            dest: 'subject',
            engine: 'jsonata',
            expression: '$subjects([{"notation":"4601","label":"Applied computing"}], "for")',
          },
        },
        {}
      );
    }).pipe(Effect.provide(layer));

    expect(await Effect.runPromise(program)).to.deep.equal({
      date: { startDate: '2026-08-22' },
      subject: [
        {
          id: 'for/4601',
          schemaUri: 'for-schema',
          keyword: [{ text: 'Applied computing' }],
        },
      ],
    });
  });

  it('ships no RAiD mapping expression that uses dynamic eval', function () {
    const expressions = Object.values(raid.mapping)
      .flatMap(fields => Object.values(fields))
      .map(field => field.expression)
      .filter((expression): expression is string => typeof expression === 'string');

    expect(expressions).not.to.be.empty;
    expect(expressions.filter(expression => /\$eval\s*\(/.test(expression))).to.deep.equal([]);
  });

  it('rejects legacy lodash templates', async () => {
    const program = Effect.gen(function* () {
      const mapper = yield* RaidMappingTag;
      return yield* mapper.map(
        { metadata: {} },
        {
          bad: { dest: 'title', engine: 'handlebars', template: '<%= record.metadata.title %>' },
        },
        {}
      );
    }).pipe(Effect.provide(layer));
    const exit = await Effect.runPromiseExit(program);
    expect(exit._tag).to.equal('Failure');
  });
});
