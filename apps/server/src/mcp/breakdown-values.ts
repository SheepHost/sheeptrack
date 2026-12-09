import { PLATFORMS } from '@sheeptrack/protocol';

// Closed lists of the breakdown values an MCP result may carry. Event properties are free text typed by whoever holds a public key,
// so a value leaves only when it is exactly one of the entries below: same case, no extra space, no other character.
// Anything else is replaced by BREAKDOWN_OTHER and counted by the caller.

/** What a value outside its list becomes. */
export const BREAKDOWN_OTHER = '(other)';
/** What the analysis prints for an event without the property: passes for every property. */
export const BREAKDOWN_NONE = '(none)';

/** Browser names: those parseUA (ingest.lib.ts) can produce, plus the common names an SDK may send. */
const BROWSERS = ['Chrome', 'Firefox', 'Safari', 'Edge', 'Opera', 'Samsung Internet', 'Brave', 'Chromium', 'Vivaldi', 'Internet Explorer'];
/** Operating system names: those parseUA can produce, plus the names mobile SDKs may send. */
const SYSTEMS = ['Windows', 'macOS', 'Linux', 'Android', 'iOS', 'iPadOS', 'ChromeOS'];
/** ISO 3166-1 alpha-2 codes, upper case. */
const COUNTRIES = 'AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW'.split(' ');

export const BREAKDOWN_VALUES: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ['browser', new Set(BROWSERS)],
  ['os', new Set(SYSTEMS)],
  ['country', new Set(COUNTRIES)],
  ['platform', new Set<string>(PLATFORMS)],
]);

/** The property's value as it may leave: itself when on the property's list (or "(none)"), the placeholder otherwise. */
export function allowedBreakdownValue(property: string, value: unknown): { value: string; replaced: boolean } {
  if (typeof value === 'string' && (value === BREAKDOWN_NONE || BREAKDOWN_VALUES.get(property)?.has(value))) return { value, replaced: false };
  return { value: BREAKDOWN_OTHER, replaced: true };
}
