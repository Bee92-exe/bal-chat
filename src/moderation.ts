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
 *   - single Latin word: a message token starting with the rule matches
 *     (suffixes allowed, so "fucking" matches "fuck");
 *   - Latin phrase: the exact token sequence matches, with real word
 *     boundaries on both sides;
 *   - joined/spelled Latin forms: a rule whose letters total at least
 *     four also matches when typed as one joined token ("killyourself"),
 *     with punctuation inserted between its letters ("sui-cide",
 *     "sui.cide"), or spelled out letter by letter ("s u i c i d e").
 *     Typed whitespace between multi-letter chunks is an ordinary word
 *     boundary and never joins them, so normal Banglish such as
 *     "ami rap e valo" or "gan du ta sundor" is not flagged. Shorter
 *     separated forms ("k y s") stay unflagged, and a suffix after a
 *     separated form ("sui-cides") is deliberately not matched, both
 *     to avoid flagging normal text;
 *   - non-Latin (Bangla) rules: substring match, as before, including
 *     on the punctuation-joined form so punctuation inserted inside a
 *     Bangla word does not bypass it.
 *
 * Repeated letters are squeezed during normalisation, so a rule such as
 * "harassment" is stored as "harasment". The joined and spelled forms
 * are also checked squeezed, which keeps a repeated letter split by a
 * separator ("haras.sment", "h a r a s s m e n t") matching.
 */

interface TokenTrieNode {
  children: Map<string, TokenTrieNode>;
  phraseEnd: boolean;
}

function newTokenTrieNode(): TokenTrieNode {
  return { children: new Map(), phraseEnd: false };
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
  /** Single-word Latin rules, matched as a token prefix. */
  singleWords: Set<string>;
  /** Distinct lengths in singleWords, ascending. */
  singleLengths: number[];
  phrases: TokenTrieNode;
  /** Joined Latin rule forms of at least four letters/digits. */
  compact: Set<string>;
  /** Distinct lengths in compact, ascending. */
  compactLengths: number[];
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
  const substringPatterns: string[] = [];

  for (const rule of normalisedRules) {
    if (!rule) continue;
    if (!/^[a-z0-9 ]+$/.test(rule)) {
      substringPatterns.push(rule);
      continue;
    }
    const tokens = rule.split(" ");
    if (tokens.length === 1) {
      singleWords.add(rule);
    } else {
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
    const joined = tokens.join("");
    if (joined.length >= 4) compact.add(joined);
  }

  return {
    singleWords,
    singleLengths: sortedLengths(singleWords),
    phrases,
    compact,
    compactLengths: sortedLengths(compact),
    substrings: buildSubstringMatcher(substringPatterns)
  };
}

function squeezeRepeats(value: string): string {
  return value.replace(/(.)\1+/gu, "$1");
}

/**
 * The message with punctuation removed instead of spaced: a separator
 * run with no whitespace joins its sides ("sui-cide" -> "suicide"),
 * while any run containing whitespace stays a word boundary. Leet and
 * invisible-character handling match normalizeWords; repeated letters
 * are left in place here and squeezed per token when checking, so a
 * joined form that legitimately contains a double letter (the compact
 * form of "go out" is "goout") can still match exactly.
 */
function normalizeJoined(input: string): string {
  let text = stripInvisible(input);
  text = text.replace(/[013457@$]/g, (char) => LEET[char] ?? char);
  text = text.replace(/[^\p{L}\p{N}\p{M}]+/gu, (run) =>
    /\s/.test(run) ? " " : ""
  );
  return text.trim();
}

interface MessageForms {
  words: string;
  tokens: string[];
  joined: string;
  joinedTokens: string[];
  /** Maximal runs of single-character Latin/digit tokens, concatenated. */
  spelledRuns: string[];
}

function messageForms(input: string): MessageForms {
  const words = normalizeWords(input);
  const tokens = words ? words.split(" ") : [];
  const joined = normalizeJoined(input);
  const joinedTokens = joined ? joined.split(" ") : [];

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

  return { words, tokens, joined, joinedTokens, spelledRuns };
}

function matchesPrepared(prepared: PreparedRules, forms: MessageForms): boolean {
  // Single-word prefix rules and joined exact forms, per token. Only
  // prefix lengths that a rule actually has are sliced and looked up.
  for (const token of forms.tokens) {
    for (const length of prepared.singleLengths) {
      if (length > token.length) break;
      if (prepared.singleWords.has(token.slice(0, length))) return true;
    }
    if (prepared.compact.has(token)) return true;
  }

  // Latin phrases: exact token sequences.
  for (let start = 0; start < forms.tokens.length; start += 1) {
    let node = prepared.phrases;
    for (let index = start; index < forms.tokens.length; index += 1) {
      const child = node.children.get(forms.tokens[index]!);
      if (!child) break;
      node = child;
      if (node.phraseEnd) return true;
    }
  }

  // Punctuation-joined tokens: exact compact form, or squeezed so a
  // repeated letter split by the separator still matches.
  for (const token of forms.joinedTokens) {
    if (prepared.compact.has(token)) return true;
    if (prepared.compact.has(squeezeRepeats(token))) return true;
  }

  // Spelled-out runs: any contiguous part may be the rule, as typed or
  // squeezed. Only lengths that a compact rule actually has are tried.
  for (const run of forms.spelledRuns) {
    for (const candidate of [run, squeezeRepeats(run)]) {
      for (let start = 0; start < candidate.length; start += 1) {
        const remaining = candidate.length - start;
        for (const length of prepared.compactLengths) {
          if (length > remaining) break;
          if (prepared.compact.has(candidate.slice(start, start + length))) {
            return true;
          }
        }
      }
    }
  }

  // Non-Latin substring rules on each form of the message.
  if (prepared.substrings) {
    if (matchesSubstring(prepared.substrings, forms.words)) return true;
    if (matchesSubstring(prepared.substrings, forms.joined)) return true;
    if (matchesSubstring(prepared.substrings, squeezeRepeats(forms.joined))) {
      return true;
    }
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
    const prepare = (rules: string[]): PreparedRules =>
      prepareRules(
        rules
          .map(normalizeWords)
          .filter((key) => key && !isCollapsedRuleKey(key))
      );
    cached = { severe: prepare(custom.severe), abuse: prepare(custom.abuse) };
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
  const extra = custom ? preparedCustom(custom) : null;

  if (
    matchesPrepared(SEVERE_PREPARED, forms) ||
    (extra !== null && matchesPrepared(extra.severe, forms))
  ) {
    return { tier: 3, category: "severe" };
  }
  if (
    matchesPrepared(ABUSE_PREPARED, forms) ||
    (extra !== null && matchesPrepared(extra.abuse, forms))
  ) {
    return { tier: 2, category: "abuse" };
  }
  if (looksLikeContact(stripInvisible(input))) {
    return { tier: 1, category: "contact" };
  }
  return null;
}
