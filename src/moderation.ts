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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesWord(haystack: string, needle: string): boolean {
  if (!needle) return false;
  if (/^[a-z0-9 ]+$/.test(needle)) {
    const base = escapeRegExp(needle);
    const plain = needle.includes(" ")
      ? new RegExp(`(?<![a-z0-9])${base}(?![a-z0-9])`).test(haystack)
      : new RegExp(`(?<![a-z0-9])${base}[a-z0-9]*`).test(haystack);
    if (plain) return true;
    // Inserted punctuation ("sui-cide", "sui.cide") normalises to a
    // space inside the word, which would otherwise bypass the rule.
    // Allow single spaces between the rule's characters, but keep
    // both word boundaries: the match must start at a word start and
    // end at a word end, so normal text that merely contains the
    // letters across real words ("sui cider") is not flagged. Only
    // rules of at least four letters/digits get this treatment;
    // shorter separated forms ("k y s") are plausible normal text.
    // A suffix after a separated form ("sui cides") is deliberately
    // not matched, for the same false-positive reason.
    const compact = needle.replace(/ /g, "");
    if (compact.length < 4) return false;
    const separated = [...compact].map(escapeRegExp).join(" ?");
    return new RegExp(`(?<![a-z0-9])${separated}(?![a-z0-9])`).test(haystack);
  }
  return haystack.includes(needle);
}

function looksLikeContact(rawLower: string): boolean {
  if (EMAIL_PATTERN.test(rawLower)) return true;
  if (URL_PATTERN.test(rawLower)) return true;
  if (SOCIAL_PATTERN.test(rawLower)) return true;

  const compactDigits = rawLower.replace(/(?<=\d)[\s.\-()]+(?=\d)/g, "");
  return LOCAL_PHONE_PATTERN.test(compactDigits) || LONG_DIGITS_PATTERN.test(compactDigits);
}

// Custom lists are cached by identity in the chat service, so normalising
// them once per list object keeps per-message work to matching only.
const NORMALIZED_CUSTOM = new WeakMap<
  ModerationWordLists,
  { severe: string[]; abuse: string[] }
>();

function normalizedCustom(custom: ModerationWordLists): { severe: string[]; abuse: string[] } {
  let cached = NORMALIZED_CUSTOM.get(custom);
  if (!cached) {
    cached = {
      severe: custom.severe
        .map(normalizeWords)
        .filter((key) => key && !isCollapsedRuleKey(key)),
      abuse: custom.abuse
        .map(normalizeWords)
        .filter((key) => key && !isCollapsedRuleKey(key))
    };
    NORMALIZED_CUSTOM.set(custom, cached);
  }
  return cached;
}

export function moderateText(input: string, custom?: ModerationWordLists): ModerationHit | null {
  const rawLower = stripInvisible(input);
  const words = normalizeWords(input);

  const extra = custom ? normalizedCustom(custom) : null;
  const severeRules =
    extra && extra.severe.length > 0 ? [...SEVERE_NORMALIZED, ...extra.severe] : SEVERE_NORMALIZED;
  const abuseRules =
    extra && extra.abuse.length > 0 ? [...ABUSE_NORMALIZED, ...extra.abuse] : ABUSE_NORMALIZED;

  if (severeRules.some((rule) => matchesWord(words, rule))) {
    return { tier: 3, category: "severe" };
  }
  if (abuseRules.some((rule) => matchesWord(words, rule))) {
    return { tier: 2, category: "abuse" };
  }
  if (looksLikeContact(rawLower)) {
    return { tier: 1, category: "contact" };
  }
  return null;
}
