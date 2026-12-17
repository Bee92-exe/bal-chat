/**
 * Original, lightweight text rules for BAL-Chat.
 *
 * Tiers:
 *   1 (contact) — phone numbers, email, links, social handles. Blocked, no strike.
 *   2 (abuse)   — insults and profanity in English, Banglish, and Bangla. Blocked, one strike.
 *   3 (severe)  — threats, sexual violence, and encouraging self-harm. Blocked, one strike, immediate pause.
 *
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

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function matchesWord(haystack: string, needle: string): boolean {
  if (!needle) return false;
  if (/^[a-z0-9 ]+$/.test(needle)) {
    const base = escapeRegExp(needle);
    if (needle.includes(" ")) {
      return new RegExp(`(?<![a-z0-9])${base}(?![a-z0-9])`).test(haystack);
    }
    return new RegExp(`(?<![a-z0-9])${base}[a-z0-9]*`).test(haystack);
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

export function moderateText(input: string): ModerationHit | null {
  const rawLower = stripInvisible(input);
  const words = normalizeWords(input);

  if (SEVERE_NORMALIZED.some((rule) => matchesWord(words, rule))) {
    return { tier: 3, category: "severe" };
  }
  if (ABUSE_NORMALIZED.some((rule) => matchesWord(words, rule))) {
    return { tier: 2, category: "abuse" };
  }
  if (looksLikeContact(rawLower)) {
    return { tier: 1, category: "contact" };
  }
  return null;
}
