# Spec: `calculate_timing`

Answers "what does my year look like?" with dates in all three systems. The tool returns
calculated dates and relationships only. Meaning is left to the reading.

## Input

| Field | Required | Notes |
| --- | --- | --- |
| `date`, `time`, `location` or `lat`/`lng`/`timezone`, `gender` | `date` and a place | Same rules as `calculate_charts` |
| `start_date` | No | Defaults to today (UTC) |
| `end_date` | No | Defaults to one year after `start_date`; at most 5 years after it |

## Output

- `western.transits`: Jupiter, Saturn, Uranus, Neptune and Pluto making a conjunction,
  square, trine or opposition to the natal Sun, Moon, Mercury, Venus, Mars, Jupiter,
  Saturn, Uranus, Neptune, Pluto, Ascendant and Midheaven (outer-planet pairs limited, see W2).
  Each has the dates it is within 1 degree, its exact dates, direct or retrograde motion,
  and which pass it is out of how many.
- `western.signs`: the sign and Whole Sign house each slow planet occupies.
- `vedic.dashas`: every antardasha overlapping the range, with its mahadasha and pratyantardashas.
- `vedic.gochara`: sidereal signs of Saturn, Jupiter, Rahu and Ketu, with the house counted
  from the natal Moon and from the lagna, and the Sade Sati phase.
- `chinese.years`: each annual pillar with its exact Li Chun start and end, ten gods, and
  its relationships to the natal pillars.
- `chinese.luckPillars`: the 10-year pillars in effect, with dates.

## Conventions

| Topic | Choice | Basis |
| --- | --- | --- |
| Dasha year | 365.25 days | Mainstream; some software uses 360 days and gives earlier dates |
| Ayanamsa, nodes | Lahiri, mean node | Same as `calculate_charts` |
| Annual pillar boundary | Sun at 315 degrees (Li Chun), to the minute | BaZi practice; not Lunar New Year |
| Natal year and month pillars, luck pillar start | The instant of birth against the instant of the solar term; day and hour pillars use the birth-place clock | Solar terms are astronomical events, the same moment everywhere |
| Transit orb | 1 degree | Common for degree-based transits |
| Houses | Whole Sign | Same as `calculate_charts` |
| Dates | UTC | The user's current time zone is unknown |

## Review against each tradition

This was a desk review against published sources, not a review by practising astrologers.
The first draft had sub-periods, annual pillars, and transits to the Sun, Moon, Ascendant
and Midheaven only.

| # | Finding | Decision |
| --- | --- | --- |
| W1 | A reader aged 29 would not be shown their Saturn return | Add returns and all personal planets as targets |
| W2 | Outer planets aspecting natal outer planets are generational and crowd the list | For natal Jupiter to Pluto, include only a planet's aspects to its own natal place |
| W3 | Retrogrades make one transit peak several times | Group the passes and number them |
| W4 | A planet can turn back just short of exact | Report the closest approach instead of omitting it |
| W5 | Sextiles are weaker and add volume | Left out |
| V1 | Jyotish reads dashas together with gochara, counted from the Moon | Add sidereal sign transits from the Moon and lagna |
| V2 | Sade Sati is the transit people ask about most | Add the phase, as a fact with no claim that it is bad |
| V3 | An antardasha can outlast a year, so says little about the months | Add pratyantardashas |
| V4 | Birth-time error shifts every dasha date | Return the shift in days per minute of error |
| C1 | The year starts at Li Chun, so January belongs to the previous pillar | Split the range at the exact instant |
| C2 | The annual pillar is read with the natal pillars and the luck pillar | Return all three layers and their relationships |
| C3 | Punishments, harms and favourable elements vary by school | Left out; only clash, six combination, stem combination and repeated branch or pillar |
| A1 | With no birth time, several results would be confident nonsense | Omit Moon, Ascendant and Midheaven transits, houses from the lagna, hour pillar and all dashas, and say so |

## For a practising astrologer to confirm

1. The 1 degree orb for Jupiter, which some readers widen.
2. Mean rather than true node for Rahu and Ketu sign changes. The dates can differ by weeks.
3. Luck pillar start dates, where schools round differently.

## Not in this version

Eclipses, secondary progressions, solar returns, varshaphala, ashtakavarga, monthly BaZi pillars.
