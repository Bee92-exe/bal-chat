// English and Bangla text for the reference client. Static markup uses
// data-i18n, data-i18n-html, data-i18n-placeholder, and data-i18n-aria.
// HTML strings below are developer constants, never user input.

export type Lang = "en" | "bn";

const LANG_KEY = "bal_lang";

const en = {
  docTitle: "BAL-Chat — Say something to a stranger",
  metaDescription:
    "BAL-Chat is a quiet table for two strangers. No account, no profile, no pressure.",
  skipToChat: "Skip to chat",
  brandHome: "BAL-Chat home",
  langButton: "বাংলা",
  langSwitchAria: "Switch language to Bangla",
  onlineCount: "{n} online",
  friends: "Friends",
  settings: "Settings",
  heroKicker: "A table for two strangers",
  heroHtml:
    'Say something to a <span class="accent-word">stranger<span class="title-dot">.</span></span>',
  heroLede:
    "No names. No photos. One person on the other side, for as long as you both want to talk.",
  you: "You",
  stranger: "Stranger",
  notesTitle: "House notes",
  note1Html: "<strong>Keep it kind.</strong> A real person is reading.",
  note2Html:
    "<strong>Stay private.</strong> Do not share your address, phone, or passwords.",
  note3Html:
    "<strong>Leave anytime.</strong> End the chat, block, or report from the chat header.",
  stageAria: "Chat table",
  stageTitle: "Your table",
  stageNoteIdle: "No account needed",
  stageNoteSearching: "Keep this tab open",
  stageNoteChat: "Just the two of you",
  findSomeone: "Find someone",
  findSomeoneNew: "Find someone new",
  joinChat: "Join chat",
  decline: "Decline",
  idleKicker: "The seat across is empty",
  idleTitle: "Ready when you are.",
  idleCopy:
    "Open a seat and we will find another person who is free to talk. If they leave, you can start again.",
  presenceOne: "1 person is online now",
  presenceMany: "{n} people are online now",
  banTitle: "Your seat is paused",
  banText: "You broke a safety rule. Your seat is paused until {time}.",
  appealLabel: "Your appeal",
  appealPlaceholder: "One short appeal: why should we lift the pause?",
  appealBtn: "Send appeal",
  appealSent: "Appeal sent. We will look at it.",
  searchingKicker: "The thread is out",
  searchingTitle: "Looking for someone.",
  searchingCopy:
    "Keep this tab open. We will match you with the next person who sits down.",
  cancelSearch: "Cancel search",
  addFriend: "Add friend",
  requestSent: "Request sent",
  report: "Report",
  block: "Block",
  endChat: "End chat",
  clickAgainEnd: "Click again to end",
  clickAgainBlock: "Click again to block",
  messagesAria: "Messages",
  emptyTitle: "The table is yours.",
  emptyCopy: "Say hello, or ask what they had for lunch.",
  writeMessage: "Write a message",
  placeholderWrite: "Write a message…",
  placeholderReconnecting: "Reconnecting…",
  placeholderEnded: "This chat has ended",
  placeholderWaiting: "Waiting for them to reconnect…",
  send: "Send",
  composerHintHtml:
    'Enter to send <span aria-hidden="true">·</span> Shift + Enter for a new line',
  partnerHere: "Here with you",
  partnerReconnecting: "Reconnecting…",
  partnerLeftTable: "Left the table",
  partnerTimeout: "Did not come back",
  partnerTyping: "Typing…",
  typingLine: "Stranger is typing…",
  threadIdle: "Not connected",
  threadSearching: "Looking for someone",
  threadReconnect: "Reconnecting",
  threadEnded: "Conversation ended",
  threadAway: "They stepped away",
  threadTyping: "They are typing",
  threadConnected: "Connected",
  netConnecting: "Connecting",
  netOnline: "Online",
  netReconnecting: "Reconnecting",
  netReplaced: "Paused",
  netLimited: "Wait",
  bannerReplacedChat: "This chat is open in another tab or window.",
  bannerReplacedIdle: "This page is open in another tab or window.",
  bannerUseTab: "Use this tab",
  bannerLimited: "Too many tabs or sessions from this network. Wait a minute and try again.",
  bannerTryAgain: "Try again",
  bannerLost: "Connection lost. Trying to reconnect…",
  bannerReconnectNow: "Reconnect now",
  bannerTimeout: "They did not come back in time. The table is free again.",
  bannerLeft: "The other person left. The table is free again.",
  bannerAway: "They lost connection. We are holding their seat for a moment.",
  statusSending: "Sending…",
  statusFailed: "Not sent",
  statusTooLong: "Too long",
  statusSent: "Sent",
  retry: "Retry",
  msgTooLongClose: "That message is too long to send. Shorten it and try again.",
  msgTooLongLimit: "Keep each message to {max} characters or fewer.",
  reportSent: "Report sent. You will not meet that person again.",
  blockedPerson: "Person blocked. You will not meet them again.",
  unbanned: "Your pause was lifted. You can find someone again.",
  friendReqFrom: "New friend request from {label}. Open Friends to answer.",
  inviteAccepted: "{label} accepted your invite.",
  inviteDeclined: "{label} declined your invite.",
  titleUnread: "({n}) New message · BAL-Chat",
  stillOffline: "Still offline. Try again when the status says Online.",
  offlineRetry: "You are offline. Try again when the status says Online.",
  appealNeedLine: "Write one short line for your appeal.",
  backupSignedOut: "Other devices were signed out of this seat.",
  backupNew: "New code created. Save it now. It replaces any older code.",
  seatRestored: "Seat restored. Your friends are back.",
  backupCreating: "Creating a code…",
  backupTypeFirst: "Type a backup code first.",
  backupChecking: "Checking code…",
  backupSigningOut: "Signing out other devices…",
  reportTitle: "Report this person",
  reportCopy:
    "The chat will end and you will not meet them again. A moderator can review the report later.",
  reportWhat: "What happened?",
  catHarassment: "Harassment or abuse",
  catSexual: "Sexual content",
  catThreats: "Threats or safety risk",
  catSpam: "Spam or contact sharing",
  catOther: "Something else",
  reportNoteLabel: "Note for the moderator (optional)",
  reportNotePlaceholder: "One or two lines is enough.",
  reportSnapshotLabel: "Attach the last 10 messages to my report",
  reportSnapshotHelp:
    "Only a moderator can read these messages. They are deleted after 7 days.",
  cancel: "Cancel",
  sendReport: "Send report",
  friendsTitle: "Friends",
  friendsCopy:
    "Friends belong to your seat in this browser. New tabs keep them. Use a backup code in Settings to bring them to another device.",
  undo: "Undo",
  close: "Close",
  requestsForYou: "Requests for you",
  wantsFriends: "wants to be friends",
  yourFriends: "Your friends",
  accept: "Accept",
  invite: "Invite",
  remove: "Remove",
  onlineNow: "Online now",
  offline: "Offline",
  waitingReply: "Waiting for a reply",
  requestSentStatus: "Request sent",
  noFriends: 'No friends yet. Meet someone in a chat and press "Add friend".',
  removedUndo: "{label} removed from friends.",
  inviteSentTo: "Invite sent to {label}.",
  friendFallback: "your friend",
  friendLabel: "Friend",
  inviteText: "{label} invited you to a private chat.",
  undoFailed: "You are offline. The friend could not be restored.",
  friendReqSentNotice: "Friend request sent.",
  settingsTitle: "Settings",
  theme: "Theme",
  themeLight: "Light paper",
  themeDusk: "Dusk",
  themeSystem: "Match this device",
  soundLabel: "Play a soft sound for new messages",
  notifyLabel: "Show browser notifications for new messages",
  saveChatsLabel: "Save chats on this device",
  saveChatsNote: "Saved chats stay in this browser only. Nothing is uploaded.",
  backupTitle: "Backup code",
  backupCopy:
    "A backup code opens your seat and friends on another device. Only the newest code works. Keep it private.",
  backupCreate: "Create backup code",
  backupLabel: "Backup code",
  backupRestore: "Restore seat",
  logoutOthers: "Sign out other devices",
  savedChatsTitle: "Saved chats",
  clearChats: "Clear saved chats",
  savedEmpty: "No saved chats yet. Turn on saving to keep chats on this device.",
  savedCountOne: "1 message",
  savedCountMany: "{n} messages",
  notifyUnsupported: "This browser does not support notifications.",
  notifyDenied: "Notifications are blocked in this browser's settings.",
  notifyOn: "Notifications are on for messages that arrive while this tab is in the background.",
  notifyOff:
    "Turn on to allow notifications for messages that arrive while this tab is in the background.",
  notifTitle: "New message on BAL-Chat",
  safetyGuide: "Safety guide",
  privacy: "Privacy",
  builtForTwo: "Built for two strangers"
};

type Key = keyof typeof en;

const bn: Record<Key, string> = {
  docTitle: "BAL-Chat — একজন অপরিচিতকে কিছু বলুন",
  metaDescription:
    "BAL-Chat দুজন অপরিচিতের জন্য শান্ত এক টেবিল। অ্যাকাউন্ট নেই, প্রোফাইল নেই, চাপ নেই।",
  skipToChat: "চ্যাটে যান",
  brandHome: "BAL-Chat হোম",
  langButton: "English",
  langSwitchAria: "ভাষা বদলে ইংরেজি করুন",
  onlineCount: "অনলাইনে {n} জন",
  friends: "বন্ধু",
  settings: "সেটিংস",
  heroKicker: "দুই অপরিচিতের টেবিল",
  heroHtml:
    'একজন অপরিচিতকে <span class="accent-word">কিছু বলুন<span class="title-dot">।</span></span>',
  heroLede:
    "কোনো নাম নেই। ছবি নেই। অপর পাশে একজন মানুষ, যতক্ষণ দুজনেই কথা বলতে চান।",
  you: "আপনি",
  stranger: "অপরিচিত",
  notesTitle: "ঘরের নিয়ম",
  note1Html: "<strong>ভদ্র থাকুন।</strong> ওপাশে একজন সত্যিকারের মানুষ পড়ছেন।",
  note2Html:
    "<strong>গোপনীয়তা রাখুন।</strong> ঠিকানা, ফোন নম্বর বা পাসওয়ার্ড শেয়ার করবেন না।",
  note3Html:
    "<strong>যখন খুশি যান।</strong> চ্যাট হেডার থেকে চ্যাট শেষ করুন, ব্লক করুন বা রিপোর্ট করুন।",
  stageAria: "চ্যাট টেবিল",
  stageTitle: "আপনার টেবিল",
  stageNoteIdle: "অ্যাকাউন্ট লাগবে না",
  stageNoteSearching: "এই ট্যাবটি খোলা রাখুন",
  stageNoteChat: "শুধু আপনারা দুজন",
  findSomeone: "কাউকে খুঁজুন",
  findSomeoneNew: "নতুন কাউকে খুঁজুন",
  joinChat: "চ্যাটে যোগ দিন",
  decline: "প্রত্যাখ্যান করুন",
  idleKicker: "ওপাশের আসনটি খালি",
  idleTitle: "আপনি প্রস্তুত হলেই শুরু।",
  idleCopy:
    "একটি আসন নিন, আমরা কথা বলতে ইচ্ছুক অন্য একজনকে খুঁজে দেব। তারা চলে গেলে আবার শুরু করতে পারবেন।",
  presenceOne: "এই মুহূর্তে ১ জন অনলাইনে আছেন",
  presenceMany: "এই মুহূর্তে {n} জন অনলাইনে আছেন",
  banTitle: "আপনার আসনটি বিরতিতে আছে",
  banText: "আপনি একটি নিরাপত্তা নিয়ম ভেঙেছেন। {time} পর্যন্ত আপনার আসন বিরতিতে থাকবে।",
  appealLabel: "আপনার আবেদন",
  appealPlaceholder: "সংক্ষিপ্ত আবেদন: বিরতি কেন তুলে নেওয়া উচিত?",
  appealBtn: "আবেদন পাঠান",
  appealSent: "আবেদন পাঠানো হয়েছে। আমরা দেখব।",
  searchingKicker: "সুতোটি বাইরে গেছে",
  searchingTitle: "কাউকে খোঁজা হচ্ছে।",
  searchingCopy:
    "এই ট্যাবটি খোলা রাখুন। পরের যিনি আসবেন, তাকেই আমরা আপনার সাথে মিলিয়ে দেব।",
  cancelSearch: "খোঁজা বাতিল করুন",
  addFriend: "বন্ধু যোগ করুন",
  requestSent: "অনুরোধ পাঠানো হয়েছে",
  report: "রিপোর্ট",
  block: "ব্লক",
  endChat: "চ্যাট শেষ করুন",
  clickAgainEnd: "শেষ করতে আবার ক্লিক করুন",
  clickAgainBlock: "ব্লক করতে আবার ক্লিক করুন",
  messagesAria: "মেসেজ",
  emptyTitle: "টেবিলটি আপনার।",
  emptyCopy: "হ্যালো বলুন, বা জিজ্ঞেস করুন দুপুরে কী খেয়েছে।",
  writeMessage: "একটি মেসেজ লিখুন",
  placeholderWrite: "একটি মেসেজ লিখুন…",
  placeholderReconnecting: "আবার যুক্ত হচ্ছে…",
  placeholderEnded: "এই চ্যাট শেষ হয়েছে",
  placeholderWaiting: "তারা ফিরে আসার অপেক্ষায়…",
  send: "পাঠান",
  composerHintHtml:
    'পাঠাতে Enter <span aria-hidden="true">·</span> নতুন লাইনে Shift + Enter',
  partnerHere: "আপনার সাথে আছে",
  partnerReconnecting: "আবার যুক্ত হচ্ছে…",
  partnerLeftTable: "টেবিল ছেড়ে গেছে",
  partnerTimeout: "ফিরে আসেনি",
  partnerTyping: "লিখছে…",
  typingLine: "অপরিচিত লিখছে…",
  threadIdle: "যুক্ত নয়",
  threadSearching: "কাউকে খোঁজা হচ্ছে",
  threadReconnect: "আবার যুক্ত হচ্ছে",
  threadEnded: "কথোপকথন শেষ",
  threadAway: "তারা সরে গেছে",
  threadTyping: "তারা লিখছে",
  threadConnected: "যুক্ত",
  netConnecting: "যুক্ত হচ্ছে",
  netOnline: "অনলাইন",
  netReconnecting: "আবার যুক্ত হচ্ছে",
  netReplaced: "থেমে আছে",
  netLimited: "অপেক্ষা",
  bannerReplacedChat: "এই চ্যাটটি অন্য ট্যাব বা উইন্ডোতে খোলা আছে।",
  bannerReplacedIdle: "এই পেজটি অন্য ট্যাব বা উইন্ডোতে খোলা আছে।",
  bannerUseTab: "এই ট্যাবটি ব্যবহার করুন",
  bannerLimited: "এই নেটওয়ার্ক থেকে অনেক ট্যাব বা সেশন এসেছে। এক মিনিট অপেক্ষা করে আবার চেষ্টা করুন।",
  bannerTryAgain: "আবার চেষ্টা করুন",
  bannerLost: "সংযোগ চলে গেছে। আবার যুক্ত হওয়ার চেষ্টা চলছে…",
  bannerReconnectNow: "এখনই আবার যুক্ত হন",
  bannerTimeout: "তারা সময়মতো ফিরে আসেনি। টেবিলটি আবার খালি।",
  bannerLeft: "অপর ব্যক্তি চলে গেছেন। টেবিলটি আবার খালি।",
  bannerAway: "তাদের সংযোগ চলে গেছে। আমরা একটু তাদের আসনটি ধরে রাখছি।",
  statusSending: "পাঠানো হচ্ছে…",
  statusFailed: "পাঠানো হয়নি",
  statusTooLong: "খুব বড়",
  statusSent: "পাঠানো হয়েছে",
  retry: "আবার পাঠান",
  msgTooLongClose: "বার্তাটি পাঠানোর জন্য খুব বড়। ছোট করে আবার চেষ্টা করুন।",
  msgTooLongLimit: "প্রতিটি মেসেজ {max} অক্ষরের মধ্যে রাখুন।",
  reportSent: "রিপোর্ট পাঠানো হয়েছে। সেই ব্যক্তির সাথে আর দেখা হবে না।",
  blockedPerson: "ব্যক্তিকে ব্লক করা হয়েছে। তাদের সাথে আর দেখা হবে না।",
  unbanned: "আপনার বিরতি তুলে নেওয়া হয়েছে। আবার কাউকে খুঁজতে পারেন।",
  friendReqFrom: "{label} বন্ধুত্বের অনুরোধ পাঠিয়েছে। উত্তর দিতে বন্ধু খুলুন।",
  inviteAccepted: "{label} আপনার আমন্ত্রণ গ্রহণ করেছে।",
  inviteDeclined: "{label} আপনার আমন্ত্রণ প্রত্যাখ্যান করেছে।",
  titleUnread: "({n}) নতুন মেসেজ · BAL-Chat",
  stillOffline: "এখনও অফলাইন। অবস্থা অনলাইন হলে আবার চেষ্টা করুন।",
  offlineRetry: "আপনি অফলাইনে আছেন। অবস্থা অনলাইন হলে আবার চেষ্টা করুন।",
  appealNeedLine: "আবেদনের জন্য একটি ছোট লাইন লিখুন।",
  backupSignedOut: "এই আসনের অন্য ডিভাইসগুলো সাইন আউট করা হয়েছে।",
  backupNew: "নতুন কোড তৈরি হয়েছে। এখনই সংরক্ষণ করুন। এটি আগের সব কোড বদলে দেবে।",
  seatRestored: "আসন ফিরে এসেছে। আপনার বন্ধুরাও ফিরে এসেছে।",
  backupCreating: "কোড তৈরি হচ্ছে…",
  backupTypeFirst: "আগে একটি ব্যাকআপ কোড লিখুন।",
  backupChecking: "কোড দেখা হচ্ছে…",
  backupSigningOut: "অন্য ডিভাইস সাইন আউট হচ্ছে…",
  reportTitle: "এই ব্যক্তিকে রিপোর্ট করুন",
  reportCopy:
    "চ্যাট শেষ হবে এবং আপনি তাদের আর দেখবেন না। মডারেটর পরে রিপোর্টটি দেখতে পারবেন।",
  reportWhat: "কী হয়েছে?",
  catHarassment: "হয়রানি বা অপমান",
  catSexual: "যৌন বিষয়বস্তু",
  catThreats: "হুমকি বা নিরাপত্তা ঝুঁকি",
  catSpam: "স্প্যাম বা যোগাযোগ শেয়ার",
  catOther: "অন্য কিছু",
  reportNoteLabel: "মডারেটরের জন্য নোট (ঐচ্ছিক)",
  reportNotePlaceholder: "এক-দুই লাইন যথেষ্ট।",
  reportSnapshotLabel: "শেষ ১০টি মেসেজ আমার রিপোর্টের সাথে যুক্ত করুন",
  reportSnapshotHelp: "শুধু একজন মডারেটর এই মেসেজগুলো পড়তে পারবেন। ৭ দিন পরে এগুলো মুছে যায়।",
  cancel: "বাতিল",
  sendReport: "রিপোর্ট পাঠান",
  friendsTitle: "বন্ধু",
  friendsCopy:
    "বন্ধুরা এই ব্রাউজারে আপনার আসনের সাথে থাকে। নতুন ট্যাবে তারা থাকে। অন্য ডিভাইসে নিতে সেটিংসে ব্যাকআপ কোড ব্যবহার করুন।",
  undo: "ফিরিয়ে আনুন",
  close: "বন্ধ করুন",
  requestsForYou: "আপনার জন্য অনুরোধ",
  wantsFriends: "বন্ধু হতে চায়",
  yourFriends: "আপনার বন্ধুরা",
  accept: "গ্রহণ করুন",
  invite: "আমন্ত্রণ",
  remove: "সরান",
  onlineNow: "এখন অনলাইনে",
  offline: "অফলাইন",
  waitingReply: "উত্তরের অপেক্ষায়",
  requestSentStatus: "অনুরোধ পাঠানো হয়েছে",
  noFriends: 'এখনও কোনো বন্ধু নেই। চ্যাটে কারও সাথে দেখা হলে "বন্ধু যোগ করুন" চাপুন।',
  removedUndo: "{label}-কে বন্ধু তালিকা থেকে সরানো হয়েছে।",
  inviteSentTo: "{label}-কে আমন্ত্রণ পাঠানো হয়েছে।",
  friendFallback: "আপনার বন্ধু",
  friendLabel: "বন্ধু",
  inviteText: "{label} আপনাকে একটি ব্যক্তিগত চ্যাটে আমন্ত্রণ জানিয়েছে।",
  undoFailed: "আপনি অফলাইনে আছেন। বন্ধুকে ফিরিয়ে আনা যায়নি।",
  friendReqSentNotice: "বন্ধুত্বের অনুরোধ পাঠানো হয়েছে।",
  settingsTitle: "সেটিংস",
  theme: "থিম",
  themeLight: "হালকা কাগজ",
  themeDusk: "সন্ধ্যা",
  themeSystem: "এই ডিভাইস অনুযায়ী",
  soundLabel: "নতুন মেসেজে নরম শব্দ বাজান",
  notifyLabel: "নতুন মেসেজে ব্রাউজার নোটিফিকেশন দেখান",
  saveChatsLabel: "এই ডিভাইসে চ্যাট সংরক্ষণ করুন",
  saveChatsNote: "সংরক্ষিত চ্যাট শুধু এই ব্রাউজারে থাকে। কিছুই আপলোড হয় না।",
  backupTitle: "ব্যাকআপ কোড",
  backupCopy:
    "ব্যাকআপ কোড অন্য ডিভাইসে আপনার আসন ও বন্ধুদের খুলে দেয়। শুধু নতুন কোডটি কাজ করে। গোপন রাখুন।",
  backupCreate: "ব্যাকআপ কোড তৈরি করুন",
  backupLabel: "ব্যাকআপ কোড",
  backupRestore: "আসন ফিরিয়ে আনুন",
  logoutOthers: "অন্য ডিভাইস সাইন আউট করুন",
  savedChatsTitle: "সংরক্ষিত চ্যাট",
  clearChats: "সংরক্ষিত চ্যাট মুছুন",
  savedEmpty: "এখনও সংরক্ষিত চ্যাট নেই। এই ডিভাইসে চ্যাট রাখতে সংরক্ষণ চালু করুন।",
  savedCountOne: "১টি মেসেজ",
  savedCountMany: "{n}টি মেসেজ",
  notifyUnsupported: "এই ব্রাউজার নোটিফিকেশন সমর্থন করে না।",
  notifyDenied: "ব্রাউজারের সেটিংসে নোটিফিকেশন ব্লক করা আছে।",
  notifyOn: "এই ট্যাব পেছনে থাকার সময় আসা মেসেজের নোটিফিকেশন চালু আছে।",
  notifyOff: "পেছনে থাকার সময় আসা মেসেজের নোটিফিকেশন পেতে চালু করুন।",
  notifTitle: "BAL-Chat-এ নতুন মেসেজ",
  safetyGuide: "নিরাপত্তা গাইড",
  privacy: "গোপনীয়তা",
  builtForTwo: "দুই অপরিচিতের জন্য"
};

const STRINGS: Record<Lang, Record<Key, string>> = { en, bn };

let current: Lang = "en";

export function getLang(): Lang {
  return current;
}

export function initLang(): Lang {
  try {
    const saved = localStorage.getItem(LANG_KEY);
    if (saved === "en" || saved === "bn") current = saved;
  } catch {
    // Storage can be blocked. English stays as the default.
  }
  return current;
}

export function setLang(next: Lang): void {
  current = next;
  try {
    localStorage.setItem(LANG_KEY, next);
  } catch {
    // The choice still applies for this page load.
  }
}

export function t(key: Key, vars?: Record<string, string | number>): string {
  let text = STRINGS[current][key] ?? en[key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.replaceAll(`{${name}}`, String(value));
    }
  }
  return text;
}

export function formatNumber(value: number): string {
  return current === "bn" ? new Intl.NumberFormat("bn").format(value) : String(value);
}

/** Apply the current language to static markup in index.html. */
export function applyStatic(root: ParentNode = document): void {
  root.querySelectorAll<HTMLElement>("[data-i18n]").forEach((node) => {
    node.textContent = t(node.dataset.i18n as Key);
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-html]").forEach((node) => {
    node.innerHTML = t(node.dataset.i18nHtml as Key);
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-placeholder]").forEach((node) => {
    (node as HTMLInputElement | HTMLTextAreaElement).placeholder = t(
      node.dataset.i18nPlaceholder as Key
    );
  });
  root.querySelectorAll<HTMLElement>("[data-i18n-aria]").forEach((node) => {
    node.setAttribute("aria-label", t(node.dataset.i18nAria as Key));
  });

  document.documentElement.lang = current === "bn" ? "bn" : "en";
  document.title = t("docTitle");
  const meta = document.querySelector('meta[name="description"]');
  if (meta) meta.setAttribute("content", t("metaDescription"));

  const langBtn = document.getElementById("langBtn");
  if (langBtn) {
    langBtn.textContent = t("langButton");
    langBtn.setAttribute("aria-label", t("langSwitchAria"));
  }
}

const SERVER_BN: Record<string, string> = {
  "Too many messages. Slow down.": "অনেক বেশি মেসেজ। একটু ধীর হন।",
  "Send hello first.": "আগে hello পাঠান।",
  "This connection already has a session.": "এই সংযোগে আগেই একটি সেশন আছে।",
  "Too many new sessions from this network. Wait a minute and try again.":
    "এই নেটওয়ার্ক থেকে অনেক নতুন সেশন এসেছে। এক মিনিট অপেক্ষা করে আবার চেষ্টা করুন।",
  "Your seat is paused. You can send an appeal from the idle screen.":
    "আপনার আসন বিরতিতে আছে। শুরুর স্ক্রিন থেকে আবেদন পাঠাতে পারেন।",
  "Matching is paused right now. Try again soon.":
    "এই মুহূর্তে মেলানো বন্ধ আছে। একটু পরে চেষ্টা করুন।",
  "You are already in a chat. End it before you search again.":
    "আপনি আগেই একটি চ্যাটে আছেন। আবার খোঁজার আগে সেটি শেষ করুন।",
  "The waiting queue is full. Try again in a moment.":
    "অপেক্ষার তালিকা পূর্ণ। একটু পরে চেষ্টা করুন।",
  "You are not in a chat.": "আপনি কোনো চ্যাটে নেই।",
  "Write something first.": "আগে কিছু লিখুন।",
  "For everyone's safety, phone numbers, email addresses, links, and social handles stay out of chat. Your message was not sent.":
    "সবার নিরাপত্তার জন্য ফোন নম্বর, ইমেইল ঠিকানা, লিংক আর সোশ্যাল হ্যান্ডেল চ্যাটে নেওয়া হয় না। আপনার মেসেজ পাঠানো হয়নি।",
  "Your seat is paused after breaking a safety rule. You can send an appeal from the idle screen.":
    "নিরাপত্তা নিয়ম ভাঙায় আপনার আসন বিরতিতে আছে। শুরুর স্ক্রিন থেকে আবেদন পাঠাতে পারেন।",
  "That person is no longer available.": "সেই ব্যক্তি আর নেই।",
  "That chat has already ended.": "সেই চ্যাট ইতিমধ্যে শেষ হয়েছে।",
  "That chat is no longer open.": "সেই চ্যাট আর খোলা নেই।",
  "That chat ended too long ago to report or block from it.":
    "সেই চ্যাট অনেক আগে শেষ হয়েছে, এখন রিপোর্ট বা ব্লক করা যায় না।",
  "Too many tries. Wait a minute and try again.":
    "অনেকবার চেষ্টা হয়েছে। এক মিনিট অপেক্ষা করে আবার চেষ্টা করুন।",
  "That backup code was not found. Check it and try again.":
    "ব্যাকআপ কোডটি পাওয়া যায়নি। দেখে আবার চেষ্টা করুন।",
  "You blocked or reported this person.": "আপনি এই ব্যক্তিকে ব্লক বা রিপোর্ট করেছেন।",
  "You cannot add this person.": "এই ব্যক্তিকে যোগ করা যায় না।",
  "You are already friends with this person.": "আপনারা আগেই বন্ধু।",
  "That request is no longer open.": "সেই অনুরোধ আর খোলা নেই।",
  "There is nothing to undo.": "ফিরিয়ে আনার কিছু নেই।",
  "You can only invite a friend.": "শুধু বন্ধুকে আমন্ত্রণ পাঠাতে পারেন।",
  "Your seat is paused.": "আপনার আসন বিরতিতে আছে।",
  "Finish this chat before you invite someone.":
    "কাউকে আমন্ত্রণ পাঠানোর আগে এই চ্যাট শেষ করুন।",
  "That friend is offline right now.": "সেই বন্ধু এখন অফলাইনে আছে।",
  "That friend is busy right now.": "সেই বন্ধু এখন ব্যস্ত আছে।",
  "That invite is no longer open.": "সেই আমন্ত্রণ আর খোলা নেই।",
  "You are already in a chat.": "আপনি আগেই একটি চ্যাটে আছেন।",
  "There is no active pause on this seat.": "এই আসনে কোনো সক্রিয় বিরতি নেই।",
  "Write a short appeal of 1 to 500 characters.":
    "১ থেকে ৫০০ অক্ষরের একটি ছোট আবেদন লিখুন।"
};

function formatServerTime(raw: string): string {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return raw;
  return new Intl.DateTimeFormat("bn-BD", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(date);
}

/** Show server messages in Bangla when a known translation exists. */
export function serverText(message: string): string {
  if (current === "en") return message;
  const exact = SERVER_BN[message];
  if (exact) return exact;

  let match = /^Keep each message to (\d+) characters or fewer\.$/.exec(message);
  if (match) return t("msgTooLongLimit", { max: formatNumber(Number(match[1])) });

  match = /^You are sending messages too fast\. Wait (\d+) second/.exec(message);
  if (match) {
    return `আপনি খুব দ্রুত মেসেজ পাঠাচ্ছেন। ${formatNumber(Number(match[1]))} সেকেন্ড অপেক্ষা করে আবার চেষ্টা করুন।`;
  }

  match = /^Take a short pause before you search again\. Try in (\d+) second/.exec(message);
  if (match) {
    return `আবার খোঁজার আগে একটু অপেক্ষা করুন। ${formatNumber(Number(match[1]))} সেকেন্ড পরে চেষ্টা করুন।`;
  }

  match = /^That message broke a safety rule and was not sent\. Your seat is paused until (.+)\.$/.exec(
    message
  );
  if (match) {
    return `সেই মেসেজটি নিরাপত্তা নিয়ম ভেঙেছে, তাই পাঠানো হয়নি। ${formatServerTime(match[1] ?? "")} পর্যন্ত আপনার আসন বিরতিতে থাকবে।`;
  }

  match =
    /^That message breaks our kindness rule and was not sent\. Warning (\d+) of (\d+)\. Repeated breaks can pause your seat\.$/.exec(
      message
    );
  if (match) {
    return `সেই মেসেজটি ভদ্রতার নিয়ম ভেঙেছে, তাই পাঠানো হয়নি। সতর্কতা ${formatNumber(Number(match[1]))} / ${formatNumber(Number(match[2]))}। বারবার ভাঙলে আপনার আসন বিরতিতে যেতে পারে।`;
  }

  return message;
}
