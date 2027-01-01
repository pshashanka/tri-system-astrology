import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { geocode } from '../lib/geocode';
import { resetSearches } from '../lib/nominatim-queue';
import { timezoneAt } from '../lib/tz-lookup';

describe('geocode', () => {
  describe('input validation (no network)', () => {
    it('throws on empty string', async () => {
      await expect(geocode('')).rejects.toThrow('Location is required');
    });
    it('throws on whitespace-only', async () => {
      await expect(geocode('   ')).rejects.toThrow('Location is required');
    });
    it('throws on null/undefined', async () => {
      await expect(geocode(null as any)).rejects.toThrow('Location is required');
      await expect(geocode(undefined as any)).rejects.toThrow('Location is required');
    });
    it('throws on text longer than 200 chars', async () => {
      await expect(geocode('a'.repeat(201))).rejects.toThrow('too long');
    });
  });

  describe('response validation (mocked fetch)', () => {
    const originalFetch = globalThis.fetch;

    beforeEach(resetSearches);
    afterEach(() => {
      globalThis.fetch = originalFetch;
    });

    it('throws when Nominatim returns non-ok status', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
      });
      await expect(geocode('New York')).rejects.toThrow('Geocoding failed: 503');
    });

    it('throws when Nominatim returns empty array', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve([]),
      });
      await expect(geocode('xyznonexistent')).rejects.toThrow('Location not found');
    });

    it('throws when lat/lon missing from response', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve([{ display_name: 'Test' }]),
      });
      await expect(geocode('Test')).rejects.toThrow('missing coordinates');
    });

    it('throws when lat is NaN', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve([{ lat: 'notanumber', lon: '10', display_name: 'Test' }]),
      });
      await expect(geocode('Test')).rejects.toThrow('Invalid latitude');
    });

    it('throws when lat is out of range', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        json: () => Promise.resolve([{ lat: '95', lon: '10', display_name: 'Test' }]),
      });
      await expect(geocode('Test')).rejects.toThrow('Invalid latitude');
    });

    it('returns valid result with timezone on success', async () => {
      const calls: string[] = [];
      globalThis.fetch = vi.fn().mockImplementation((url: string) => {
        calls.push(url);
        if (url.includes('nominatim')) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve([
                { lat: '40.7128', lon: '-74.006', display_name: 'New York, NY, USA' },
              ]),
          });
        }
        return Promise.reject(new Error('unexpected request'));
      });

      const result = await geocode('New York');
      expect(result.lat).toBeCloseTo(40.7128, 4);
      expect(result.lng).toBeCloseTo(-74.006, 4);
      expect(result.displayName).toBe('New York, NY, USA');
      expect(result.timezone).toBe('America/New_York');
      expect(calls).toHaveLength(1);
    });

    it('returns distinct other matches as alternatives, dropping near-duplicates', async () => {
      globalThis.fetch = vi.fn().mockImplementation((url: string) => {
        if (url.includes('nominatim')) {
          return Promise.resolve({
            ok: true,
            json: () =>
              Promise.resolve([
                { lat: '39.799', lon: '-89.644', display_name: 'Springfield, Illinois' },
                { lat: '39.781', lon: '-89.650', display_name: 'Springfield city boundary, Illinois' },
                { lat: '37.209', lon: '-93.292', display_name: 'Springfield, Missouri' },
              ]),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ianaTimeId: 'America/Chicago' }) });
      });

      const result = await geocode('Springfield');
      expect(result.displayName).toBe('Springfield, Illinois');
      expect(result.alternatives.map((a) => a.displayName)).toEqual(['Springfield, Missouri']);
    });

    it('returns no alternatives for a single match', async () => {
      globalThis.fetch = vi.fn().mockImplementation((url: string) => {
        if (url.includes('nominatim')) {
          return Promise.resolve({
            ok: true,
            json: () => Promise.resolve([{ lat: '40.7128', lon: '-74.006', display_name: 'New York' }]),
          });
        }
        return Promise.resolve({ ok: true, json: () => Promise.resolve({ ianaTimeId: 'America/New_York' }) });
      });

      expect((await geocode('New York')).alternatives).toEqual([]);
    });

    const reply = (data: unknown) => vi.fn().mockResolvedValue({ ok: true, json: () => Promise.resolve(data) });
    const NEW_YORK = [{ lat: '40.7128', lon: '-74.006', display_name: 'New York' }];

    it('contacts only Nominatim, and credits OpenStreetMap', async () => {
      const fetchMock = reply(NEW_YORK);
      globalThis.fetch = fetchMock;
      const result = await geocode('New York');
      expect(result.timezone).toBe('America/New_York');
      expect(result.attribution).toContain('OpenStreetMap');
      expect(fetchMock.mock.calls.every(([url]) => url.startsWith('https://nominatim.openstreetmap.org/'))).toBe(true);
    });

    it('asks once for repeated and simultaneous searches', async () => {
      const fetchMock = reply(NEW_YORK);
      globalThis.fetch = fetchMock;
      await Promise.all([geocode('New York'), geocode('  new   york ')]);
      await geocode('NEW YORK');
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it('does not remember a failure', async () => {
      globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 503 });
      await expect(geocode('New York')).rejects.toThrow('503');
      globalThis.fetch = reply(NEW_YORK);
      expect((await geocode('New York')).displayName).toBe('New York');
    });

    it('starts searches at least a second apart', async () => {
      const starts: number[] = [];
      globalThis.fetch = vi.fn().mockImplementation(() => {
        starts.push(Date.now());
        return Promise.resolve({ ok: true, json: () => Promise.resolve(NEW_YORK) });
      });
      await Promise.all(['a', 'b', 'c'].map((q) => geocode(`place ${q}`)));
      expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(1000);
      expect(starts[2] - starts[1]).toBeGreaterThanOrEqual(1000);
    });

    it('turns searches away when too many are waiting', async () => {
      vi.useFakeTimers();
      try {
        globalThis.fetch = reply(NEW_YORK);
        const all = Promise.allSettled(Array.from({ length: 12 }, (_, i) => geocode(`place ${i}`)));
        await vi.runAllTimersAsync();
        const rejected = (await all).filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
        expect(rejected).toHaveLength(4);
        expect(rejected[0].reason.message).toContain('busy');
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('timezoneAt', () => {
  it.each([
    ['New York', 40.71, -74.0, 'America/New_York'],
    ['Bangalore', 12.97, 77.59, 'Asia/Kolkata'],
    ['Phoenix, no daylight saving', 33.45, -112.07, 'America/Phoenix'],
    ['Navajo Nation, Arizona', 36.13, -111.24, 'America/Denver'],
    ['Louisville, its own history', 38.25, -85.76, 'America/Kentucky/Louisville'],
    ['Kathmandu', 27.7, 85.3, 'Asia/Kathmandu'],
    ['Urumqi, official time', 43.8, 87.6, 'Asia/Shanghai'],
  ])('%s', (_, lat, lng, zone) => {
    expect(timezoneAt(lat, lng)).toBe(zone);
  });
});
