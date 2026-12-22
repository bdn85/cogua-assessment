/**
 * The list of units the checker accepts as "real".
 *
 * Every canonical unit maps to the spellings we expect to see in recipe text.
 * Extracted units are normalised to the canonical key, so "lbs", "lb." and
 * "pounds" all become "lb". Anything not in this table is rejected, which is
 * how the checker catches the model inventing a unit (e.g. "hr" from
 * "Simmer 1 hr", or "lots" from "parmesan?? lots").
 *
 * A `null` unit is allowed and means "a count of whole things" (2 eggs, 1 onion).
 */
export const UNIT_ALIASES: Record<string, readonly string[]> = {
  // mass
  g: ["g", "gram", "grams", "gr"],
  kg: ["kg", "kilo", "kilos", "kilogram", "kilograms"],
  oz: ["oz", "ounce", "ounces"],
  lb: ["lb", "lbs", "pound", "pounds"],
  // volume
  ml: ["ml", "milliliter", "milliliters", "millilitre", "millilitres"],
  l: ["l", "liter", "liters", "litre", "litres"],
  tsp: ["tsp", "tsps", "teaspoon", "teaspoons"],
  tbsp: ["tbsp", "tbsps", "tablespoon", "tablespoons", "tbs"],
  cup: ["cup", "cups", "c"],
  "fl oz": ["fl oz", "fluid ounce", "fluid ounces"],
  pint: ["pint", "pints", "pt"],
  quart: ["quart", "quarts", "qt"],
  // small / imprecise measures that are still real units
  pinch: ["pinch", "pinches"],
  dash: ["dash", "dashes"],
  // containers and natural units
  can: ["can", "cans", "tin", "tins"],
  box: ["box", "boxes"],
  jar: ["jar", "jars"],
  package: ["package", "packages", "pkg", "packet", "packets"],
  bag: ["bag", "bags"],
  bottle: ["bottle", "bottles"],
  clove: ["clove", "cloves"],
  bunch: ["bunch", "bunches"],
  head: ["head", "heads"],
  slice: ["slice", "slices"],
  stick: ["stick", "sticks"],
  sprig: ["sprig", "sprigs"],
  stalk: ["stalk", "stalks"],
  handful: ["handful", "handfuls"],
};

const ALIAS_TO_CANONICAL = new Map<string, string>();
for (const [canonical, aliases] of Object.entries(UNIT_ALIASES)) {
  ALIAS_TO_CANONICAL.set(canonical, canonical);
  for (const alias of aliases) ALIAS_TO_CANONICAL.set(alias, canonical);
}

/** Returns the canonical unit, or `undefined` if the unit is not one we recognise. */
export function canonicalUnit(unit: string): string | undefined {
  const key = unit.trim().toLowerCase().replace(/\.$/, "").replace(/\s+/g, " ");
  return ALIAS_TO_CANONICAL.get(key);
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * True when some spelling of `canonical` appears in `text` as a standalone unit.
 * "200g" and "8oz" count (a digit may touch the unit); "garlic" does not count as "g".
 */
export function unitAppearsIn(canonical: string, text: string): boolean {
  const aliases = UNIT_ALIASES[canonical] ?? [canonical];
  const haystack = text.toLowerCase();
  return [canonical, ...aliases].some((alias) =>
    new RegExp(`(?<![a-z])${escapeRegExp(alias)}\\.?(?![a-z])`).test(haystack),
  );
}

/** Units whose quantities are naturally written in metric whole numbers. */
export const METRIC_UNITS = new Set(["g", "kg", "ml", "l"]);
