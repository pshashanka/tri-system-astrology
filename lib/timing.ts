/**
 * Timing for a date range: Western transits, Vedic dashas and gochara, BaZi annual and
 * luck pillars. Conventions and the reasons for them are in docs/timing-spec.md.
 */

import * as Astronomy from 'astronomy-engine';
import { resolveBirth, type BirthData, type ChartInput } from './charts';
import { luckPillarsInRange, natalPillars, annualPillar, type AnnualPillar, type DatedLuckPillar } from './chinese-timing';
import { makeBirthDateTime } from './timezone';
import {
  SIGNS, dateToJD, lahiriAyanamsa, mahadashas, meanLunarNode, subPeriods, toSidereal, type DashaPeriod,
} from './vedic';
import { computeAngles, getPlanetLongitude } from './western';

const DAY = 86400000;
const ORB = 1;
const MAX_RANGE_DAYS = 5 * 366;
// Far enough either side of the range to see every pass of a retrograde series.
const PAD_DAYS = 800;
// Passes of one series are under 300 days apart; the next unrelated hit is years away.
const SERIES_GAP_DAYS = 400;

const SLOW_PLANETS = ['Jupiter', 'Saturn', 'Uranus', 'Neptune', 'Pluto'] as const;
const PERSONAL_POINTS = ['Sun', 'Moon', 'Mercury', 'Venus', 'Mars'] as const;
const ASPECTS: { name: string; angles: number[] }[] = [
  { name: 'Conjunction', angles: [0] },
  { name: 'Square', angles: [90, 270] },
  { name: 'Trine', angles: [120, 240] },
  { name: 'Opposition', angles: [180] },
];

export interface TimingInput extends ChartInput {
  startDate?: string;
  endDate?: string;
}

export interface ExactPass {
  date: string;
  motion: 'direct' | 'retrograde';
  pass: number;
  of: number;
}

export interface Transit {
  planet: string;
  aspect: string;
  natalPoint: string;
  /** First and last dates of this pass within 1 degree. */
  withinOrbFrom: string;
  withinOrbTo: string;
  /** Empty when the planet turns back before the aspect is exact. */
  exact: ExactPass[];
  closest: { date: string; orb: number };
}

export interface SignStay {
  planet: string;
  sign: string;
  from: string;
  to: string;
  /** True when the stay began before the range or continues after it. */
  startsBeforeRange: boolean;
  continuesAfterRange: boolean;
}

export interface Dasha {
  mahadasha: string;
  antardasha: string;
  from: string;
  to: string;
  pratyantardashas: { planet: string; from: string; to: string }[];
}

export interface TimingResult {
  birthData: Omit<BirthData, 'time'> & { time: string | null };
  range: { from: string; to: string; timezone: 'UTC' };
  western: { transits: Transit[]; signs: (SignStay & { house: number | null })[] };
  vedic: {
    dashas: Dasha[] | null;
    dashaShiftDaysPerMinuteOfBirthTime: number | null;
    gochara: (SignStay & { houseFromMoon: number | null; houseFromLagna: number | null; sadeSati: string | null })[];
  };
  chinese: { dayMaster: string; years: AnnualPillar[]; luckPillars: DatedLuckPillar[] };
  warnings: string[];
}

type Longitude = (ms: number) => number;

const iso = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const signOf = (deg: number): number => Math.floor((((deg % 360) + 360) % 360) / 30);
const houseFrom = (sign: number, from: number): number => ((sign - from + 12) % 12) + 1;

/** Signed separation in degrees, in [-180, 180). */
const separation = (a: number, b: number): number => ((((a - b + 180) % 360) + 360) % 360) - 180;

/** Time at which test() first becomes true, given it is false at lo and true at hi. */
function firstTrue(test: (ms: number) => boolean, lo: number, hi: number): number {
  while (hi - lo > 60000) {
    const mid = (lo + hi) / 2;
    if (test(mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

function parseDay(value: string, field: string): number {
  const ms = /^\d{4}-\d{2}-\d{2}$/.test(value) ? Date.parse(`${value}T00:00:00Z`) : NaN;
  if (Number.isNaN(ms) || iso(ms) !== value) {
    throw new Error(`Invalid ${field}: ${value} is not a real calendar date in YYYY-MM-DD format`);
  }
  return ms;
}

/** start is the first instant of the range, end the first instant after its last day. */
export function resolveRange(startDate?: string, endDate?: string, now = new Date()): { start: number; end: number } {
  const start = parseDay(startDate ?? iso(now.getTime()), 'start_date');
  let last: number;
  if (endDate) {
    last = parseDay(endDate, 'end_date');
  } else {
    const d = new Date(start);
    last = Date.UTC(d.getUTCFullYear() + 1, d.getUTCMonth(), d.getUTCDate()) - DAY;
  }
  if (last < start) throw new Error('end_date must not be before start_date');
  if (last - start > MAX_RANGE_DAYS * DAY) throw new Error('The range can be at most 5 years');
  return { start, end: last + DAY };
}

/** Daily longitudes across the padded range, so each planet is computed once. */
function sampleDaily(lon: Longitude, from: number, to: number): { ms: number; lon: number }[] {
  const out: { ms: number; lon: number }[] = [];
  for (let ms = from; ms <= to; ms += DAY) out.push({ ms, lon: lon(ms) });
  return out;
}

function findTransits(
  planet: string, lon: Longitude, samples: { ms: number; lon: number }[],
  natalPoint: string, natalLon: number, start: number, end: number,
): Transit[] {
  const found: Transit[] = [];
  for (const aspect of ASPECTS) {
    for (const angle of aspect.angles) {
      const gap = (ms: number): number => separation(lon(ms), natalLon + angle);
      const gaps = samples.map((s) => separation(s.lon, natalLon + angle));

      const hits: number[] = [];
      for (let i = 1; i < gaps.length; i++) {
        if (Math.abs(gaps[i]) < 90 && gaps[i - 1] < 0 !== gaps[i] < 0) {
          const after = gaps[i] < 0;
          hits.push(firstTrue((ms) => gap(ms) < 0 === after, samples[i - 1].ms, samples[i].ms));
        }
      }
      const passOf = (hit: number): { pass: number; of: number } => {
        const i = hits.indexOf(hit);
        let a = i;
        let b = i;
        while (a > 0 && hits[a] - hits[a - 1] < SERIES_GAP_DAYS * DAY) a--;
        while (b < hits.length - 1 && hits[b + 1] - hits[b] < SERIES_GAP_DAYS * DAY) b++;
        return { pass: i - a + 1, of: b - a + 1 };
      };

      const inOrb = (ms: number): boolean => Math.abs(gap(ms)) <= ORB;
      for (let i = 0; i < gaps.length; i++) {
        if (Math.abs(gaps[i]) > ORB) continue;
        let j = i;
        while (j + 1 < gaps.length && Math.abs(gaps[j + 1]) <= ORB) j++;
        const from = i === 0 ? samples[0].ms : firstTrue(inOrb, samples[i - 1].ms, samples[i].ms);
        const to = j === gaps.length - 1
          ? samples[j].ms
          : firstTrue((ms) => !inOrb(ms), samples[j].ms, samples[j + 1].ms);

        if (from < end && to >= start) {
          const exact = hits.filter((h) => h >= from && h <= to);
          let best = i;
          for (let k = i; k <= j; k++) if (Math.abs(gaps[k]) < Math.abs(gaps[best])) best = k;
          found.push({
            planet,
            aspect: aspect.name,
            natalPoint,
            withinOrbFrom: iso(from),
            withinOrbTo: iso(to),
            exact: exact.map((h) => ({
              date: iso(h),
              motion: separation(lon(h + DAY / 24), lon(h - DAY / 24)) < 0 ? 'retrograde' : 'direct',
              ...passOf(h),
            })),
            closest: exact.length > 0
              ? { date: iso(exact[0]), orb: 0 }
              : { date: iso(samples[best].ms), orb: Math.round(Math.abs(gaps[best]) * 100) / 100 },
          });
        }
        i = j;
      }
    }
  }
  return found;
}

function signStays(planet: string, lon: Longitude, start: number, end: number): (SignStay & { signIndex: number })[] {
  const out: (SignStay & { signIndex: number })[] = [];
  let sign = signOf(lon(start));
  let from = start;
  const push = (to: number, last: boolean): void => {
    out.push({
      planet,
      sign: SIGNS[sign],
      signIndex: sign,
      from: iso(from),
      to: iso(last ? to - 1 : to),
      startsBeforeRange: from === start,
      continuesAfterRange: last,
    });
  };
  for (let ms = start + DAY; ms <= end; ms += DAY) {
    const next = signOf(lon(ms));
    if (next === sign) continue;
    const change = firstTrue((t) => signOf(lon(t)) === next, ms - DAY, ms);
    push(change, false);
    sign = next;
    from = change;
  }
  if (from < end) push(end, true);
  return out;
}

function dashasInRange(moonSidereal: number, birth: Date, start: number, end: number): Dasha[] {
  const overlaps = (p: DashaPeriod): boolean => p.startMs < end && p.endMs > start;
  return mahadashas(moonSidereal, birth, end).filter(overlaps).flatMap((maha) =>
    subPeriods(maha).filter(overlaps).map((antar) => ({
      mahadasha: maha.planet,
      antardasha: antar.planet,
      from: iso(antar.startMs),
      to: iso(antar.endMs),
      pratyantardashas: subPeriods(antar).filter(overlaps).map((p) => ({
        planet: p.planet, from: iso(p.startMs), to: iso(p.endMs),
      })),
    })));
}

export async function calculateTiming(input: TimingInput, now = new Date()): Promise<TimingResult> {
  const { start, end } = resolveRange(input.startDate, input.endDate, now);
  const { birthData, utcDate, localDate, warnings } = await resolveBirth(input);
  const { lat, lng } = birthData.coordinates;
  const timeKnown = Boolean(input.time);
  if (end <= utcDate.getTime()) throw new Error('The range ends before the birth date');
  if (!timeKnown) {
    warnings.unshift(
      'No birth time provided. Left out because they depend on it: transits to the Moon, Ascendant and Midheaven, '
      + 'houses from the Ascendant and lagna, all Vedic dashas, and the BaZi hour pillar. '
      + 'Other transit dates are approximate: about a week either way for Jupiter and longer for slower planets.'
    );
  }

  // Western
  const natal = new Map<string, number>();
  for (const body of PERSONAL_POINTS) {
    if (body !== 'Moon' || timeKnown) natal.set(body, getPlanetLongitude(body, utcDate));
  }
  const angles = computeAngles(utcDate, lat, lng);
  if (timeKnown) {
    natal.set('Ascendant', angles.asc);
    natal.set('Midheaven', angles.mc);
  }
  const ascSign = timeKnown ? signOf(angles.asc) : null;

  const transits: Transit[] = [];
  const signs: TimingResult['western']['signs'] = [];
  for (const planet of SLOW_PLANETS) {
    const lon: Longitude = (ms) => getPlanetLongitude(planet, new Date(ms));
    const samples = sampleDaily(lon, start - PAD_DAYS * DAY, end + PAD_DAYS * DAY);
    for (const [point, longitude] of [...natal, [planet, getPlanetLongitude(planet, utcDate)] as const]) {
      transits.push(...findTransits(planet, lon, samples, point, longitude, start, end)
        // A planet sits on its own natal place at birth; that is not a return.
        .filter((t) => Date.parse(t.withinOrbTo) > utcDate.getTime() + 300 * DAY || point !== planet));
    }
    for (const { signIndex, ...stay } of signStays(planet, lon, start, end)) {
      signs.push({ ...stay, house: ascSign === null ? null : houseFrom(signIndex, ascSign) });
    }
  }
  transits.sort((a, b) => a.withinOrbFrom.localeCompare(b.withinOrbFrom) || a.planet.localeCompare(b.planet));

  // Vedic
  const siderealAt = (body: string, at: Date): number =>
    toSidereal(getPlanetLongitude(body, at), lahiriAyanamsa(dateToJD(at)));
  const moon = siderealAt('Moon', utcDate);
  let moonSign: number | null = signOf(moon);
  if (!timeKnown) {
    const at = (time: string): number =>
      signOf(siderealAt('Moon', makeBirthDateTime(birthData.date, time, birthData.timezone).utcDate));
    if (at('00:00') !== at('23:59')) {
      moonSign = null;
      warnings.push('The sidereal Moon changed sign on the birth date, so houses from the Moon and Sade Sati are left out.');
    }
  }
  const lagnaSign = timeKnown ? signOf(toSidereal(angles.asc, lahiriAyanamsa(dateToJD(utcDate)))) : null;

  const rahu: Longitude = (ms) => {
    const jd = dateToJD(new Date(ms));
    return toSidereal(meanLunarNode(jd), lahiriAyanamsa(jd));
  };
  const grahas: [string, Longitude][] = [
    ['Saturn', (ms) => siderealAt('Saturn', new Date(ms))],
    ['Jupiter', (ms) => siderealAt('Jupiter', new Date(ms))],
    ['Rahu', rahu],
    ['Ketu', (ms) => rahu(ms) + 180],
  ];
  const gochara = grahas.flatMap(([planet, lon]) => signStays(planet, lon, start, end).map(({ signIndex, ...stay }) => {
    const houseFromMoon = moonSign === null ? null : houseFrom(signIndex, moonSign);
    const phases: Record<number, string> = { 12: 'first phase', 1: 'second phase', 2: 'third phase' };
    return {
      ...stay,
      houseFromMoon,
      houseFromLagna: lagnaSign === null ? null : houseFrom(signIndex, lagnaSign),
      sadeSati: planet === 'Saturn' && houseFromMoon !== null ? phases[houseFromMoon] ?? null : null,
    };
  }));

  let dashas: Dasha[] | null = null;
  let shift: number | null = null;
  if (timeKnown) {
    dashas = dashasInRange(moon, utcDate, start, end);
    const minute = separation(siderealAt('Moon', new Date(utcDate.getTime() + 60000)), moon);
    const [first] = mahadashas(moon, utcDate, utcDate.getTime());
    shift = Math.round(((minute / (360 / 27)) * (first.endMs - first.startMs)) / DAY * 10) / 10;
    const span = 360 / 27;
    const toBoundary = Math.min(moon % span, span - (moon % span));
    if (toBoundary < 0.5) {
      warnings.push(
        `The Vedic Moon is ${toBoundary.toFixed(2)}° from a nakshatra boundary. `
        + 'A birth time error of about an hour would change every dasha; treat the dasha dates as tentative.'
      );
    }
  }

  // Chinese
  const pillars = natalPillars(localDate, utcDate, timeKnown);
  const luckPillars = luckPillarsInRange(localDate, utcDate, input.gender === 'female' ? 0 : 1, pillars, start, end);
  const liChun = (year: number): number => {
    const t = Astronomy.SearchSunLongitude(315, new Date(Date.UTC(year, 1, 1)), 10);
    if (!t) throw new Error(`Could not find the start of the solar year ${year}`);
    return t.date.getTime();
  };
  const years: AnnualPillar[] = [];
  for (let y = new Date(start).getUTCFullYear() - 1; y <= new Date(end).getUTCFullYear(); y++) {
    const from = liChun(y);
    const to = liChun(y + 1);
    if (from < end && to > start) years.push(annualPillar(y, from, to, pillars, luckPillars));
  }

  return {
    // resolveBirth fills in noon, which must not be read back as the birth time.
    birthData: { ...birthData, time: input.time ?? null },
    range: { from: iso(start), to: iso(end - DAY), timezone: 'UTC' },
    western: { transits, signs },
    vedic: { dashas, dashaShiftDaysPerMinuteOfBirthTime: shift, gochara },
    chinese: { dayMaster: pillars.dayMaster, years, luckPillars },
    warnings,
  };
}
