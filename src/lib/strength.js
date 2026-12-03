/**
 * Passphrase strength estimate for the Create Vault and Change Passphrase forms (spec §4.3).
 *
 * A small, dependency-free heuristic, not a cracking simulator. It:
 *   1. refuses an embedded list of very common passwords (compared lower-cased, after stripping
 *      leading/trailing digits and symbols, and after undoing common "leet" substitutions);
 *   2. collapses the patterns attackers try first: repeated words or chunks ("dogdog"), runs of
 *      one character ("aaaa"), alphabet / number sequences ("abcd", "1234") and keyboard walks
 *      ("qwerty", "asdf");
 *   3. estimates entropy as (remaining length) × log2(character pool size), so both length and
 *      character-class variety count.
 * It runs on every keystroke, so it stays synchronous and cheap. Analysis uses the NFKC form,
 * because that is what the vault actually feeds to PBKDF2 (full-width "ｐａｓｓｗｏｒｄ" is
 * "password").
 */

export const MIN_PASSPHRASE_LENGTH = 10;

const LABELS = /** @type {const} */ (['Very weak', 'Weak', 'Fair', 'Good', 'Strong']);

const HINT_LENGTH = `Use at least ${MIN_PASSPHRASE_LENGTH} characters`;
const HINT_COMMON = 'Avoid common passwords';
const HINT_REPEAT = 'Avoid repeated characters';
const HINT_SEQUENCE = 'Avoid sequences like 1234 or abcd';
const HINT_WORDS = 'Try a few unrelated words';

/** Estimated-entropy thresholds (bits) for scores 1, 2, 3 and 4. */
const SCORE_THRESHOLDS = [28, 36, 60, 80];

/** Inputs longer than this skip the (quadratic) whole-string repetition check. */
const MAX_REPETITION_CHECK = 256;
/** No entry in the common list is longer than this, so longer inputs skip the lookup. */
const MAX_COMMON_CHECK = 64;

/**
 * Very common passwords and base words, lower-cased. Compiled from the top of public
 * breach-frequency lists plus a few app-specific words. Trivial variants (Password123!,
 * p@ssw0rd, monkey1, 2024dragon …) are caught by the normalisation in isCommon().
 */
const COMMON_PASSWORDS = new Set([
  // Passwords about passwords (and this app)
  'password', 'passw0rd', 'password1', 'pass', 'passwd', 'passpass', 'mypassword', 'mypass',
  'masterpassword', 'passphrase', 'mypassphrase', 'secret', 'access', 'letmein', 'trustno1',
  'changeme', 'default', 'temp', 'test', 'testing', 'guest', 'user', 'admin', 'administrator',
  'root', 'toor', 'login', 'welcome', 'master', 'super', 'secure', 'security', 'private', 'vault',
  'pulseauth', 'authenticator',
  // Digits
  '123456', '1234567', '12345678', '123456789', '1234567890', '12345', '1234', '123123',
  '123321', '654321', '111111', '000000', '121212', '112233', '159753', '987654321', '666666',
  '696969', '777777', '555555', '11111111', '88888888', '147258369', '789456123',
  // Keyboard walks
  'qwerty', 'qwertyuiop', 'qwerty123', 'qwertz', 'azerty', 'asdf', 'asdfgh', 'asdfghjkl',
  'zxcvbnm', 'zxcvbn', 'qazwsx', 'qazwsxedc', 'qazwsxedcrfv', '1qaz2wsx', '1qaz2wsx3edc',
  'zaq12wsx', 'zaq1zaq1', 'zaq1xsw2', '1q2w3e4r', '1q2w3e4r5t', '1q2w3e4r5t6y', '1q2w3e',
  'q1w2e3r4', 'qweasd', 'qweasdzxc', 'asdasd', 'abc123', 'abcdef', 'abcd1234', 'aa123456',
  'a1b2c3', 'abcabc',
  // Affection and phrases
  'iloveyou', 'iloveu', 'loveme', 'lovely', 'love', 'whatever', 'hello', 'hellohello',
  'nothing', 'forever', 'freedom', 'family', 'friends', 'angel', 'baby', 'babygirl',
  'princess', 'sunshine', 'flower', 'cookie', 'cheese', 'chocolate', 'banana', 'pepper',
  'ginger', 'money', 'killer', 'cowboy', 'shadow',
  // Animals, colours, seasons
  'monkey', 'dragon', 'tiger', 'maggie', 'buster', 'tigger', 'summer', 'winter', 'spring',
  'autumn', 'silver', 'orange', 'purple',
  // Names
  'charlie', 'jordan', 'hunter', 'michael', 'jennifer', 'jessica', 'ashley', 'michelle',
  'daniel', 'thomas', 'robert', 'andrew', 'joshua', 'matthew', 'nicole',
  // Sport, teams, cars
  'football', 'baseball', 'basketball', 'soccer', 'hockey', 'golf', 'yankees', 'liverpool',
  'arsenal', 'chelsea', 'barcelona', 'mustang', 'ferrari', 'corvette', 'harley',
  // Pop culture and brands
  'superman', 'batman', 'spiderman', 'starwars', 'pokemon', 'minecraft', 'fortnite', 'roblox',
  'naruto', 'matrix', 'blink182', 'computer', 'internet', 'google', 'facebook', 'apple',
  'samsung', 'london',
]);

/** Reverses the usual "leet" substitutions; '1' is tried as both 'i' and 'l'. */
const LEET = /** @type {Record<string, string>} */ ({
  0: 'o', 3: 'e', 4: 'a', 5: 's', 7: 't', 8: 'b', '@': 'a', $: 's', '!': 'i', '|': 'l', '+': 't',
});

const LEADING_NON_LETTERS = /^[^\p{L}]+/u;
const TRAILING_NON_LETTERS = /[^\p{L}]+$/u;

const KEYBOARD_ROWS = ['1234567890', 'qwertyuiop', 'asdfghjkl', 'zxcvbnm'];

/**
 * @param {string} text  lower-cased
 * @param {'i'|'l'} one  replacement for the digit 1
 */
function unleet(text, one) {
  let out = '';
  for (const ch of text) out += ch === '1' ? one : (LEET[ch] ?? ch);
  return out;
}

/**
 * True when `lower` is a very common password or a trivial variant of one.
 * @param {string} lower  lower-cased candidate
 */
function isCommon(lower) {
  if (!lower || lower.length > MAX_COMMON_CHECK) return false;
  const bases = new Set([lower, lower.replace(/\s+/g, '')]);
  for (const base of bases) {
    const stems = [
      base,
      base.replace(TRAILING_NON_LETTERS, ''), // password123!  → password
      base.replace(LEADING_NON_LETTERS, '').replace(TRAILING_NON_LETTERS, ''), // 2024dragon! → dragon
      base.replace(/\d+$/, ''), // $ecret123 → $ecret (un-leeted below)
    ];
    for (const stem of stems) {
      if (!stem) continue;
      if (COMMON_PASSWORDS.has(stem)) return true;
      for (const one of /** @type {const} */ (['i', 'l'])) {
        const plain = unleet(stem, one);
        if (COMMON_PASSWORDS.has(plain) || COMMON_PASSWORDS.has(plain.replace(TRAILING_NON_LETTERS, ''))) {
          return true;
        }
      }
    }
  }
  return false;
}

/** Drops words that repeat an earlier word ("dog cat dog" → "dog cat"). */
function dedupeWords(text, flags) {
  const seen = new Set();
  const kept = [];
  for (const word of text.split(/\s+/)) {
    if (!word) continue;
    if (seen.has(word)) {
      flags.repeat = true;
      continue;
    }
    seen.add(word);
    kept.push(word);
  }
  return kept.join(' ');
}

/** Collapses a string made of one repeated chunk ("hunter2hunter2" → "hunter2"). */
function collapseRepetition(text, flags) {
  if (text.length > MAX_REPETITION_CHECK) return text;
  const match = /^(.+?)\1+$/su.exec(text);
  if (!match) return text;
  flags.repeat = true;
  return match[1];
}

/** Collapses runs of 3+ identical characters to one ("aaaa" → "a"). */
function collapseRuns(text, flags) {
  return text.replace(/(.)\1{2,}/gsu, (_run, ch) => {
    flags.repeat = true;
    return ch;
  });
}

/** +1 / −1 when b follows a in the alphabet or among digits, else 0. */
function alphabetStep(a, b) {
  const letters = a >= 'a' && a <= 'z' && b >= 'a' && b <= 'z';
  const digits = a >= '0' && a <= '9' && b >= '0' && b <= '9';
  if (!letters && !digits) return 0;
  const step = b.charCodeAt(0) - a.charCodeAt(0);
  return step === 1 || step === -1 ? step : 0;
}

/** +1 / −1 when b is the next / previous key on the same QWERTY row as a, else 0. */
function keyboardStep(a, b) {
  for (const row of KEYBOARD_ROWS) {
    const i = row.indexOf(a);
    if (i === -1) continue;
    const j = row.indexOf(b);
    if (j === -1) return 0;
    const step = j - i;
    return step === 1 || step === -1 ? step : 0;
  }
  return 0;
}

/**
 * Marks every character after the first in each run of consistent steps (same direction) whose
 * length reaches minLength(firstChar).
 */
function markRuns(chars, drop, stepOf, minLength, flags) {
  let start = 0;
  let direction = 0;
  for (let i = 1; i <= chars.length; i += 1) {
    const step = i < chars.length ? stepOf(chars[i - 1], chars[i]) : 0;
    if (step !== 0 && (direction === 0 || step === direction)) {
      direction = step;
      continue;
    }
    if (direction !== 0 && i - start >= minLength(chars[start])) {
      for (let j = start + 1; j < i; j += 1) drop[j] = true;
      flags.sequence = true;
    }
    // A change of direction starts a new run at the previous character.
    start = step !== 0 ? i - 1 : i;
    direction = step;
  }
}

/**
 * Collapses sequences: digits from 3 ("123"), letters from 4 ("abcd"; three-letter runs such as
 * "rst" in "first" are too common in real words) and keyboard walks from 4 ("asdf", "7890").
 */
function collapseSequences(text, flags) {
  const chars = Array.from(text);
  const drop = new Array(chars.length).fill(false);
  markRuns(chars, drop, alphabetStep, (ch) => (ch >= '0' && ch <= '9' ? 3 : 4), flags);
  markRuns(chars, drop, keyboardStep, () => 4, flags);
  return chars.filter((_ch, i) => !drop[i]).join('');
}

/** Size of the character pool the passphrase draws from (bigger = more guesses per char). */
function poolSize(text) {
  let pool = 0;
  if (/[a-z]/.test(text)) pool += 26;
  if (/[A-Z]/.test(text)) pool += 26;
  if (/[0-9]/.test(text)) pool += 10;
  if (/[!-\/:-@[-`{-~]/.test(text)) pool += 32; // ASCII punctuation (32 characters)
  if (/\s/.test(text)) pool += 1;
  if (/[^\x00-\x7F]/.test(text)) pool += 100; // accented letters, other scripts, emoji
  return pool > 0 ? pool : 10;
}

/**
 * Scores a passphrase.
 * @param {string} pw
 * @returns {{ score: 0|1|2|3|4, label: 'Very weak'|'Weak'|'Fair'|'Good'|'Strong',
 *             percent: number, hints: string[], acceptable: boolean }}
 */
export function scorePassphrase(pw) {
  const raw = typeof pw === 'string' ? pw : '';
  if (raw.length === 0) {
    return { score: 0, label: LABELS[0], percent: 0, hints: [HINT_LENGTH], acceptable: false };
  }

  const text = raw.normalize('NFKC');
  const lower = text.toLowerCase();
  const flags = { repeat: false, sequence: false };

  // Strip the structure a guesser would try first, then measure what is left.
  let core = dedupeWords(lower, flags);
  core = collapseRepetition(core, flags);
  const common = isCommon(lower) || isCommon(core);
  const reduced = collapseSequences(collapseRuns(core, flags), flags);

  const effectiveLength = Array.from(reduced).length;
  const bits = effectiveLength * Math.log2(poolSize(text));

  let score = 0;
  for (const threshold of SCORE_THRESHOLDS) if (bits >= threshold) score += 1;
  if (common) score = 0;
  if (raw.length < MIN_PASSPHRASE_LENGTH) score = Math.min(score, 1);

  /** @type {string[]} */
  const hints = [];
  if (raw.length < MIN_PASSPHRASE_LENGTH) hints.push(HINT_LENGTH);
  if (score <= 2) {
    if (common) hints.push(HINT_COMMON);
    if (flags.repeat) hints.push(HINT_REPEAT);
    if (flags.sequence) hints.push(HINT_SEQUENCE);
    hints.push(HINT_WORDS);
  }

  return {
    score: /** @type {0|1|2|3|4} */ (score),
    label: LABELS[score],
    percent: score === 0 ? 10 : score * 25,
    hints,
    acceptable: raw.length >= MIN_PASSPHRASE_LENGTH && score >= 2,
  };
}
