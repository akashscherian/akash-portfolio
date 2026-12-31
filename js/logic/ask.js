/* A small search engine for the facts in ask-facts.js. No language model.

   1. Split the question into words, drop filler words, and turn synonyms (English and German) into one shared term.
   2. Score every fact with BM25: rare words count more than common ones.
   3. Divide by the best score the question could reach, so every score is between 0 and 1.
      A word that no fact contains still counts towards that best score, and pulls all scores down.
   4. If the best fact stays under MIN_SCORE, there is no answer. */

import { FACTS } from "./ask-facts.js";

export const MIN_SCORE = 0.36;
const K1 = 0.6; // how fast repeating a word stops helping
const B = 0.4; // how much long facts are marked down
const TITLE = 2; // a word in the title counts twice

/* ---------- Words ---------- */

/** Lower case, no accents, and ü = ue = u, so Rüsselsheim, Ruesselsheim and Russelsheim are the same. */
export function fold(text) {
  return text
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/([aou])e/g, "$1");
}

/** Cuts common English and German endings. Light on purpose: a wrong cut is worse than a missed one. */
export function stem(word) {
  let w = word;
  for (;;) {
    const cut = w.replace(/([^s])s$/, "$1").replace(/(?:ing|ed|en|er|e)$/, "");
    const next = cut.length >= 4 ? cut : w.length >= 4 ? w.replace(/([^s])s$/, "$1") : w;
    if (next === w) return w;
    w = next;
  }
}

const FILLER = new Set(
  fold(`
  a an the this that these those and or but if so as of in on at to for from with by into about than then there here it its
  i me my mine myself you your yours yourself he she they them we us our
  am is are was were be been being do does did done doing don doesn didn isn aren wasn haven hasn won wouldn
  have has had having can could will would shall should may might must
  what which who whom whose when where how much many long far
  please tell show give say let know knows get got go make any some all every also just really very well good more most
  like kind type sort thing things something anything yes no not hi hello hey ok thanks
  use used using familiar ever already able people anyone someone exactly currently now
  ein eine einen einem einer eines der die das den dem des und oder aber wenn als mit von vom bei beim zu zum zur im am an auf aus fur
  uber nach vor ich mir mich mein meine meinen du dir dich dein deine deinen deiner deinem sie ihr ihre ihren ihnen er es wir uns man
  bist ist sind war warst waren sein hast hat habe haben hatte hattest wird wirst werden kannst kann konnen konntest konnte darf
  was wer wie wo wann welche welcher welches welchen wieviel wieviele viel viele lange gut sehr schon noch auch nur mal bitte
  kennst kennen machst machen gemacht gibt gib zeig sag sage erzahl nicht kein keine ja nein hallo etwas dabei damit sich jetzt
  nutzt nutzen benutzt take taking taken took see deal handle another other outside show made need directly possible
  `).split(/\s+/).filter(Boolean)
);

/* Words that mean the same here. "word*" matches the start of a word, "two words" match in a row. */
const SAME = {
  who: "who are you, wer bist du, about you, about yourself, uber dich, introduce yourself, vorstellen, name, heisst",
  job: "job, work, role, position, stelle, arbeit, arbeiten, arbeitest, arbeitet, gearbeitet, beruf, career, employment",
  experience: "experience, experienced, erfahrung*, berufserfahrung, arbeitserfahrung, background, kenntnisse",
  previous: "last, previous*, before, former*, past, recent*, letzte*, vorherig*, vorher, fruher*, bisher*, ehemalig*",
  seek: "looking, look for, search*, seek*, want, wish, suchst, suche, sucht, willst, mochtest, interested, open to",
  werkstudent: "werkstudent*, working student, student job, studentenjob, student position",
  industry: "industry, industries, sector*, branche*, field, fields",
  start: "start, begin, available, availability, verfugbar*, anfangen, anfang, beginnen, join, earliest, immediately, sofort, notice period, kundigungsfrist, ab wann, how soon",
  date: "january, february, march, april, june, july, august, september, october, november, december, januar, februar, marz, mai, juni, juli, oktober, dezember, date, month, next, nachsten, nachste, monat, tomorrow, morgen, summer, sommer",
  hours: "hours, hour, hrs, stunden, stunde, wochenstunden",
  week: "week, weekly, woche",
  fulltime: "full time, fulltime, vollzeit",
  parttime: "part time, parttime, teilzeit",
  break: "break, breaks, holidays, semesterferien, ferien",
  semester: "semester*, fachsemester, term",
  home: "live in germany, living in germany, based in germany, you in germany, du in deutschland, live, living, lives, based, located, location, wohnst, wohne, wohnen, wohnort, standort, city, stadt, commute, pendeln, where are you, wo bist du, home town",
  near: "near, nearby, close to, nahe, region, area, gebiet, gegend, umgebung",
  germany: "germany, deutschland",
  rheinmain: "rheinmain, rhein main, rhine main",
  study: "study, studied, studying, studies, studierst, studiere, studiert, studieren, studium, studiengang, student, university, universitat, uni, hochschule, college, degree, abschluss, education, ausbildung, programme, enrolled",
  master: "master*, m eng, meng, msc",
  bachelor: "bachelor*, b e, b tech, btech, bsc, undergraduate",
  course: "course, courses, module*, lecture*, vorlesung*, subjects, facher, kurse",
  grade: "grade, grades, note, noten, cgpa, gpa, marks, abschlussnote, notendurchschnitt, durchschnitt",
  graduate: "graduate*, graduation, graduated",
  distinction: "distinction, honours, honors, auszeichnung",
  ai: "ai, ki, artificial intelligence, kunstliche intelligenz, kunstlicher intelligenz",
  aicode: "ai coding tool, ai coding tools, ai tool, ai tools, ki tool, ki tools, ai assistant*, coding assistant*, claude, claude code, chatgpt, gpt, copilot, cursor, codex, vibe cod*",
  prompt: "prompt*, prompt engineering, llm, llms, language model, language models, sprachmodell*, generative ai, genai",
  ml: "ml, machine learning, maschinelles lernen, maschinellem lernen, deep learning, neural network*",
  datascience: "data science, data scientist",
  analytics: "data analy*, analytics, datenanalyse*",
  data: "data, daten",
  code: "code, coding, program, programming, programmieren, programmierst, programmiert, developer, entwickler",
  proglang: "programming language, programming languages, programmiersprache*, coding language, coding languages",
  skill: "skill, skills, tech stack, stack, technical, fahigkeit*",
  write: "write, writes, writing, wrote, written, schreibst, geschrieben",
  website: "website, webseite, web page, this site, this page, diese seite, dieser seite",
  build: "build, built, building, developed, develop, gebaut, entwickelt, programmed",
  project: "project*, projekt*",
  tool: "tool, tools, app, application",
  automate: "automat*",
  cloud: "cloud*",
  devops: "devops, ci cd, ci, pipeline*, continuous integration",
  sql: "sql, database*, datenbank*",
  api: "api, apis, rest api, rest apis, schnittstelle*",
  nocode: "no code, low code, nocode",
  pharma: "pharma*, pharmaceutical*, pharmaindustrie",
  pharmaudit: "pharmaudit, pharm audit, pharmaaudit",
  agribot: "agribot, agri bot, robot, robots, roboter, robotics",
  analyzer: "network packet analyzer, network packet analyser, packet analyzer, packet analyser",
  trains: "train delay, train delays, deutsche bahn, db data, zugverspatung*, bahn",
  client: "client, clients, customer*, kunde, kunden, stakeholder*",
  golive: "go live, project live, customer live, went live, rollout, roll out, launch*",
  team: "team, teams, teamwork, teamarbeit",
  record: "paper record, paper records, batch record, batch records, chargenprotokoll*",
  logbook: "logbook, logbooks, paper logbook, paper logbooks, logbuch*, logbucher",
  digital: "digital*, digitis*, digitiz*, migrat*",
  part11: "21 cfr part 11, 21 cfr, cfr, part 11, compliance, regulat*, fda",
  signature: "e signature, e signatures, electronic signature, electronic signatures, signature*",
  userrole: "user role, user roles, permissions",
  test: "test*, tester, getestet, uat, user acceptance test, user acceptance tests, user acceptance testing",
  defect: "defect*, bug, bugs, fehler",
  qa: "qa, quality assurance, qualitatssicherung",
  requirement: "requirement*, anforderung*",
  configure: "configur*, konfigur*",
  train: "trained, training, trainings, trainer, train people, train users, teach*, taught, coach*, schulung*, geschult",
  intern: "intern, interns, internship*, praktikum, praktikant*",
  techmahindra: "tech mahindra, mahindra",
  leucine: "leucine, leucine ai",
  insurance: "insurance, versicherung*",
  paper: "paper, papers, publication*, publish*, veroffentlich*, research*, forschung*, ieee, conference",
  language: "language, languages, speak, spoken, sprache, sprachen, sprichst, sprechen",
  german: "german, deutsch, deutschkenntnisse, deutschniveau, deutschkurs",
  english: "english, englisch, englischkenntnisse, ielts, ielts score,  toefl",
  level: "level, niveau, fluent*, fliessend, a1, a2, b1, b2, c1, c2",
  learn: "learn, learning, lernst, lernen, classes, class",
  contact: "contact*, reach, kontakt*, email, e mail, mail, erreichen, erreiche, linkedin, github, get in touch",
  reference: "reference*, referenz*, recommendation*, empfehlung*, arbeitszeugnis*, zeugnis*",
  salary: "salary, salaries, pay, paid, wage*, money, earn, compensation, gehalt*, lohn, stundenlohn, verdien*, how much do you cost, hourly rate",
  permit: "visa, visum, permit*, work permit, residence, aufenthalt*, arbeitserlaubnis, citizen*, nationality, staatsangehorigkeit, sponsor*, legally, allowed to work, authorised, authorized, eligible, where are you from, woher kommst",
  age: "age, how old, wie alt, born, birthday, geboren, geburtstag",
  hobby: "hobby, hobbies, hobbys, free time, spare time, freizeit, for fun, outside of work, outside work",
  family: "married, verheiratet, children, kids, kinder, family, familie, wife, husband, girlfriend, boyfriend, partner",
  belief: "religion*, religious, politic*, vote",
  health: "health*, sick, disabilit*, krank*",
  move: "relocat*, umziehen, umzug, travel*, reisen, reisebereit*",
  remote: "remote, remotely, home office, homeoffice, hybrid, from home",
  phone: "phone*, telefon*, handynummer, whatsapp, home address",
  why: "why, warum, wieso, weshalb, reason, reasons",
  leave: "leave, leaving, left, quit, fired, gekundigt, verlassen",
  character: "strength, strengths, weakness*, starken, schwachen, schwache",
};

/* Topics I left out on purpose. One of these words means "no answer", whatever else matches. */
const LEFT_OUT = new Set(["salary", "permit", "age", "hobby", "family", "belief", "health", "move", "phone", "why", "leave", "character"]);
/* The internship was remote. That says nothing about the next job, so the word is shown but not searched. */
const NOT_SEARCHED = new Set(["remote"]);
/* Words that fit almost any question count less. */
const WEIGHT = { job: 0.5, experience: 0.35, previous: 0.7, language: 0.6, date: 0.4, seek: 0.8, build: 0.7, tool: 0.7, home: 0.8, level: 0.5, skill: 0.7, remote: 0.6 };

const exact = new Map(); // "how old" -> age
const prefixes = []; // [["gehalt"], salary]
for (const [term, list] of Object.entries(SAME)) {
  for (const entry of list.split(",")) {
    const words = fold(entry).trim().split(/\s+/);
    if (entry.endsWith("*")) prefixes.push([words.map((w) => w.replace("*", "")), term]);
    else exact.set(words.join(" "), term);
  }
}
prefixes.sort((a, b) => b[0].join(" ").length - a[0].join(" ").length);
const LONGEST = Math.max(...[...exact.keys()].map((k) => k.split(" ").length));

function lookup(words) {
  const key = words.join(" ");
  if (exact.has(key)) return exact.get(key);
  const last = words.length - 1;
  const hit = prefixes.find(([p]) => p.length === words.length && p.every((w, i) => (i === last ? words[i].startsWith(w) : words[i] === w)));
  return hit?.[1];
}

/** Splits text into words with their position and shared term. Filler words have no term. */
export function read(text) {
  const raw = [...text.matchAll(/\d+(?:[.,]\d+)+|[\p{L}\p{M}\p{N}]+(?:['’]\p{L}+)?(?:[+#]+)?/gu)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    word: fold(m[0].replace(/(?:n['’]t|['’]\p{L}+)$/u, "")),
  }));
  const words = [];
  for (let i = 0; i < raw.length; ) {
    let size = Math.min(LONGEST, raw.length - i);
    let term;
    for (; size > 1; size--) {
      term = lookup(raw.slice(i, i + size).map((r) => r.word));
      if (term) break;
    }
    if (!term) term = single(raw[i].word);
    words.push({ start: raw[i].start, end: raw[i + size - 1].end, term });
    i += size;
  }
  return words;
}

function single(word) {
  if (!word) return undefined;
  const known = lookup([word]);
  if (known) return known;
  if (FILLER.has(word) || (word.length === 1 && word !== "r")) return undefined;
  const short = stem(word);
  return lookup([short]) ?? (FILLER.has(short) ? undefined : short);
}

/* ---------- Index ---------- */

const docs = FACTS.map((fact) => {
  const count = new Map();
  let length = 0;
  const add = (text, weight) => {
    for (const { term } of read(text)) {
      if (!term || NOT_SEARCHED.has(term)) continue;
      count.set(term, (count.get(term) ?? 0) + weight);
      length += weight;
    }
  };
  add(fact.title, TITLE);
  add(fact.text, 1);
  for (const part of fact.also.split(",")) add(part, 1);
  return { fact, count, length };
});
const averageLength = docs.reduce((sum, d) => sum + d.length, 0) / docs.length;

const isIndexed = (term) => docs.some((d) => d.count.has(term));

function rarity(term) {
  const n = docs.filter((d) => d.count.has(term)).length;
  return Math.log(1 + (docs.length - n + 0.5) / (n + 0.5)) * (WEIGHT[term] ?? 1);
}

/** The full term for a half-typed last word, so "Do you speak germ" already finds German. */
function complete(part) {
  if (part.length < 3) return undefined;
  for (const [key, term] of exact) if (key.startsWith(part) && (LEFT_OUT.has(term) || isIndexed(term))) return term;
  for (const d of docs) for (const term of d.count.keys()) if (term.startsWith(part)) return term;
  return undefined;
}

/* ---------- Search ---------- */

/**
 * @param {string} question
 * @param {{ typing?: boolean }} [options] typing: the last word may be unfinished
 * @returns {{ words: {start:number,end:number,term?:string}[], terms: string[], ranked: {fact:object,score:number,terms:Set<string>}[], best: object|null }}
 */
export function ask(question, { typing = false } = {}) {
  const words = read(question);
  const last = words.at(-1);
  if (typing && last?.term && last.end === question.length && !isIndexed(last.term) && !LEFT_OUT.has(last.term)) {
    last.term = complete(fold(question.slice(last.start, last.end)));
  }

  const terms = [...new Set(words.map((w) => w.term).filter(Boolean))];
  const weights = new Map(terms.map((t) => [t, rarity(t)]));
  const possible = [...weights.values()].reduce((a, b) => a + b, 0);

  const ranked = docs
    .map(({ fact, count, length }) => {
      const matched = new Set(terms.filter((t) => count.has(t)));
      const norm = K1 * (1 - B + (B * length) / averageLength);
      let score = 0;
      for (const t of matched) score += weights.get(t) * (count.get(t) / (count.get(t) + norm));
      return { fact, score: possible ? score / possible : 0, terms: matched };
    })
    .sort((a, b) => b.score - a.score);

  const leftOut = terms.some((t) => LEFT_OUT.has(t));
  const best = !leftOut && ranked[0].score >= MIN_SCORE ? ranked[0].fact : null;
  return { words, terms, ranked, best, leftOut };
}

/** Cuts text into pieces and marks the words whose term is in the set. */
export function pieces(text, terms) {
  const out = [];
  let from = 0;
  for (const { start, end, term } of read(text)) {
    if (!terms.has(term) || NOT_SEARCHED.has(term)) continue;
    if (start > from) out.push({ text: text.slice(from, start), hit: false });
    out.push({ text: text.slice(start, end), hit: true });
    from = end;
  }
  if (from < text.length) out.push({ text: text.slice(from), hit: false });
  return out;
}
