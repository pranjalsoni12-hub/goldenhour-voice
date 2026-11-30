/**
 * Number words -> digits for Indian-English + Hindi speech.
 *   "spo2 nabbe"           -> "spo2 90"
 *   "bp sau by assii"      -> "bp 100 by 80"
 *   "ninety five by sixty" -> "95 by 60"
 *   "ek sau bees"          -> "120"
 */
const EN: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fourty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

const HI: Record<string, number> = {
  ek: 1, do: 2, teen: 3, tin: 3, chaar: 4, char: 4, paanch: 5, panch: 5, chhe: 6, chhah: 6, che: 6,
  saat: 7, sat: 7, aath: 8, aat: 8, nau: 9, nao: 9, das: 10, dus: 10,
  gyaarah: 11, gyarah: 11, baarah: 12, barah: 12, terah: 13, chaudah: 14, pandrah: 15, solah: 16,
  satrah: 17, athaarah: 18, atharah: 18, unnees: 19, unnis: 19,
  bees: 20, bis: 20, ikkees: 21, baais: 22, teis: 23, chaubees: 24, pachchees: 25, pachees: 25,
  chhabbees: 26, sattaais: 27, sattais: 27, atthaais: 28, atthais: 28, untees: 29, untis: 29,
  tees: 30, tis: 30, chaalees: 40, chalis: 40, chaalis: 40, pachaas: 50, pachas: 50,
  saath: 60, sath: 60, sattar: 70, assi: 80, assii: 80, assee: 80, nabbe: 90, nabbey: 90, navve: 90, nabe: 90,
  ikyaanave: 91, baanave: 92, tiraanave: 93, chauraanave: 94, pachaanave: 95, pachanave: 95,
  chhiyaanave: 96, sattaanave: 97, atthaanave: 98, ninyaanave: 99,
  // Devanagari
  'एक': 1, 'दो': 2, 'तीन': 3, 'चार': 4, 'पांच': 5, 'पाँच': 5, 'छह': 6, 'छः': 6, 'सात': 7, 'आठ': 8, 'नौ': 9, 'दस': 10,
  'बीस': 20, 'तीस': 30, 'चालीस': 40, 'पचास': 50, 'साठ': 60, 'सत्तर': 70, 'अस्सी': 80, 'नब्बे': 90,
};

const HUNDRED = new Set(['hundred', 'sau', 'सौ']);
const JOINERS = new Set(['and', 'aur']);

export function numberWordValue(token: string): number | null {
  if (HUNDRED.has(token)) return 100;
  if (token in EN) return EN[token];
  if (token in HI) return HI[token];
  return null;
}

export function wordsToDigits(text: string): string {
  const toks = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let current: number | null = null;
  const flush = () => {
    if (current !== null) out.push(String(current));
    current = null;
  };

  for (let i = 0; i < toks.length; i++) {
    const tok = toks[i];
    // "one hundred and twenty" -> skip the joiner inside a number run
    if (JOINERS.has(tok) && current !== null && i + 1 < toks.length && numberWordValue(toks[i + 1]) !== null) continue;

    const v = numberWordValue(tok);
    if (v === null) {
      flush();
      out.push(tok);
      continue;
    }
    if (v === 100) {
      if (current !== null && current > 0 && current < 10) current *= 100;
      else {
        flush();
        current = 100;
      }
      continue;
    }
    if (current === null) {
      current = v;
      continue;
    }
    const fitsUnits = v < 10 && current > 0 && current % 10 === 0;
    const fitsTens = v >= 10 && current >= 100 && current % 100 === 0;
    if (fitsUnits || fitsTens) current += v;
    else {
      flush();
      current = v;
    }
  }
  flush();
  return out.join(' ');
}
