/**
 * Pulls every quantity a human could have meant out of a piece of recipe text.
 *
 * The checker uses this to confirm an extracted amount is actually written in
 * the quoted text (so the model can't quietly turn "lots" into "1 cup").
 */

const UNICODE_FRACTIONS: Record<string, number> = {
  "½": 1 / 2,
  "⅓": 1 / 3,
  "⅔": 2 / 3,
  "¼": 1 / 4,
  "¾": 3 / 4,
  "⅛": 1 / 8,
  "⅜": 3 / 8,
  "⅝": 5 / 8,
  "⅞": 7 / 8,
};

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  dozen: 12,
  half: 0.5,
  quarter: 0.25,
};

const UNICODE_CLASS = Object.keys(UNICODE_FRACTIONS).join("");

// Order matters: try the longest forms first so "1 1/2" isn't read as "1" and "1/2".
const NUMERIC = new RegExp(
  [
    `(\\d+)\\s+(\\d+)\\/(\\d+)`, // mixed fraction: 1 1/2
    `(\\d+)\\s*([${UNICODE_CLASS}])`, // mixed unicode: 1½
    `(\\d+)\\/(\\d+)`, // fraction: 1/4
    `(\\d*\\.\\d+|\\d+)`, // decimal or integer: 0.5, 200
    `([${UNICODE_CLASS}])`, // bare unicode: ½
  ].join("|"),
  "g",
);

/** All quantities written in `text`, in order of appearance (duplicates kept). */
export function quantitiesIn(text: string): number[] {
  const found: { index: number; value: number }[] = [];

  for (const m of text.matchAll(NUMERIC)) {
    let value: number;
    if (m[1] !== undefined) value = Number(m[1]) + Number(m[2]) / Number(m[3]);
    else if (m[4] !== undefined) value = Number(m[4]) + UNICODE_FRACTIONS[m[5]!]!;
    else if (m[6] !== undefined) value = Number(m[6]) / Number(m[7]);
    else if (m[8] !== undefined) value = Number(m[8]);
    else value = UNICODE_FRACTIONS[m[9]!]!;
    found.push({ index: m.index ?? 0, value });
  }

  for (const m of text.toLowerCase().matchAll(/\b[a-z]+\b/g)) {
    const value = NUMBER_WORDS[m[0]];
    if (value !== undefined) found.push({ index: m.index ?? 0, value });
  }

  return found.sort((a, b) => a.index - b.index).map((f) => f.value);
}

/** True when `text` contains any written quantity (digit, fraction or number word). */
export function hasQuantity(text: string): boolean {
  return quantitiesIn(text).length > 0;
}

/**
 * Float-safe equality for amounts: 1/3 written as 0.33 still matches.
 * The tolerance is absolute, not relative: a relative one would let
 * 201 pass for "200g".
 */
export function sameAmount(a: number, b: number): boolean {
  return Math.abs(a - b) <= 0.01;
}
