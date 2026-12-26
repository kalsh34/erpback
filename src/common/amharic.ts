/** Amharic letters that sound the same are written interchangeably (ሐ/ኀ/ሀ, ሠ/ሰ, ዐ/አ, ፀ/ጸ). */
export function sameSoundAmharic(s: string): string {
  const rows: [number, number][] = [[0x1210, 0x1200], [0x1280, 0x1200], [0x1220, 0x1230], [0x12d0, 0x12a0], [0x1340, 0x1338]];
  return [...s].map((ch) => {
    const code = ch.codePointAt(0)!;
    for (const [from, to] of rows) if (code >= from && code < from + 7) return String.fromCodePoint(to + (code - from));
    return ch;
  }).join('').replace(/ሃ/g, 'ሀ').replace(/ኣ/g, 'አ');
}

/** One consonant per row of the Ethiopic block, from U+1200 in steps of 8. */
const ROWS = ['h', 'l', 'h', 'm', 's', 'r', 's', 'S', 'k', 'k', 'k', 'k', 'b', 'v', 't', 'C', 'h', 'h', 'n', 'N', '', 'k', 'k', 'h', 'h', 'w', '', 'z', 'j', 'y', 'd', 'd', 'j', 'g', 'g', 'g', 't', 'C', 'p', 's', 's', 'f', 'p'];

/**
 * The consonants of a name, so "Abebe" and "አበበ" can be compared across the
 * two alphabets. Only for finding candidates: the name found is always shown.
 */
export function soundKey(name: string): string {
  let out = '';
  for (const ch of name.normalize('NFKC').toLowerCase()) {
    const code = ch.codePointAt(0)!;
    if (code >= 0x1200 && code < 0x1200 + ROWS.length * 8) out += ROWS[(code - 0x1200) >> 3];
    else if (/[a-z]/.test(ch)) out += ch;
  }
  if (/[a-z]/.test(name.toLowerCase())) {
    out = out.replace(/([a-z])\1+/g, '$1').replace(/sh/g, 'S').replace(/ch/g, 'C').replace(/gn|ny/g, 'N').replace(/ph/g, 'p').replace(/th/g, 't').replace(/ts/g, 's').replace(/zh/g, 'j').replace(/q|c/g, 'k').replace(/[aeiou]/g, '');
  }
  // Foreign names switch between t and ch (Portugal, ፖርቹጋል).
  return out.replace(/C/g, 't');
}
