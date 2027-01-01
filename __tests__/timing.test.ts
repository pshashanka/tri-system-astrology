import { describe, it, expect } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { Solar } from 'lunar-javascript';
import { calculateTiming, resolveRange } from '../lib/timing';
import { luckPillarsInRange, natalPillars, tenGod } from '../lib/chinese-timing';
import { STEMS, TEN_GODS, calculateChineseChart } from '../lib/chinese';
import { calculateAllCharts } from '../lib/charts';
import { calculateVedicChart, dateToJD, lahiriAyanamsa } from '../lib/vedic';
import { createMcpServer } from '../mcp/index';

// Reference dates come from Swiss Ephemeris 2.10 (Moshier, Lahiri), not from this code.
const BIRTH = { date: '1990-05-15', time: '14:30', lat: 40.7128, lng: -74.006, timezone: 'America/New_York', gender: 'male' };
const YEAR = { startDate: '2027-01-01', endDate: '2027-12-31' };
const days = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / 86400000;

describe('resolveRange', () => {
  it('defaults to one year from today', () => {
    const r = resolveRange(undefined, undefined, new Date('2027-01-01T20:00:00Z'));
    expect(new Date(r.start).toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(new Date(r.end).toISOString()).toBe('2028-01-01T00:00:00.000Z');
  });
  it.each([
    ['2027-02-30', undefined, 'not a real calendar date'],
    ['Jan 2027', undefined, 'YYYY-MM-DD'],
    ['2027-05-01', '2027-04-01', 'must not be before'],
    ['2027-01-01', '2040-01-01', 'at most 5 years'],
  ])('rejects %s to %s', (a, b, message) => {
    expect(() => resolveRange(a, b)).toThrow(message);
  });
});

describe('ayanamsa', () => {
  it.each([[1950, 23.15874], [1970, 23.43807], [1990, 23.71743], [2027, 24.23428], [2050, 24.55563]])(
    'matches Swiss Ephemeris in %i', (year, expected) => {
      // The reference excludes nutation, which is under 0.005 degrees.
      expect(Math.abs(lahiriAyanamsa(dateToJD(new Date(Date.UTC(year, 0, 1)))) - expected)).toBeLessThan(0.006);
    });
  it('puts dasha dates within a day for an older birth', () => {
    const { sequence } = calculateVedicChart(new Date('1950-03-10T06:30:00Z'), 40, -74).dasha;
    expect(sequence[1].planet).toBe('Mercury');
    expect(days(sequence[1].start, '1952-06-30')).toBeLessThanOrEqual(1);
  });
});

describe('calculateTiming', async () => {
  const r = await calculateTiming({ ...BIRTH, ...YEAR });

  it('dates all three passes of a retrograde series', async () => {
    const long = await calculateTiming({ ...BIRTH, startDate: '2026-06-01', endDate: '2028-12-31' });
    const passes = long.western.transits
      .filter((t) => t.planet === 'Saturn' && t.aspect === 'Square' && t.natalPoint === 'Saturn')
      .flatMap((t) => t.exact);
    expect(passes.map((p) => p.pass)).toEqual([1, 2, 3]);
    expect(passes.map((p) => p.motion)).toEqual(['direct', 'retrograde', 'direct']);
    expect(passes.every((p) => p.of === 3)).toBe(true);
  });
  it('numbers a pass correctly when earlier passes are outside the range', () => {
    const t = r.western.transits.find((x) => x.planet === 'Saturn' && x.natalPoint === 'Venus')!;
    expect(t.exact).toEqual([{ date: '2027-03-01', motion: 'direct', pass: 3, of: 3 }]);
  });
  it('reports a planet that turns back before exact', () => {
    const t = r.western.transits.find((x) => x.planet === 'Pluto' && x.natalPoint === 'Mercury')!;
    expect(t.exact).toEqual([]);
    expect(t.closest.orb).toBeGreaterThan(0);
    expect(t.closest.orb).toBeLessThanOrEqual(1);
  });
  it('finds a Saturn return', async () => {
    const s = await calculateTiming({ ...BIRTH, startDate: '2019-01-01', endDate: '2021-01-01' });
    expect(s.western.transits.some((t) => t.planet === 'Saturn' && t.natalPoint === 'Saturn' && t.aspect === 'Conjunction')).toBe(true);
  });
  it('does not call the birth position a return', async () => {
    const s = await calculateTiming({ ...BIRTH, startDate: '1990-06-01', endDate: '1991-01-01' });
    expect(s.western.transits.some((t) => t.planet === t.natalPoint && t.aspect === 'Conjunction')).toBe(false);
  });

  it('dates dashas and agrees with the birth chart', () => {
    const [d] = r.vedic.dashas!;
    expect([d.mahadasha, d.antardasha]).toEqual(['Jupiter', 'Jupiter']);
    expect(days(d.from, '2026-10-24')).toBeLessThanOrEqual(1);
    const chart = calculateVedicChart(new Date('1990-05-15T18:30:00Z'), BIRTH.lat, BIRTH.lng);
    expect(chart.dasha.sequence.find((m) => m.planet === 'Jupiter')!.start).toBe(d.from);
  });
  it('splits Saturn at its 2027 sidereal ingresses', () => {
    expect(r.vedic.gochara.filter((g) => g.planet === 'Saturn').map((g) => [g.sign, g.from])).toEqual([
      ['Pisces', '2027-01-01'], ['Aries', '2027-06-03'], ['Pisces', '2027-10-20'],
    ]);
  });
  it('marks Sade Sati phases from the Moon', async () => {
    // Sidereal Moon in Aquarius: Saturn in Aquarius, then Pisces.
    const s = await calculateTiming({ date: '2001-01-01', time: '02:00', lat: 40.71, lng: -74.01, timezone: 'America/New_York', startDate: '2025-01-01', endDate: '2025-12-31' });
    expect(s.vedic.gochara.filter((g) => g.planet === 'Saturn').map((g) => g.sadeSati)).toEqual(['second phase', 'third phase']);
  });

  it('changes the annual pillar at Li Chun', () => {
    expect(r.chinese.years.map((y) => y.ganZhi)).toEqual(['Bing Wu', 'Ding Wei']);
    // National Astronomical Observatory of Japan: 10:46 JST on 4 February 2027.
    expect(r.chinese.years[1].from.slice(0, 16)).toBe('2027-02-04T01:46');
  });
  it('relates the year to the natal and luck pillars', () => {
    expect(r.chinese.years[0].relationships).toContainEqual({ type: 'same branch', with: 'natal year' });
    expect(r.chinese.luckPillars.map((l) => l.ganZhi)).toEqual(['Jia Shen', 'Yi You']);
  });

  it('leaves out what an unknown birth time cannot support', async () => {
    const s = await calculateTiming({ ...BIRTH, time: undefined, ...YEAR });
    expect(s.vedic.dashas).toBeNull();
    expect(s.western.transits.some((t) => ['Moon', 'Ascendant', 'Midheaven'].includes(t.natalPoint))).toBe(false);
    expect(s.western.signs.every((x) => x.house === null)).toBe(true);
    expect(s.chinese.years.flatMap((y) => y.relationships).some((x) => x.with === 'natal hour')).toBe(false);
    expect(s.warnings[0]).toContain('No birth time provided');
  });
  it('says when it assumed a gender', async () => {
    const s = await calculateTiming({ ...BIRTH, gender: undefined, ...YEAR });
    expect(s.warnings.some((w) => w.includes('No gender provided'))).toBe(true);
  });
  it('rejects a range before birth', async () => {
    await expect(calculateTiming({ ...BIRTH, startDate: '1980-01-01', endDate: '1980-12-31' })).rejects.toThrow('before the birth date');
  });
});

describe('births near a solar term', () => {
  // Li Chun was 12:40 UTC on 4 February 2000, which is 07:40 in New York.
  const LI_CHUN = { ...BIRTH, date: '2000-02-04' };

  it.each([['07:30', 'Ji Mao', 'Ding Chou'], ['07:50', 'Geng Chen', 'Wu Yin']])('uses the instant of Li Chun for a New York birth at %s', async (time, year, month) => {
    const { charts, warnings } = await calculateAllCharts({ ...LI_CHUN, time });
    expect(charts.chinese.pillars.year.full).toBe(year);
    expect(charts.chinese.pillars.month.full).toBe(month);
    expect(warnings.some((w) => w.includes('solar term'))).toBe(false);
  });
  it('keeps the day and hour pillars on the birth-place clock', () => {
    const local = new Date('2000-02-04T23:30:00Z');
    const beijing = calculateChineseChart(local, 1).pillars;
    const newYork = calculateChineseChart(local, 1, new Date('2000-02-05T04:30:00Z')).pillars;
    expect([newYork.day.full, newYork.hour.full]).toEqual([beijing.day.full, beijing.hour.full]);
  });
  it('starts luck pillars almost at once for a forward birth just before a term', () => {
    // Male, yin year (Ji Mao) runs backward; female runs forward to Li Chun, ten minutes away.
    const local = new Date('2000-02-04T07:30:00Z');
    const utc = new Date('2000-02-04T12:30:00Z');
    const luck = luckPillarsInRange(local, utc, 0, natalPillars(local, utc, true), 0, Date.UTC(2015, 0, 1));
    expect(luck[0].from.slice(0, 7)).toBe('2000-02');
    expect(luck[0].ganZhi).toBe('Wu Yin');
  });
  it('names both possibilities when the birth time is unknown', async () => {
    const s = await calculateTiming({ ...LI_CHUN, time: undefined, ...YEAR });
    const warning = s.warnings.find((w) => w.includes('solar term'))!;
    expect(warning).toContain('Ji Mao and Ding Chou early in the day, Geng Chen and Wu Yin later');
  });
  it('stays quiet for an ordinary birth', async () => {
    const s = await calculateTiming({ ...BIRTH, ...YEAR });
    expect(s.warnings).toEqual([]);
  });
});

describe('births near a time boundary', () => {
  const LONDON = { lat: 51.5, lng: -0.1, timezone: 'Europe/London', gender: 'male' };
  const margin = (warnings: string[]) => warnings.find((w) => w.includes('minutes or less'));

  it('warns in both tools when the hour pillar changes a minute earlier', async () => {
    const birth = { ...BIRTH, time: '15:00' };
    for (const { warnings } of [await calculateAllCharts(birth), await calculateTiming({ ...birth, ...YEAR })]) {
      expect(margin(warnings)).toMatch(/Chinese hour pillar \(.*if born 1 min earlier\)/);
    }
  });
  it('warns when the ascendant or lagna is about to change sign', async () => {
    expect(margin((await calculateAllCharts({ ...LONDON, date: '1958-09-05', time: '16:16' })).warnings))
      .toContain('Western ascendant and houses (Capricorn, but Sagittarius if born 1 min earlier)');
    expect(margin((await calculateAllCharts({ ...LONDON, date: '1967-12-20', time: '13:49' })).warnings))
      .toContain('Vedic lagna and houses (Aries, but Taurus if born 2 min later)');
  });
  it('warns that the Day Master changes at 23:00', async () => {
    const { warnings } = await calculateAllCharts({ ...LONDON, date: '1964-03-15', time: '22:58' });
    expect(margin(warnings)).toContain('Day Master (Gui Hai, but Jia Zi if born 2 min later)');
  });
  it('says nothing about minutes when the time is unknown, and does not report noon as the birth time', async () => {
    const s = await calculateTiming({ ...BIRTH, time: undefined, ...YEAR });
    expect(margin(s.warnings)).toBeUndefined();
    expect(s.birthData.time).toBeNull();
  });
  it('says in calculate_charts too when it assumed a gender', async () => {
    const { warnings } = await calculateAllCharts({ ...BIRTH, gender: undefined });
    expect(warnings.some((w) => w.includes('No gender provided'))).toBe(true);
  });
});

describe('ten gods', () => {
  it('matches the calendar library for 400 consecutive days', () => {
    const keys = Object.keys(STEMS);
    for (let i = 0; i < 400; i++) {
      const d = new Date(Date.UTC(1988, 2, 1 + i, 9));
      const bazi = Solar.fromYmdHms(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), 9, 0, 0).getLunar().getEightChar();
      const { dayStem } = natalPillars(d, new Date(d.getTime() - 8 * 3600000), true);
      expect(tenGod(dayStem, keys.indexOf(bazi.getYearGan()))).toBe(TEN_GODS[bazi.getYearShiShenGan()]);
      expect(tenGod(dayStem, keys.indexOf(bazi.getMonthGan()))).toBe(TEN_GODS[bazi.getMonthShiShenGan()]);
    }
  });
});

describe('calculate_timing over MCP', async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test', version: '1.0.0' });
  await Promise.all([createMcpServer().connect(a), client.connect(b)]);

  it('is listed as read-only', async () => {
    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === 'calculate_timing')!;
    expect(tool.annotations).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  });
  it.each([['with a time', '14:30'], ['without a time', undefined]])('returns output that fits its schema %s', async (_, time) => {
    const res: any = await client.callTool({
      name: 'calculate_timing',
      arguments: { ...BIRTH, time, start_date: '2027-01-01', end_date: '2027-12-31' },
    });
    expect(res.isError).toBeFalsy();
    expect(res.structuredContent.chinese.years).toHaveLength(2);
  });
  it('returns an error for a bad date', async () => {
    const res: any = await client.callTool({ name: 'calculate_timing', arguments: { ...BIRTH, start_date: '2027-02-30' } });
    expect(res.isError).toBe(true);
    expect(res.content[0].text).toContain('not a real calendar date');
  });
});
