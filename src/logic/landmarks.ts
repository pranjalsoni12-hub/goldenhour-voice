/**
 * Spoken-landmark location (0 ms, deterministic): when there is no GPS and no WhatsApp pin, the
 * caller's own words place the crash - "सिल्क बोर्ड के पास", "near Silk Board flyover",
 * "Electronic City Phase 1", "Hosur Road toll", "Wipro gate ke paas", "NH-44".
 *
 * Known places on the corridor come from a small gazetteer; otherwise a generic landmark noun
 * (petrol pump, temple, metro station, signal…) with the word before it. "मेरे पास" / "उसके पास"
 * (I have / near him) never count - only a real place does.
 */
export interface Landmark {
  /** Display form ("Silk Board flyover"). */
  text: string;
  /** The caller's words around it. */
  quote: string;
}

interface Place {
  name: string;
  re: RegExp;
}

/** The demo corridor: Silk Board -> Hosur Road -> Electronic City -> Attibele (NH-44). */
const PLACES: readonly Place[] = [
  { name: 'Silk Board', re: /silk\s*board|सिल्क\s*बोर्ड/i },
  { name: 'Electronic City', re: /electronics?\s*city|इलेक्ट्रॉनिक्?स?\s*सिटी|इलेक्ट्रोनिक्?स?\s*सिटी/i },
  { name: 'Hosur Road', re: /hosur\s*road|होसुर\s*रोड|होसूर\s*रोड/i },
  { name: 'Wipro gate', re: /wipro|विप्रो/i },
  { name: 'Infosys gate', re: /infosys|इंफोसिस|इन्फोसिस/i },
  { name: 'NH-44', re: /\bnh\s*-?\s*44\b|एनएच\s*-?\s*44|national\s*highway\s*44|नेशनल\s*हाईवे\s*44/i },
  { name: 'Bommasandra', re: /bommasandra|बोम्मसंद्रा|बोम्मासंद्रा/i },
  { name: 'Attibele', re: /attibele|अत्तिबेले|अतिबेले/i },
  { name: 'Chandapura', re: /chandapura|चंदापुरा|चन्दापुरा/i },
  { name: 'Bommanahalli', re: /bommanahalli|बोम्मनहल्ली/i },
  { name: 'Kudlu Gate', re: /kudlu|कुडलू|कूडलू/i },
  { name: 'Singasandra', re: /singasandra|सिंगसंद्रा/i },
  { name: 'Hebbagodi', re: /hebbagodi|हेब्बगोडी/i },
  { name: 'HSR Layout', re: /\bhsr\b|एचएसआर/i },
  { name: 'Madiwala', re: /madiwala|मडिवाला|मडीवाला/i },
  { name: 'Narayana Health City', re: /narayana\s*(?:health|hrudayalaya)|नारायण\s*(?:हेल्थ|हृदयालय)/i },
];

/** Qualifiers that make the spot precise ("Silk Board flyover", "Hosur Road toll"). */
const QUALIFIERS: ReadonlyArray<{ word: string; re: RegExp }> = [
  { word: 'flyover', re: /flyover|फ्लाई\s*ओवर|फ्लायओवर|फ्लाईओवर/i },
  { word: 'toll', re: /toll|टोल/i },
  { word: 'junction', re: /junction|जंक्शन/i },
  { word: 'signal', re: /signal|सिग्नल/i },
  { word: 'underpass', re: /underpass|अंडरपास/i },
  { word: 'metro station', re: /metro|मेट्रो/i },
  { word: 'bus stop', re: /bus\s*stop|बस\s*स्टॉप|बस\s*स्टाप/i },
];

/** Generic landmark nouns (no known place named): "HP petrol pump ke paas", "near the temple". */
const GENERIC =
  /((?:[\p{L}\p{M}\p{N}]+\s+){0,2}?)(petrol\s*pump|पेट्रोल\s*पंप|temple|मंदिर|mosque|मस्जिद|church|चर्च|school|स्कूल|mall|मॉल|bus\s*stop|बस\s*स्टॉप|metro\s*station|मेट्रो\s*स्टेशन|flyover|फ्लाईओवर|फ्लायओवर|toll\s*(?:plaza|gate|naka)?|टोल\s*(?:प्लाज़ा|प्लाजा|नाका)?|signal|सिग्नल|bridge|पुल|chowk|चौक|circle|सर्कल|junction|जंक्शन|underpass|अंडरपास|dhaba|ढाबा)/iu;

/** 1-2 words after a generic noun that still name the spot: "हनुमान मंदिर व्हाइट फील्ड के पास". */
const TAIL = /^((?:\s+[\p{L}\p{M}\p{N}]+){1,2}?)\s+(?:के\s*(?:पास|सामने|नज़दीक|नजदीक)|ke\s*(?:paas|pass|saamne|samne))/iu;

/** Words before a generic noun that are not part of its name. */
const NOT_A_NAME = /^(?:near|the|a|an|at|by|is|we|are|i|am|hum|main|मैं|हम|के|पास|ke|paas|in|on|of|से|se|है|hai|yahan|यहाँ|यहां|wahan|वहाँ|bilkul|just|right|ek|एक)$/i;

/** "मेरे पास" / "उसके पास" / "patient ke paas" - possession or the patient, never a place. */
const LOCATION_CUE = /के\s*पास|के\s*सामने|के\s*नज़दीक|के\s*नजदीक|ke\s*paas|ke\s*pass|ke\s*saamne|ke\s*samne|\bnear\b|\bat\b|पर\s|\bpe\b|\bpar\b|में|\bmein\b|\bphase\b|फेज़|फेज/i;

const clauseOf = (text: string, index: number): string => {
  const before = text.slice(0, index).split(/[,.;!?।]/).pop() ?? '';
  const after = text.slice(index).split(/[,.;!?।]/)[0] ?? '';
  return `${before}${after}`.replace(/\s+/g, ' ').trim().slice(0, 80);
};

export function extractLandmark(raw: string): Landmark | null {
  const text = raw.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  for (const p of PLACES) {
    const m = p.re.exec(text);
    if (!m) continue;
    const clause = clauseOf(text, m.index);
    let name = p.name;
    if (name === 'Electronic City') {
      const phase = /(?:phase|फेज़?)\s*-?\s*(1|2|one|two|एक|दो|I{1,2})\b/i.exec(clause);
      if (phase) name += ` Phase ${/^(?:2|two|दो|II)$/i.test(phase[1]) ? 2 : 1}`;
    }
    const q = QUALIFIERS.find((x) => x.re.test(clause) && !name.toLowerCase().includes(x.word));
    if (q) name += ` ${q.word}`;
    return { text: name, quote: clause };
  }
  if (!LOCATION_CUE.test(text)) return null;
  const g = GENERIC.exec(text);
  if (!g) return null;
  const lead = (g[1] ?? '').trim().split(/\s+/).filter((w) => w && !NOT_A_NAME.test(w));
  const noun = g[2].replace(/\s+/g, ' ').trim();
  const tail = (TAIL.exec(text.slice(g.index + g[0].length))?.[1] ?? '').trim().split(/\s+/).filter((w) => w && !NOT_A_NAME.test(w));
  const name = [...lead, noun, ...tail].join(' ').replace(/^\p{Ll}/u, (c) => c.toUpperCase());
  return { text: name, quote: clauseOf(text, g.index) };
}

/** How the location reads on every screen (with its source badge). */
export const APPROX_CORRIDOR = 'Electronic City / Hosur Road — approx.';
