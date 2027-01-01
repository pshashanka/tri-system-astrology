/** BaZi annual pillars and dated luck pillars, and how they relate to the natal pillars. */

import { Solar } from 'lunar-javascript';
import { BRANCHES, STEMS, TEN_GODS } from './chinese';

const STEM_KEYS = Object.keys(STEMS);
const BRANCH_KEYS = Object.keys(BRANCHES);
// The main hidden stem of each branch, as an index into STEM_KEYS, from Zi to Hai.
const MAIN_HIDDEN_STEM = [9, 5, 0, 1, 4, 2, 3, 5, 6, 7, 4, 8];
// Rows: same element, produced by the Day Master, controlled by it, controls it, produces it.
// Columns: same polarity as the Day Master, opposite polarity.
const TEN_GOD_GRID = [
  ['比肩', '劫财'], ['食神', '伤官'], ['偏财', '正财'], ['七杀', '正官'], ['偏印', '正印'],
];

interface PillarIndex {
  stem: number;
  branch: number;
}

export interface NatalPillars {
  dayMaster: string;
  dayStem: number;
  pillars: { name: string; index: PillarIndex }[];
}

export interface Relationship {
  type: 'branch clash' | 'branch combination' | 'stem combination' | 'same branch' | 'same pillar';
  with: string;
}

interface PillarDetail {
  ganZhi: string;
  stem: string;
  branch: string;
  animal: string;
  stemTenGod: string;
  branchTenGod: string;
  relationships: Relationship[];
}

export interface AnnualPillar extends PillarDetail {
  solarYear: number;
  from: string;
  to: string;
}

export interface DatedLuckPillar extends PillarDetail {
  from: string;
  to: string;
}

export function tenGod(dayStem: number, other: number): string {
  const element = (Math.floor(other / 2) - Math.floor(dayStem / 2) + 5) % 5;
  return TEN_GODS[TEN_GOD_GRID[element][(other - dayStem) % 2 === 0 ? 0 : 1]];
}

function relationships(p: PillarIndex, others: NatalPillars['pillars']): Relationship[] {
  const out: Relationship[] = [];
  for (const { name, index } of others) {
    const add = (type: Relationship['type']): void => { out.push({ type, with: name }); };
    if (p.branch === index.branch) add(p.stem === index.stem ? 'same pillar' : 'same branch');
    if (Math.abs(p.branch - index.branch) === 6) add('branch clash');
    if ((p.branch + index.branch) % 12 === 1) add('branch combination');
    if (Math.abs(p.stem - index.stem) === 5) add('stem combination');
  }
  return out;
}

function detail(p: PillarIndex, natal: NatalPillars, others: NatalPillars['pillars']): PillarDetail {
  const stem = STEMS[STEM_KEYS[p.stem]];
  const branch = BRANCHES[BRANCH_KEYS[p.branch]];
  return {
    ganZhi: `${stem.pinyin} ${branch.pinyin}`,
    stem: `${stem.yinYang} ${stem.element}`,
    branch: branch.element,
    animal: branch.animal,
    stemTenGod: tenGod(natal.dayStem, p.stem),
    branchTenGod: tenGod(natal.dayStem, MAIN_HIDDEN_STEM[p.branch]),
    relationships: relationships(p, others),
  };
}

const toIndex = (ganZhi: string): PillarIndex => ({
  stem: STEM_KEYS.indexOf(ganZhi[0]),
  branch: BRANCH_KEYS.indexOf(ganZhi[1]),
});

/** localDate carries the birth wall-clock time in its UTC fields. */
function eightChar(localDate: Date): any {
  const bazi = Solar.fromYmdHms(
    localDate.getUTCFullYear(), localDate.getUTCMonth() + 1, localDate.getUTCDate(),
    localDate.getUTCHours(), localDate.getUTCMinutes(), localDate.getUTCSeconds(),
  ).getLunar().getEightChar();
  bazi.setSect(1); // Same day-boundary convention as calculateChineseChart.
  return bazi;
}

export function natalPillars(localDate: Date, timeKnown: boolean): NatalPillars {
  const bazi = eightChar(localDate);
  const pillars = [
    { name: 'natal year', index: toIndex(bazi.getYear()) },
    { name: 'natal month', index: toIndex(bazi.getMonth()) },
    { name: 'natal day', index: toIndex(bazi.getDay()) },
  ];
  if (timeKnown) pillars.push({ name: 'natal hour', index: toIndex(bazi.getTime()) });
  const dayStem = pillars[2].index.stem;
  const info = STEMS[STEM_KEYS[dayStem]];
  return { dayMaster: `${info.yinYang} ${info.element} (${info.pinyin})`, dayStem, pillars };
}

export function luckPillarsInRange(
  localDate: Date, gender: number, natal: NatalPillars, start: number, end: number,
): DatedLuckPillar[] {
  const yun = eightChar(localDate).getYun(gender);
  const first = yun.getStartSolar();
  // Index 0 is the time before the first luck pillar and has no pillar of its own.
  return yun.getDaYun(13).slice(1).flatMap((period: any, i: number) => {
    const from = Date.UTC(first.getYear() + i * 10, first.getMonth() - 1, first.getDay());
    const to = Date.UTC(first.getYear() + (i + 1) * 10, first.getMonth() - 1, first.getDay());
    if (from >= end || to <= start) return [];
    return [{
      from: new Date(from).toISOString().slice(0, 10),
      to: new Date(to).toISOString().slice(0, 10),
      ...detail(toIndex(period.getGanZhi()), natal, natal.pillars),
    }];
  });
}

/** from and to are the exact Li Chun instants that open and close the solar year. */
export function annualPillar(
  year: number, from: number, to: number, natal: NatalPillars, luck: DatedLuckPillar[],
): AnnualPillar {
  const index = { stem: (((year - 4) % 10) + 10) % 10, branch: (((year - 4) % 12) + 12) % 12 };
  const active = luck
    .filter((l) => Date.parse(l.from) < to && Date.parse(l.to) > from)
    .map((l) => {
      const [stem, branch] = l.ganZhi.split(' ');
      return {
        name: `luck pillar ${l.ganZhi}`,
        index: {
          stem: STEM_KEYS.findIndex((k) => STEMS[k].pinyin === stem),
          branch: BRANCH_KEYS.findIndex((k) => BRANCHES[k].pinyin === branch),
        },
      };
    });
  return {
    solarYear: year,
    from: new Date(from).toISOString(),
    to: new Date(to).toISOString(),
    ...detail(index, natal, [...natal.pillars, ...active]),
  };
}
