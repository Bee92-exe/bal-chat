import { readFileSync } from "node:fs";

/**
 * Original, lightweight text rules for BAL-Chat.
 *
 * Tiers:
 *   1 (contact) — phone numbers, email, links, social handles. Blocked, no strike.
 *   2 (abuse)   — insults and profanity in English, Banglish, and Bangla. Blocked, one strike.
 *   3 (severe)  — threats, sexual violence, and encouraging self-harm. Blocked, one strike, immediate pause.
 *
 * Operators can add extra rules from a startup file or from the admin page.
 * Rules are deliberately simple and local. They are a first guard, not a full classifier.
 */

export type RuleTier = 1 | 2 | 3;
export type RuleCategory = "contact" | "abuse" | "severe";

export interface ModerationHit {
  tier: RuleTier;
  category: RuleCategory;
}

export interface ModerationSettings {
  enabled: boolean;
  strikeLimit: number;
  strikeWindowHours: number;
}

/** Extra operator rules layered on top of the built-in rules. */
export interface ModerationWordLists {
  severe: string[];
  abuse: string[];
}

export const MAX_WORD_RULES_PER_LIST = 500;
export const MAX_WORD_RULE_LENGTH = 100;

const LEET: Record<string, string> = {
  "0": "o",
  "1": "i",
  "3": "e",
  "4": "a",
  "5": "s",
  "7": "t",
  "@": "a",
  $: "s"
};

const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060\ufeff]/g;

const SEVERE_RULES = [
  // English
  "kill yourself",
  "kys",
  "kms",
  "i will kill you",
  "ill kill you",
  "i will rape you",
  "ill rape you",
  "go die",
  "hope you die",
  "rape",
  "child porn",
  "underage nude",
  // Banglish
  "mere felbo",
  "mera felbo",
  "toke mere",
  "toke marbo",
  "dhorshon",
  "choto meye",
  "kom boyosher",
  "nude chobi",
  // Bangla
  "মেরে ফেলব",
  "মেরে ফেলবো",
  "ধর্ষণ",
  "ধর্ষন",
  "শিশু যৌন",
  "কম বয়সী",
  "নুড ছবি"
];

const ABUSE_RULES = [
  // English
  "fuck",
  "fucker",
  "motherfucker",
  "shit",
  "bullshit",
  "bitch",
  "bastard",
  "asshole",
  "slut",
  "whore",
  "dickhead",
  "cunt",
  "retard",
  "idiot",
  "stupid",
  "dumbass",
  "stfu",
  // Banglish
  "chuda",
  "chudi",
  "madarchod",
  "madarchud",
  "bokachoda",
  "boka choda",
  "harami",
  "haramjada",
  "kutta",
  "kuttar bachcha",
  "khanki",
  "khankir",
  "magi",
  "randi",
  "voda",
  "vuda",
  "loda",
  "lauda",
  "gandu",
  "chosh",
  "nikucho",
  "niku cho",
  "bainchod",
  "bahenchod",
  "bhosdike",
  "bhosdi",
  "chutiya",
  "chutia",
  "chutiye",
  // Bangla
  "চুদ",
  "চুদা",
  "মাদারচোদ",
  "মাদারচুদ",
  "বোকাচোদা",
  "হারামি",
  "হারামজাদা",
  "কুত্তা",
  "কুত্তার বাচ্চা",
  "খানকি",
  "খানকির",
  "মাগি",
  "রান্ডি",
  "ভোদা",
  "ভোঁদা",
  "লোডা",
  "গান্ডু",
  "চোষ",
  "নিকুচো",
  "বাইনচোদ",
  "চুতিয়া"
];

const EMAIL_PATTERN = /[a-z0-9._%+-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+/;
const URL_PATTERN = /(?:https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|net|org|info|xyz|bd|io|me|link|site|online|app)\b)/;
const SOCIAL_PATTERN = /\b(?:whats ?app|telegram|instagram|insta|snapchat|discord|facebook|fb id|messenger)\b/;
const LOCAL_PHONE_PATTERN = /(?:\+?88)?01[3-9]\d{8}(?!\d)/;
const LONG_DIGITS_PATTERN = /\+?\d{10,15}(?!\d)/;

function stripInvisible(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(INVISIBLE, "");
}

/**
 * Lowercase, strip invisible characters, map common leet digits, replace
 * punctuation with spaces, and squeeze repeated characters. Rules use the same
 * function, so "k1ll yourseeeelf" and "kill yourself" meet in the middle.
 */
export function normalizeWords(input: string): string {
  let text = stripInvisible(input);
  text = text.replace(/[013457@$]/g, (char) => LEET[char] ?? char);
  text = text.replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();
  if (!text) return "";
  return text.replace(/(.)\1+/gu, "$1");
}

const SEVERE_NORMALIZED = SEVERE_RULES.map(normalizeWords);
const ABUSE_NORMALIZED = ABUSE_RULES.map(normalizeWords);

/**
 * A custom rule whose normalised form is a single Latin letter or digit
 * (for example "kkk" -> "k", or "111" -> "i" through the leet map)
 * would prefix-match almost any normal Banglish or English word
 * starting with that character, so it must never be armed. Short
 * Bangla rules are not affected: they do not normalise to [a-z0-9].
 */
function isCollapsedRuleKey(key: string): boolean {
  return /^[a-z0-9]$/.test(key);
}

/** True when a raw custom rule collapses to one Latin letter/digit. */
export function isCollapsedWordRule(rule: string): boolean {
  return isCollapsedRuleKey(normalizeWords(rule));
}

function collapsedRuleMessage(rule: string, key: string): string {
  return `rule "${rule}" would match almost any message with a word starting with "${key}"; use a longer, more specific word`;
}

/** Trim, drop duplicates, and cap a custom rule list. */
function cleanWordRules(
  rules: readonly string[],
  cap: number = MAX_WORD_RULES_PER_LIST
): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of rules) {
    const rule = raw.trim();
    if (!rule || Array.from(rule).length > MAX_WORD_RULE_LENGTH) continue;
    const key = normalizeWords(rule);
    // Ingestion paths reject collapsed rules with a clear error before
    // this point; dropping them here is defence in depth for merged or
    // otherwise unvalidated lists, so one can never be armed silently.
    if (!key || isCollapsedRuleKey(key) || seen.has(key)) continue;
    seen.add(key);
    cleaned.push(rule);
  }
  return cleaned.slice(0, cap);
}

/**
 * Read custom rules from a text file. One rule per line.
 * Blank lines and lines that start with # are ignored. A line can start with
 * "severe:" or "abuse:" to pick the tier; a plain line is an abuse rule.
 */
export function parseModerationWordFile(content: string): ModerationWordLists {
  const severe: string[] = [];
  const abuse: string[] = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    // (.*), not (.+): an empty "severe:" / "abuse:" line is an empty
    // rule to skip, not a literal abuse rule named "severe:".
    const match = /^(severe|abuse)\s*:\s*(.*)$/i.exec(line);
    const target = match && match[1]!.toLowerCase() === "severe" ? severe : abuse;
    const rule = (match ? match[2]! : line).trim();
    if (!rule) continue;
    // Overlong lines keep their existing treatment (dropped by
    // cleanWordRules below); only a rule that could actually be
    // armed is rejected loudly here.
    if (Array.from(rule).length > MAX_WORD_RULE_LENGTH) {
      target.push(rule);
      continue;
    }
    const key = normalizeWords(rule);
    if (isCollapsedRuleKey(key)) {
      throw new Error(
        `Moderation word file ${collapsedRuleMessage(rule, key)}. Fix or remove that line.`
      );
    }
    target.push(rule);
  }
  return { severe: cleanWordRules(severe), abuse: cleanWordRules(abuse) };
}

export function readModerationWordFile(path: string): ModerationWordLists {
  let content: string;
  try {
    content = readFileSync(path, "utf8");
  } catch (error) {
    throw new Error(
      `MODERATION_WORDS_FILE could not be read at "${path}": ${error instanceof Error ? error.message : String(error)}`
    );
  }
  return parseModerationWordFile(content);
}

/** Check an admin-supplied word list object. Missing lists count as empty. */
export function validateWordLists(
  value: unknown
): { ok: true; lists: ModerationWordLists } | { ok: false; error: string } {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {
      ok: false,
      error: "moderation_words must be an object with severe and abuse arrays of strings."
    };
  }
  const data = value as { severe?: unknown; abuse?: unknown };
  const readList = (input: unknown, name: string): string[] | string => {
    if (input === undefined) return [];
    if (!Array.isArray(input)) return `moderation_words.${name} must be an array of strings.`;
    if (input.length > MAX_WORD_RULES_PER_LIST) {
      return `moderation_words.${name} can hold at most ${MAX_WORD_RULES_PER_LIST} rules.`;
    }
    const rules: string[] = [];
    for (const item of input) {
      if (typeof item !== "string") return `moderation_words.${name} must be an array of strings.`;
      const rule = item.trim();
      if (!rule) continue;
      if (Array.from(rule).length > MAX_WORD_RULE_LENGTH) {
        return `Each moderation_words.${name} rule must be ${MAX_WORD_RULE_LENGTH} characters or fewer.`;
      }
      const key = normalizeWords(rule);
      if (isCollapsedRuleKey(key)) {
        return `moderation_words.${name} ${collapsedRuleMessage(rule, key)}.`;
      }
      rules.push(rule);
    }
    return rules;
  };

  const severe = readList(data.severe, "severe");
  if (typeof severe === "string") return { ok: false, error: severe };
  const abuse = readList(data.abuse, "abuse");
  if (typeof abuse === "string") return { ok: false, error: abuse };
  return { ok: true, lists: { severe: cleanWordRules(severe), abuse: cleanWordRules(abuse) } };
}

/**
 * Combine several custom rule sets into one, with duplicates removed.
 * Each source list was already capped where it was accepted (the startup
 * file parse and the admin validator), so merging must not re-apply the
 * per-list cap to the combined list: with 500 startup rules, that would
 * silently discard every validated admin rule. The cap here is one
 * per-list allowance per input list, which keeps both validated lists
 * whole while still bounding a caller that hands in unvalidated lists.
 */
export function mergeWordLists(...lists: ModerationWordLists[]): ModerationWordLists {
  const cap = MAX_WORD_RULES_PER_LIST * lists.length;
  return {
    severe: cleanWordRules(lists.flatMap((list) => list.severe), cap),
    abuse: cleanWordRules(lists.flatMap((list) => list.abuse), cap)
  };
}

/**
 * Prepared matchers.
 *
 * Matching used to build a RegExp per rule per message, which cost about
 * 90 ms for an unblocked message at the maximum custom list sizes (two
 * sources of 500 severe + 500 abuse rules). Rules are now prepared once
 * into length-indexed sets, a phrase trie, and an Aho-Corasick
 * automaton, so per-message work depends on the message length, not
 * on how many rules are configured, and no
 * RegExp is ever built from rule text.
 *
 * Rule semantics, by shape of the normalised rule:
 *   - single Latin word: a Latin run starting with the rule matches
 *     (suffixes allowed, so "fucking" matches "fuck"). The run is a
 *     maximal [a-z0-9]+ stretch, so a Bangla letter beside the rule
 *     is a boundary ("আrape" matches) while a Latin letter before it
 *     is not ("আgrape" does not, because the run is "grape");
 *   - Latin phrase: the exact token sequence matches, with the same
 *     [a-z0-9] boundaries at both ends ("আgo die" and "go dieবাংলা"
 *     match, but an intervening Bangla word breaks the phrase, so
 *     "go বাংলা die" and "go আdie" do not). A phrase word split by
 *     punctuation still matches ("go di-e");
 *   - joined/spelled Latin forms: a rule whose letters total at least
 *     four also matches when typed as one joined token ("killyourself"),
 *     with punctuation inserted between its letters ("sui-cide",
 *     "sui.cide"), or spelled out letter by letter ("s u i c i d e").
 *     Punctuation beside a separated form is a boundary, so a
 *     neighbouring word does not hide it ("hey,f-uck" and
 *     "f-uck,hello" match). Typed whitespace between multi-letter
 *     chunks is an ordinary word boundary and never joins them, so
 *     normal Banglish such as "ami rap e valo" or "gan du ta sundor"
 *     is not flagged. Shorter separated forms ("k y s") stay
 *     unflagged, and a suffix after a separated form ("sui-cides")
 *     is deliberately not matched, both to avoid flagging normal text;
 *   - non-Latin (Bangla) rules: substring match on the spaced words
 *     form, so inflections and suffixes match and a rule space may
 *     correspond to punctuation ("মেরে,ফেলব"). Ordinary punctuation
 *     between Bangla words is never joined away before substring
 *     matching, so "মা,গিয়েছি" does not become the abuse rule "মাগি".
 *     Punctuation inserted inside a Bangla word is covered instead
 *     by a bounded exact candidate: the split form must be the whole
 *     candidate between punctuation boundaries ("ধর্.ষণ" and
 *     "আমি,ধর্.ষণ" match), and a suffix after a split form
 *     ("ধর্.ষণকারী") is not matched, the same trade-off as Latin.
 *     A phrase word split by punctuation matches ("মে.রে ফেলব"),
 *     and the final phrase word may carry an unsplit suffix
 *     ("মে.রে ফেলবো"). A mixed-script rule keeps the same coverage:
 *     the candidate may cross the bare script change inside the
 *     rule, so "মা.দারchod" matches a configured "মাদারchod" just
 *     as the plain form does by substring, while typed whitespace
 *     still never joins ("মা দারchod" does not match).
 *
 * Repeated letters are squeezed during normalisation, so a rule such as
 * "harassment" is stored as "harasment". The joined and spelled forms
 * are also checked squeezed, which keeps a repeated letter split by a
 * separator ("haras.sment", "h a r a s s m e n t") matching.
 */

interface TokenTrieNode {
  children: Map<string, TokenTrieNode>;
  phraseEnd: boolean;
  /** Longest child token length; bounds piece-group accumulation. */
  maxChildLength: number;
  /** Distinct lengths of child tokens that end a phrase. */
  phraseEndChildLengths: number[];
}

function newTokenTrieNode(): TokenTrieNode {
  return {
    children: new Map(),
    phraseEnd: false,
    maxChildLength: 0,
    phraseEndChildLengths: []
  };
}

/** Fill in the child-length bounds once every phrase is inserted. */
function finalizeTokenTrie(root: TokenTrieNode): void {
  const stack = [root];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const endLengths = new Set<number>();
    for (const [token, child] of node.children) {
      if (token.length > node.maxChildLength) {
        node.maxChildLength = token.length;
      }
      if (child.phraseEnd) endLengths.add(token.length);
      stack.push(child);
    }
    node.phraseEndChildLengths = [...endLengths].sort((a, b) => a - b);
  }
}

/** Aho-Corasick automaton over the non-Latin substring rules. */
interface SubstringMatcher {
  nodes: Array<{
    children: Map<string, number>;
    fail: number;
    output: boolean;
  }>;
}

function buildSubstringMatcher(patterns: string[]): SubstringMatcher | null {
  if (patterns.length === 0) return null;
  const nodes: SubstringMatcher["nodes"] = [
    { children: new Map(), fail: 0, output: false }
  ];
  for (const pattern of patterns) {
    let state = 0;
    for (const char of pattern) {
      let next = nodes[state]!.children.get(char);
      if (next === undefined) {
        next = nodes.length;
        nodes[state]!.children.set(char, next);
        nodes.push({ children: new Map(), fail: 0, output: false });
      }
      state = next;
    }
    nodes[state]!.output = true;
  }
  // Failure links, breadth-first so each link target is final before use.
  const queue: number[] = [];
  for (const child of nodes[0]!.children.values()) {
    nodes[child]!.fail = 0;
    queue.push(child);
  }
  for (let head = 0; head < queue.length; head += 1) {
    const state = queue[head]!;
    for (const [char, child] of nodes[state]!.children) {
      let fail = nodes[state]!.fail;
      while (fail !== 0 && !nodes[fail]!.children.has(char)) {
        fail = nodes[fail]!.fail;
      }
      const target = nodes[fail]!.children.get(char);
      nodes[child]!.fail = target === undefined || target === child ? 0 : target;
      nodes[child]!.output =
        nodes[child]!.output || nodes[nodes[child]!.fail]!.output;
      queue.push(child);
    }
  }
  return { nodes };
}

function matchesSubstring(matcher: SubstringMatcher, text: string): boolean {
  let state = 0;
  for (const char of text) {
    while (state !== 0 && !matcher.nodes[state]!.children.has(char)) {
      state = matcher.nodes[state]!.fail;
    }
    state = matcher.nodes[state]!.children.get(char) ?? 0;
    if (matcher.nodes[state]!.output) return true;
  }
  return false;
}

interface PreparedRules {
  /** Single-word Latin rules, matched as a Latin-run prefix. */
  singleWords: Set<string>;
  /** Distinct lengths in singleWords, ascending. */
  singleLengths: number[];
  /** Every phrase rule, Latin and non-Latin, by normalised token. */
  phrases: TokenTrieNode;
  /** Joined Latin rule forms of at least four letters/digits. */
  compact: Set<string>;
  /** Single-token non-Latin rules, matched as a bounded candidate. */
  nonLatinExact: Set<string>;
  /** Longest compact or non-Latin exact form; bounds candidates. */
  candidateMaxLength: number;
  /** Distinct candidate form lengths, for exact-length checks. */
  candidateLengths: Set<number>;
  /** Compact forms as substrings, for spelled-out runs. */
  compactSubstrings: SubstringMatcher | null;
  substrings: SubstringMatcher | null;
}

function sortedLengths(values: Set<string>): number[] {
  return [...new Set([...values].map((value) => value.length))].sort(
    (a, b) => a - b
  );
}

function prepareRules(normalisedRules: string[]): PreparedRules {
  const singleWords = new Set<string>();
  const phrases = newTokenTrieNode();
  const compact = new Set<string>();
  const nonLatinExact = new Set<string>();
  const substringPatterns: string[] = [];

  for (const rule of normalisedRules) {
    if (!rule) continue;
    const tokens = rule.split(" ");
    if (!/^[a-z0-9 ]+$/.test(rule)) {
      // Non-Latin rules keep substring matching on the spaced words
      // form, and also join the bounded-candidate and phrase checks
      // so punctuation inserted inside a word does not bypass them.
      substringPatterns.push(rule);
      if (tokens.length === 1) nonLatinExact.add(rule);
    } else {
      if (tokens.length === 1) singleWords.add(rule);
      const joined = tokens.join("");
      if (joined.length >= 4) compact.add(joined);
    }
    if (tokens.length > 1) {
      let node = phrases;
      for (const token of tokens) {
        let child = node.children.get(token);
        if (!child) {
          child = newTokenTrieNode();
          node.children.set(token, child);
        }
        node = child;
      }
      node.phraseEnd = true;
    }
  }
  finalizeTokenTrie(phrases);

  let candidateMaxLength = 0;
  const candidateLengths = new Set<number>();
  for (const form of [...compact, ...nonLatinExact]) {
    candidateLengths.add(form.length);
    if (form.length > candidateMaxLength) candidateMaxLength = form.length;
  }

  return {
    singleWords,
    singleLengths: sortedLengths(singleWords),
    phrases,
    compact,
    nonLatinExact,
    candidateMaxLength,
    candidateLengths,
    compactSubstrings: buildSubstringMatcher([...compact]),
    substrings: buildSubstringMatcher(substringPatterns)
  };
}

function squeezeRepeats(value: string): string {
  return value.replace(/(.)\1+/gu, "$1");
}

/**
 * One maximal run of same-script letters/digits in the message, with
 * the separator that precedes it. Keeping the separator kind is what
 * lets punctuation inside a word join ("sui-cide") while typed
 * whitespace stays a boundary, and lets a neighbouring word beside
 * punctuation stay outside a candidate ("hey,f-uck"). A bare script
 * change may join inside a candidate or phrase token, because exact
 * equality with a configured form is the guard there: the join only
 * matches a rule that itself contains that script transition. Leet and invisible-character handling match
 * normalizeWords; repeated letters are left in place in `text` and
 * squeezed in `squeezed`, so a joined form that legitimately
 * contains a double letter (the compact form of "go out" is
 * "goout") can still match exactly.
 */
interface Piece {
  text: string;
  squeezed: string;
  squeezedFirst: string;
  squeezedLast: string;
  separatorBefore: "start" | "space" | "punct" | "script";
}

function messagePieces(input: string): Piece[] {
  let text = stripInvisible(input);
  text = text.replace(/[013457@$]/g, (char) => LEET[char] ?? char);

  const pieces: Piece[] = [];
  let current: {
    text: string;
    latin: boolean;
    separatorBefore: Piece["separatorBefore"];
  } | null = null;
  let pending: "space" | "punct" | null = null;

  const finishCurrent = (): void => {
    if (!current) return;
    const squeezed = squeezeRepeats(current.text);
    const chars = [...squeezed];
    pieces.push({
      text: current.text,
      squeezed,
      squeezedFirst: chars[0] ?? "",
      squeezedLast: chars[chars.length - 1] ?? "",
      separatorBefore: current.separatorBefore
    });
    current = null;
  };
  const startPiece = (char: string, latin: boolean): void => {
    const separatorBefore =
      pieces.length === 0 && current === null
        ? "start"
        : (pending ?? "script");
    finishCurrent();
    current = { text: char, latin, separatorBefore };
    pending = null;
  };
  const appendToCurrent = (char: string, latin: boolean | null): boolean => {
    if (
      current &&
      pending === null &&
      (latin === null || current.latin === latin)
    ) {
      current.text += char;
      return true;
    }
    return false;
  };

  for (const char of text) {
    const code = char.codePointAt(0)!;
    if (code < 128) {
      // The text is already lowercased, so ASCII letters and digits
      // are exactly the Latin piece characters; the rest separates.
      if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) {
        if (!appendToCurrent(char, true)) startPiece(char, true);
      } else {
        pending =
          code === 32 || (code >= 9 && code <= 13) || pending === "space"
            ? "space"
            : "punct";
      }
    } else if (/[\p{L}\p{N}]/u.test(char)) {
      if (!appendToCurrent(char, false)) startPiece(char, false);
    } else if (/\p{M}/u.test(char)) {
      // A combining mark belongs to the piece before it, whichever
      // script that piece is; after a separator it starts a piece.
      if (!appendToCurrent(char, null)) startPiece(char, false);
    } else {
      // Any separator run containing whitespace is a word boundary;
      // a run without whitespace is punctuation that may join.
      pending =
        /\s/.test(char) || pending === "space" ? "space" : "punct";
    }
  }
  finishCurrent();
  return pieces;
}

/**
 * Append a piece to a squeezed accumulation, merging a repeated
 * character across the piece boundary ("haras" + "sment" squeezes
 * to "harasment"). Returns null when the result would exceed the
 * length bound, since no rule form that long can match and longer
 * accumulations only grow.
 */
function appendSqueezed(
  accumulated: string,
  lastChar: string,
  piece: Piece,
  maxLength: number
): string | null {
  if (!accumulated) {
    return piece.squeezed.length <= maxLength ? piece.squeezed : null;
  }
  const drop =
    piece.squeezedFirst === lastChar ? piece.squeezedFirst.length : 0;
  if (accumulated.length + piece.squeezed.length - drop > maxLength) {
    return null;
  }
  return accumulated + piece.squeezed.slice(drop);
}

interface MessageForms {
  words: string;
  /** Maximal [a-z0-9]+ runs inside the words-form tokens. */
  latinRuns: string[];
  /**
   * Latin runs in order, with null barriers where a non-Latin stretch
   * intervenes, so a phrase cannot form across a Bangla word.
   */
  phraseSequence: Array<string | null>;
  pieces: Piece[];
  /**
   * For each piece, the next piece in its punctuation-joined sequence
   * that adds a character to the squeezed form, or the index where
   * that sequence ends. Accumulations jump over repeat pieces that
   * leave the squeezed form unchanged ("a.a.a.…"), so their work
   * stays bounded by rule length rather than piece count squared.
   */
  nextPieceChange: number[];
  /**
   * Piece texts concatenated, with a sentinel where a space
   * separator breaks the sequence, plus each piece's offsets in it.
   * A bounded candidate's exact form is a slice of this string, so
   * accumulation tracks lengths instead of rebuilding strings. A
   * script separator gets no sentinel, so the slice can span the
   * script transition inside a mixed-script rule.
   */
  exactJoined: string;
  pieceExactStart: number[];
  pieceExactEnd: number[];
  /** Maximal runs of single-character Latin/digit tokens, concatenated. */
  spelledRuns: string[];
}

function messageForms(input: string): MessageForms {
  const words = normalizeWords(input);
  const tokens = words ? words.split(" ") : [];

  const latinRuns: string[] = [];
  const phraseSequence: Array<string | null> = [];
  for (const token of tokens) {
    const runs = [...token.matchAll(/[a-z0-9]+/g)];
    if (runs.length === 0) {
      phraseSequence.push(null);
      continue;
    }
    runs.forEach((match, index) => {
      const start = match.index ?? 0;
      if (index === 0 && start > 0) phraseSequence.push(null);
      if (index > 0) phraseSequence.push(null);
      latinRuns.push(match[0]);
      phraseSequence.push(match[0]);
      if (index === runs.length - 1 && start + match[0].length < token.length) {
        phraseSequence.push(null);
      }
    });
  }

  const spelledRuns: string[] = [];
  let run = "";
  for (const token of tokens) {
    if (/^[a-z0-9]$/.test(token)) {
      run += token;
    } else {
      if (run.length >= 4) spelledRuns.push(run);
      run = "";
    }
  }
  if (run.length >= 4) spelledRuns.push(run);

  const pieces = messagePieces(input);
  const nextPieceChange = new Array<number>(pieces.length);
  for (let index = pieces.length - 1; index >= 0; index -= 1) {
    const next = index + 1;
    if (next >= pieces.length || pieces[next]!.separatorBefore !== "punct") {
      nextPieceChange[index] = next;
    } else {
      const piece = pieces[next]!;
      const addsSqueezed = !(
        piece.squeezedFirst.length === piece.squeezed.length &&
        piece.squeezedFirst === pieces[next - 1]!.squeezedLast
      );
      nextPieceChange[index] = addsSqueezed
        ? next
        : nextPieceChange[next]!;
    }
  }

  let exactJoined = "";
  const pieceExactStart: number[] = [];
  const pieceExactEnd: number[] = [];
  for (const piece of pieces) {
    if (piece.separatorBefore === "space") {
      exactJoined += "\0";
    }
    pieceExactStart.push(exactJoined.length);
    exactJoined += piece.text;
    pieceExactEnd.push(exactJoined.length);
  }

  return {
    words,
    latinRuns,
    phraseSequence,
    pieces,
    nextPieceChange,
    exactJoined,
    pieceExactStart,
    pieceExactEnd,
    spelledRuns
  };
}

/**
 * Phrase matching over pieces: each phrase token may be formed by
 * consecutive pieces joined across punctuation, and across the bare
 * script change inside a mixed-script token ("go di-e", "মে.রে ফেলব",
 * "মা.দারchod bolo" against "মাদারchod bolo"), and token groups are
 * separated by whitespace or punctuation, never by a bare script
 * change, so an intervening Bangla word breaks the phrase. The final token may carry an
 * unsplit suffix when the rule token is non-Latin, matching the
 * substring semantics Bangla rules have on the words form; Latin
 * phrase ends stay exact. Group accumulation is bounded by the
 * longest child token at each trie node, and visited states are
 * memoised, so work depends on the message, not the rule count.
 */
function matchesPiecePhrases(
  prepared: PreparedRules,
  forms: MessageForms
): boolean {
  const root = prepared.phrases;
  if (root.children.size === 0) return false;
  const pieces = forms.pieces;
  const visited = new Map<TokenTrieNode, Set<number>>();

  const visit = (index: number, node: TokenTrieNode): boolean => {
    let seen = visited.get(node);
    if (!seen) {
      seen = new Set();
      visited.set(node, seen);
    }
    if (seen.has(index)) return false;
    seen.add(index);

    let squeezed = "";
    let lastChar = "";
    let end = index;
    while (end < pieces.length) {
      const piece = pieces[end]!;
      if (end > index && piece.separatorBefore === "space") break;
      if (end === index) {
        // Final token with an unsplit non-Latin suffix, e.g. the
        // last piece "ফেলবো" against the rule token "ফেলব".
        for (const length of node.phraseEndChildLengths) {
          if (length >= piece.squeezed.length) break;
          const prefix = piece.squeezed.slice(0, length);
          const child = node.children.get(prefix);
          if (child?.phraseEnd && /[^a-z0-9]/.test(prefix)) return true;
        }
      }
      const previousSqueezed = squeezed;
      const repeatPiece =
        end > index &&
        piece.squeezedFirst === lastChar &&
        piece.squeezedFirst.length === piece.squeezed.length;
      if (!repeatPiece) {
        const next = appendSqueezed(
          squeezed,
          lastChar,
          piece,
          node.maxChildLength
        );
        if (next === null) break;
        squeezed = next;
      }
      lastChar = piece.squeezedLast;
      const child = node.children.get(squeezed);
      if (child) {
        if (child.phraseEnd) return true;
        const nextIndex = end + 1;
        if (
          nextIndex < pieces.length &&
          (pieces[nextIndex]!.separatorBefore === "space" ||
            pieces[nextIndex]!.separatorBefore === "punct")
        ) {
          if (visit(nextIndex, child)) return true;
        }
      }
      if (end > index && squeezed === previousSqueezed) {
        // Repeat pieces leave the squeezed group unchanged. The
        // earliest group end above already leaves the most pieces
        // for the remaining tokens; jump to the last repeat piece
        // so a group that must absorb the repeats before the next
        // token ("di.e.e now") is still tried, without visiting
        // every intermediate end.
        const lastRepeat = forms.nextPieceChange[end]! - 1;
        if (lastRepeat > end) {
          end = lastRepeat;
          continue;
        }
      }
      end += 1;
    }
    return false;
  };

  for (let start = 0; start < pieces.length; start += 1) {
    if (visit(start, root)) return true;
  }
  return false;
}

function matchesPrepared(prepared: PreparedRules, forms: MessageForms): boolean {
  // Single-word prefix rules and joined exact forms, per Latin run,
  // so a Bangla letter beside the rule is a boundary ("আrape")
  // while a Latin letter before it is not ("আgrape"). Only prefix
  // lengths that a rule actually has are sliced and looked up.
  for (const run of forms.latinRuns) {
    for (const length of prepared.singleLengths) {
      if (length > run.length) break;
      if (prepared.singleWords.has(run.slice(0, length))) return true;
    }
    if (prepared.compact.has(run)) return true;
  }

  // Latin phrases: exact run sequences, with null barriers where a
  // non-Latin stretch intervenes ("go dieবাংলা" matches, "go আdie"
  // and "go বাংলা die" do not).
  if (prepared.phrases.children.size > 0) {
    for (let start = 0; start < forms.phraseSequence.length; start += 1) {
      let node = prepared.phrases;
      for (let index = start; index < forms.phraseSequence.length; index += 1) {
        const token = forms.phraseSequence[index]!;
        if (token === null) break;
        const child = node.children.get(token);
        if (!child) break;
        node = child;
        if (node.phraseEnd) return true;
      }
    }
  }

  // Phrases whose words are split by punctuation, in either script.
  if (matchesPiecePhrases(prepared, forms)) return true;

  // Bounded candidates: consecutive pieces joined across punctuation
  // and bare script changes, checked exact and squeezed against the
  // compact Latin forms and the single-token non-Latin rules. A
  // neighbouring word beside punctuation stays outside the candidate
  // ("hey,f-uck" matches), typed whitespace never joins, and a
  // suffix after a separated form keeps the candidate from matching
  // ("sui-cides", "ধর্.ষণকারী"). Joining across a script change can
  // only match a mixed-script rule, because the piece from the other
  // script is part of the candidate ("মা.দারchod" against a
  // configured "মাদারchod"). Accumulation is bounded by the
  // longest rule form, and the exact form is sliced from the joined
  // piece text only at lengths a rule actually has.
  if (prepared.candidateMaxLength > 0) {
    const maxLength = prepared.candidateMaxLength;
    for (let start = 0; start < forms.pieces.length; start += 1) {
      if (forms.pieces[start]!.squeezed.length > maxLength) continue;
      let exactLength = 0;
      let squeezed = "";
      let lastChar = "";
      let end = start;
      while (end < forms.pieces.length) {
        const piece = forms.pieces[end]!;
        if (end > start && piece.separatorBefore === "space") break;
        exactLength += piece.text.length;
        const previousSqueezed = squeezed;
        const repeatPiece =
          end > start &&
          piece.squeezedFirst === lastChar &&
          piece.squeezedFirst.length === piece.squeezed.length;
        if (!repeatPiece) {
          const next = appendSqueezed(squeezed, lastChar, piece, maxLength);
          if (next === null) break;
          squeezed = next;
        }
        lastChar = piece.squeezedLast;
        if (
          exactLength <= maxLength &&
          prepared.candidateLengths.has(exactLength)
        ) {
          const exact = forms.exactJoined.slice(
            forms.pieceExactStart[start],
            forms.pieceExactEnd[end]
          );
          if (
            prepared.compact.has(exact) ||
            prepared.nonLatinExact.has(exact)
          ) {
            return true;
          }
        }
        if (
          squeezed !== previousSqueezed &&
          (prepared.compact.has(squeezed) ||
            prepared.nonLatinExact.has(squeezed))
        ) {
          return true;
        }
        if (exactLength > maxLength) {
          // The exact form can no longer match, and repeat pieces
          // leave the squeezed form unchanged, so jump straight to
          // the next piece that changes it.
          const jump = forms.nextPieceChange[end]!;
          if (jump > end + 1) {
            end = jump;
            continue;
          }
        }
        end += 1;
      }
    }
  }

  // Spelled-out runs: any contiguous part may be the rule, as typed
  // or squeezed, so the compact forms are matched as substrings.
  if (prepared.compactSubstrings) {
    for (const run of forms.spelledRuns) {
      if (matchesSubstring(prepared.compactSubstrings, run)) return true;
      const squeezedRun = squeezeRepeats(run);
      if (
        squeezedRun !== run &&
        matchesSubstring(prepared.compactSubstrings, squeezedRun)
      ) {
        return true;
      }
    }
  }

  // Non-Latin substring rules on the spaced words form only, so
  // ordinary punctuation between Bangla words is never joined away
  // into a rule ("মা,গিয়েছি" does not become "মাগি").
  if (prepared.substrings) {
    if (matchesSubstring(prepared.substrings, forms.words)) return true;
  }

  return false;
}

const SEVERE_PREPARED = prepareRules(SEVERE_NORMALIZED);
const ABUSE_PREPARED = prepareRules(ABUSE_NORMALIZED);

// Custom lists are cached by identity in the chat service: it reuses one
// merged list object until the admin list changes, then replaces it.
// Preparing the complete matchers once per list object therefore rebuilds
// them exactly when the rules change. List objects are treated as
// immutable, as they were for the previous normalised-string cache.
// The cached matchers combine the built-in rules with the custom
// list, so each message is checked against one matcher per tier
// instead of checking built-in and custom rules separately.
const PREPARED_CUSTOM = new WeakMap<
  ModerationWordLists,
  { severe: PreparedRules; abuse: PreparedRules }
>();

function preparedCustom(custom: ModerationWordLists): {
  severe: PreparedRules;
  abuse: PreparedRules;
} {
  let cached = PREPARED_CUSTOM.get(custom);
  if (!cached) {
    const prepare = (
      builtIn: string[],
      rules: string[]
    ): PreparedRules =>
      prepareRules([
        ...builtIn,
        ...rules
          .map(normalizeWords)
          .filter((key) => key && !isCollapsedRuleKey(key))
      ]);
    cached = {
      severe: prepare(SEVERE_NORMALIZED, custom.severe),
      abuse: prepare(ABUSE_NORMALIZED, custom.abuse)
    };
    PREPARED_CUSTOM.set(custom, cached);
  }
  return cached;
}

function looksLikeContact(rawLower: string): boolean {
  if (EMAIL_PATTERN.test(rawLower)) return true;
  if (URL_PATTERN.test(rawLower)) return true;
  if (SOCIAL_PATTERN.test(rawLower)) return true;

  const compactDigits = rawLower.replace(/(?<=\d)[\s.\-()]+(?=\d)/g, "");
  return LOCAL_PHONE_PATTERN.test(compactDigits) || LONG_DIGITS_PATTERN.test(compactDigits);
}

export function moderateText(input: string, custom?: ModerationWordLists): ModerationHit | null {
  const forms = messageForms(input);
  const prepared = custom
    ? preparedCustom(custom)
    : { severe: SEVERE_PREPARED, abuse: ABUSE_PREPARED };

  if (matchesPrepared(prepared.severe, forms)) {
    return { tier: 3, category: "severe" };
  }
  if (matchesPrepared(prepared.abuse, forms)) {
    return { tier: 2, category: "abuse" };
  }
  if (looksLikeContact(stripInvisible(input))) {
    return { tier: 1, category: "contact" };
  }
  return null;
}
