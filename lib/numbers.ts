const SMALL = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const TENS = "twenty thirty forty fifty sixty seventy eighty ninety".split(" ");
const ORDINAL = "first second third fourth fifth sixth seventh eighth ninth tenth eleventh twelfth thirteenth fourteenth fifteenth sixteenth seventeenth eighteenth nineteenth twentieth".split(" ");
const DAYS = [...ORDINAL, ...ORDINAL.slice(0, 9).map((o) => `twenty[- ]${o}`), "thirtieth", "thirty[- ]first"];

const DIGIT = SMALL.slice(0, 10).join("|");
/** 1 to 99. */
const PAIR = `(?:(?:${TENS.join("|")})(?:[- ](?:${SMALL.slice(1, 10).join("|")}))?|${[...SMALL].reverse().join("|")})`;
const HUNDREDS = `(?:(?:a|${PAIR}) hundred(?:(?: and)? ${PAIR})?|${PAIR})`;
const WHOLE = `(?:(?:a|${HUNDREDS}) thousand(?:(?:,? and|,)? ${HUNDREDS})?|${HUNDREDS})`;
const YEAR = `(?:nineteen|twenty) (?:${TENS.join("|")}|${SMALL.slice(10).join("|")})(?:[- ](?:${SMALL.slice(1, 10).join("|")}))?`;
const NUMBER = new RegExp(`(?<![\\w-])(?:(${YEAR})|(${WHOLE})((?: point(?: (?:${DIGIT}))+| and a half(?= (?:million|billion|trillion)))?))(?![\\w-])(?! seven\\b)(?: (percent|per cent|dollars?|cents?|(?:million|billion|trillion)(?: dollars)?|(?:giga|mega|tera)bytes?|(?:second|minute|hour|day|week|month|year)s?|out of \\d+)(?![\\w-]))?`, "gi");
const MONTH = "January|February|March|April|May|June|July|August|September|October|November|December";
const DATE = new RegExp(`\\b(${MONTH}) (?:the )?(${DAYS.join("|")})\\b(?! (?:of the|time))`, "gi");

function value(words: string): number {
  let total = 0, part = 0;
  for (const w of words.toLowerCase().split(/[\s,-]+/)) {
    if (w === "a") part = 1;
    else if (w === "hundred") part = (part || 1) * 100;
    else if (w === "thousand") { total += (part || 1) * 1000; part = 0; }
    else if (SMALL.includes(w)) part += SMALL.indexOf(w);
    else if (TENS.includes(w)) part += (TENS.indexOf(w) + 2) * 10;
  }
  return total + part;
}

/**
 * Captions often spell numbers out: "a hundred and seventy-six point three" becomes 176.3, "four dollars" $4, "November ninth" November 9.
 * Whole numbers under 10 stay as words unless a unit follows, because "one" is often not a number.
 */
export function toFigures(text: string): string {
  return text
    .replace(DATE, (_, month: string, day: string) => {
      const at = DAYS.findIndex((d) => new RegExp(`^${d}$`, "i").test(day));
      return `${month} ${at + 1}`;
    })
    .replace(NUMBER, (all: string, year: string | undefined, whole: string, point: string, unit: string | undefined, at: number) => {
      const after = unit ? ` ${unit}` : "";
      if (year) {
        const [first, ...rest] = year.split(/ /);
        return `${value(first)}${value(rest.join(" "))}${after}`;
      }
      const n = value(whole);
      if (n < 10 && !point && (!unit || (n === 1 && !/dollar|cent|illion/i.test(unit)) || /\b(?:or|to|and)\s$/i.test(text.slice(Math.max(0, at - 4), at)))) return all;
      const figure = n.toLocaleString("en-US") + (/half/.test(point) ? ".5" : point ? "." + point.trim().split(" ").slice(1).map((d) => SMALL.indexOf(d.toLowerCase())).join("") : "");
      if (/^per ?cent$/i.test(unit ?? "")) return `${figure}%`;
      if (/dollars?$/i.test(unit ?? "")) return `$${figure}${unit!.replace(/ ?dollars?$/i, "").replace(/^(?=.)/, " ")}`;
      return figure + after;
    })
    .replace(/(?<![\d$.,-])(\d[\d,]*(?:\.\d+)?)( (?:million|billion|trillion))? dollars?\b/gi, "$$$1$2");
}
