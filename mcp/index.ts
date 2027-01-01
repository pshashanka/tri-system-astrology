import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod/v4';
import { calculateAllCharts } from '../lib/charts.js';
import { summarizeCharts } from '../lib/summarize.js';
import { geocode } from '../lib/geocode.js';
import { calculateTiming } from '../lib/timing.js';

export function createMcpServer() {
  const server = new McpServer({
    name: 'tri-system-astrology',
    version: '1.0.0',
  });

  // Tool 1: Calculate birth charts across all 3 systems
  server.registerTool('calculate_charts', {
    title: 'Calculate Tri-System Birth Charts',
    description:
      'Calculate Western (Tropical), Vedic (Sidereal/Jyotish), and Chinese (BaZi/Four Pillars) birth charts from birth data. Returns structured chart data for astrological interpretation.',
    inputSchema: z.object({
      date: z.string().describe('Birth date in YYYY-MM-DD format'),
      time: z.string().optional().describe('Birth time in HH:MM 24h format. Defaults to 12:00 if unknown.'),
      location: z.string().optional().describe('Birth location name (e.g. "New York, NY"). Geocodes internally. Provide this OR lat/lng/timezone.'),
      lat: z.number().optional().describe('Latitude (-90 to 90). Use with lng and timezone to skip geocoding.'),
      lng: z.number().optional().describe('Longitude (-180 to 180). Use with lat and timezone.'),
      timezone: z.string().optional().describe('IANA timezone (e.g. "America/New_York"). Use with lat/lng.'),
      gender: z.enum(['male', 'female']).optional().describe('Affects Chinese Da Yun (Luck Pillar) direction. Defaults to male.'),
      summary: z.boolean().optional().describe('If true, returns condensed chart data (~3-5KB instead of ~15-30KB). Recommended for large context windows.'),
    }),
    // The per-system chart bodies are deliberately loose: their internals differ
    // between full and summary mode, and a strict shape here would reject valid
    // results at runtime rather than just describing them.
    outputSchema: z.object({
      birthData: z.object({
        date: z.string().describe('Resolved birth date in YYYY-MM-DD format.'),
        time: z.string().describe('Resolved birth time in HH:MM 24h format.'),
        location: z.string().describe('Resolved location name.'),
        coordinates: z.object({
          lat: z.number(),
          lng: z.number(),
        }).describe('Resolved birth coordinates in decimal degrees.'),
        timezone: z.string().nullable().describe('IANA timezone, or null if it could not be resolved.'),
        attribution: z.string().optional().describe('Credit for the place data, when a place was looked up.'),
      }).describe('The birth data actually used for the calculation, after geocoding and defaulting.'),
      charts: z.object({
        western: z.looseObject({}).describe('Western (Tropical) chart: planets, houses (see houseSystem), aspects. elementBalance/modalityBalance count the placements listed in balanceIncludes.'),
        vedic: z.looseObject({}).describe('Vedic (Sidereal/Jyotish) chart: planets with sidereal degrees, houses (see houseSystem), dashas. Rahu/Ketu are always retrograde.'),
        chinese: z.looseObject({}).describe('Chinese (BaZi/Four Pillars) chart: pillars and luck pillars.'),
      }).describe('Condensed chart data when summary is true, otherwise full chart data.'),
      warnings: z.array(z.string()).describe('Non-fatal issues that limit accuracy: a defaulted birth time, an ambiguous location (with the other matches), a Moon near a nakshatra boundary.'),
    }),
    annotations: {
      title: 'Calculate Tri-System Birth Charts',
      readOnlyHint: true,
      openWorldHint: true,
      destructiveHint: false,
    },
  }, async ({ date, time, location, lat, lng, timezone, gender, summary }) => {
    try {
      const result = await calculateAllCharts({ date, time, location, lat, lng, timezone, gender });
      const charts = summary ? summarizeCharts(result.charts) : result.charts;

      const payload = {
        birthData: result.birthData,
        charts,
        warnings: result.warnings,
      };

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(payload, null, 2),
          },
        ],
        structuredContent: payload,
      };
    } catch (err: any) {
      return {
        content: [{ type: 'text' as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  });

  // Tool 2: Geocode a location
  server.registerTool('geocode_location', {
    title: 'Geocode Location',
    description:
      'Look up a location by name and return coordinates and timezone for the best match, plus any other distinct places the name also matches. These are listed in alternatives, which is empty when the name matches one place.',
    inputSchema: z.object({
      query: z
        .string()
        .min(2)
        .max(200)
        .describe('Location search query (e.g. "London" or "Tokyo, Japan")'),
    }),
    outputSchema: z.object({
      lat: z.number().describe('Latitude in decimal degrees.'),
      lng: z.number().describe('Longitude in decimal degrees.'),
      displayName: z.string().describe('Full resolved place name.'),
      timezone: z.string().nullable().describe('IANA timezone, or null if it could not be resolved.'),
      alternatives: z.array(z.object({
        lat: z.number(),
        lng: z.number(),
        displayName: z.string(),
      })).describe('Other distinct places matching the query, best first. Empty when the query is unambiguous.'),
      attribution: z.string().describe('Credit for the place data.'),
    }),
    annotations: {
      title: 'Geocode Location',
      readOnlyHint: true,
      openWorldHint: true,
      destructiveHint: false,
    },
  }, async ({ query }) => {
    try {
      const result = await geocode(query);

      const payload = {
        lat: result.lat,
        lng: result.lng,
        displayName: result.displayName,
        timezone: result.timezone,
        alternatives: result.alternatives,
        attribution: result.attribution,
      };

      return {
        content: [
          {
            type: 'text' as const,
            text: JSON.stringify(payload, null, 2),
          },
        ],
        structuredContent: payload,
      };
    } catch (err: any) {
      return {
        content: [{ type: 'text' as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  });

  // Tool 3: Dates for a range, across all 3 systems
  const signStay = {
    planet: z.string(),
    sign: z.string(),
    from: z.string(),
    to: z.string(),
    startsBeforeRange: z.boolean(),
    continuesAfterRange: z.boolean(),
  };
  const pillar = {
    ganZhi: z.string(),
    stem: z.string(),
    branch: z.string(),
    animal: z.string(),
    stemTenGod: z.string().describe('Ten god of the stem relative to the Day Master.'),
    branchTenGod: z.string().describe("Ten god of the branch's main hidden stem."),
    relationships: z.array(z.object({ type: z.string(), with: z.string() })),
    from: z.string(),
    to: z.string(),
  };
  server.registerTool('calculate_timing', {
    title: 'Calculate Yearly Timing',
    description:
      'Calculate what is active for a person between two dates, up to 5 years apart, such as the year ahead. Returns Western transits of Jupiter to Pluto to the birth chart with exact dates, Vedic dasha sub-periods and slow-planet sign transits (gochara) including Sade Sati, and Chinese (BaZi) annual and luck pillars. Returns dates and relationships, not interpretations or predictions.',
    inputSchema: z.object({
      date: z.string().describe('Birth date in YYYY-MM-DD format'),
      time: z.string().optional().describe('Birth time in HH:MM 24h format. Without it, results that depend on the birth time are left out.'),
      location: z.string().optional().describe('Birth location name (e.g. "New York, NY"). Geocodes internally. Provide this OR lat/lng/timezone.'),
      lat: z.number().optional().describe('Birth latitude (-90 to 90). Use with lng and timezone to skip geocoding.'),
      lng: z.number().optional().describe('Birth longitude (-180 to 180). Use with lat and timezone.'),
      timezone: z.string().optional().describe('IANA timezone of the birth place (e.g. "America/New_York"). Use with lat/lng.'),
      gender: z.enum(['male', 'female']).optional().describe('Affects the direction of the Chinese luck pillars. Defaults to male.'),
      start_date: z.string().optional().describe('First day of the range in YYYY-MM-DD format. Defaults to today.'),
      end_date: z.string().optional().describe('Last day of the range in YYYY-MM-DD format. Defaults to one year after start_date.'),
    }),
    outputSchema: z.object({
      birthData: z.looseObject({}).describe('The birth data used, after geocoding.'),
      range: z.object({ from: z.string(), to: z.string(), timezone: z.string() }),
      western: z.object({
        transits: z.array(z.object({
          planet: z.string(),
          aspect: z.string(),
          natalPoint: z.string(),
          withinOrbFrom: z.string(),
          withinOrbTo: z.string(),
          exact: z.array(z.object({ date: z.string(), motion: z.string(), pass: z.number(), of: z.number() }))
            .describe('Exact dates. pass and of number the repeat passes caused by retrograde motion. Empty when the planet turns back before the aspect is exact.'),
          closest: z.object({ date: z.string(), orb: z.number() }),
        })).describe('Transits within 1 degree at some point in the range. Dates can fall outside the range.'),
        signs: z.array(z.object({ ...signStay, house: z.number().nullable() })).describe('Tropical sign and natal Whole Sign house of each slow planet, clipped to the range.'),
      }),
      vedic: z.object({
        dashas: z.array(z.object({
          mahadasha: z.string(),
          antardasha: z.string(),
          from: z.string(),
          to: z.string(),
          pratyantardashas: z.array(z.object({ planet: z.string(), from: z.string(), to: z.string() })),
        })).nullable().describe('Vimshottari sub-periods overlapping the range. Null without a birth time.'),
        dashaShiftDaysPerMinuteOfBirthTime: z.number().nullable().describe('Days that every dasha date moves for each minute of error in the birth time.'),
        gochara: z.array(z.object({
          ...signStay,
          houseFromMoon: z.number().nullable(),
          houseFromLagna: z.number().nullable(),
          sadeSati: z.string().nullable().describe('Phase of Sade Sati, for Saturn only.'),
        })).describe('Sidereal sign transits, clipped to the range.'),
      }),
      chinese: z.object({
        dayMaster: z.string(),
        years: z.array(z.object({ solarYear: z.number(), ...pillar })).describe('Annual pillars, each running from Li Chun (about 4 February) to the next.'),
        luckPillars: z.array(z.object(pillar)).describe('10-year luck pillars in effect.'),
      }),
      warnings: z.array(z.string()).describe('Issues that limit accuracy, such as a missing birth time or an ambiguous location.'),
    }),
    annotations: {
      title: 'Calculate Yearly Timing',
      readOnlyHint: true,
      openWorldHint: true,
      destructiveHint: false,
    },
  }, async ({ start_date, end_date, ...birth }) => {
    try {
      const payload = { ...(await calculateTiming({ ...birth, startDate: start_date, endDate: end_date })) };
      return {
        content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
        structuredContent: payload,
      };
    } catch (err: any) {
      return {
        content: [{ type: 'text' as const, text: `Error: ${err.message}` }],
        isError: true,
      };
    }
  });

  return server;
}
