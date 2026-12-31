import { ask, pieces, MIN_SCORE } from "../logic/ask.js";
import { FACTS, EMAIL } from "../logic/ask-facts.js";

const EXAMPLES = [
  { text: "Can you start next month?" },
  { text: "What did you do at your last job?" },
  { text: "Do you speak German?" },
  { text: "Did AI write your code?" },
  { text: "Hast du mit SQL gearbeitet?", lang: "de" },
  { text: "Do you play football?" },
];
const ROWS = 5;
const NO_ANSWER = "I haven’t written an answer to that.";
const PROMPT = "Ask me about my work, studies, projects or when I can start.";
const EMAIL_LINK = ["Email me", `mailto:${EMAIL}`];
const LINKS = {
  "#work": [["See my work and studies", "#work"]],
  "#projects": [["Try the projects", "#projects"]],
  "#pharmaudit": [["Try PharmAudit", "#pharmaudit"]],
  "#agribot": [["Drive AgriBot", "#agribot"]],
  "#place-title": [["See where and when", "#place-title"]],
  "#contact": [
    EMAIL_LINK,
    ["LinkedIn", "https://www.linkedin.com/in/akash-s-cherian-a119b2118"],
    ["GitHub", "https://github.com/akashscherian"],
  ],
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/* Shorter answers get larger type. */
const size = (text) => (text.length <= 62 ? "l" : text.length <= 120 ? "m" : "s");

export function mount(root, { reducedMotion }) {
  root.replaceChildren();
  const box = el("div", "ask-box");
  root.append(box);

  /* Question */
  const intro = el("p", "ask-intro", "This is a small search engine, not a chatbot. Every answer was written in advance, in English. You can ask in English or German, and nothing you type leaves this page.");
  const form = el("form", "ask-form");
  const label = el("label", "ask-label", "Your question");
  label.htmlFor = "ask-input";
  const input = el("input", "ask-input");
  Object.assign(input, { id: "ask-input", type: "text", maxLength: 120, autocomplete: "off", enterKeyHint: "search", placeholder: "Type a question" });
  form.append(label, input);

  const examples = el("div", "ask-examples");
  examples.setAttribute("role", "group");
  examples.setAttribute("aria-label", "Example questions");
  const exampleButtons = EXAMPLES.map(({ text, lang }) => {
    const b = el("button", "btn ask-example", text);
    b.type = "button";
    if (lang) b.lang = lang;
    b.addEventListener("click", () => {
      typeIn(text);
      examples.scrollTo({ left: b.offsetLeft - 20, behavior: reducedMotion.matches ? "auto" : "smooth" });
    });
    examples.append(b);
    return b;
  });

  /* Answer. The hidden copies keep the space of the longest answer free, so nothing below jumps. */
  const answer = el("div", "ask-answer");
  const current = el("div", "ask-current");
  const said = el("p", "ask-text");
  const links = el("p", "ask-links");
  current.append(said, links);
  answer.append(current);
  for (const s of ["l", "m", "s"]) {
    const longest = [...FACTS.map((f) => f.text), NO_ANSWER, PROMPT].filter((t) => size(t) === s).sort((a, b) => b.length - a.length)[0];
    const ghost = el("p", "ask-text ask-ghost", longest);
    ghost.dataset.size = s;
    ghost.setAttribute("aria-hidden", "true");
    answer.append(ghost);
  }

  /* Workings */
  const how = el("div", "ask-how");
  const parsed = el("p", "ask-parsed");
  const legend = el("p", "ask-legend");
  legend.append(el("span", "ask-hit", "Underlined"), " words are in this fact, ", el("s", "", "struck out"), " ones aren’t. Grey words are skipped.");
  const list = el("ol", "ask-rank");
  const NOTE = `Scores (BM25) run from 0 to 100. The tick is at ${Math.round(MIN_SCORE * 100)}: below it, there’s no answer. Synonyms and a few hidden search words count too.`;
  const note = el("p", "ask-note", NOTE);
  how.append(el("h3", "ask-how-title", "How it found this"), parsed, legend, list, note);

  const live = el("p", "vh");
  live.setAttribute("aria-live", "polite");

  const result = el("div", "ask-result");
  result.append(answer, how);
  box.append(intro, form, examples, result, live);

  const rows = new Map(FACTS.map((fact) => {
    const li = el("li", "ask-row");
    const button = el("button", "ask-pick");
    button.type = "button";
    const name = el("span", "ask-name", fact.title);
    const score = el("span", "ask-score", "0");
    const bar = el("span", "ask-bar");
    const fill = el("span", "ask-fill");
    bar.style.setProperty("--min", MIN_SCORE);
    bar.append(fill);
    button.append(name, score, bar);
    li.append(button);
    button.addEventListener("click", () => {
      show(fact);
      announce();
    });
    return [fact.id, { li, button, score, bar, fill, value: 0 }];
  }));

  let found = ask("");
  let shownText = null;
  let typedByVisitor = false;
  let typingFrame = 0;
  let typingText = "";
  let debounce = 0;
  let settle = 0;

  const animate = (node, frames, options) => {
    if (!reducedMotion.matches) node.animate(frames, { easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", ...options });
  };

  /* Shows one fact, or the "no answer" line when fact is null. */
  function show(fact) {
    const { ranked, words, leftOut } = found;
    const entry = ranked.find((r) => r.fact === fact) ?? ranked[0];
    const empty = !found.terms.length && !input.value.trim();
    const text = fact ? fact.text : empty ? PROMPT : NO_ANSWER;

    said.replaceChildren(...(fact ? pieces(text, entry.terms) : [{ text }]).map((p) => (p.hit ? el("mark", "ask-hit", p.text) : p.text)));
    said.dataset.size = size(text);
    if (text !== shownText) {
      animate(said, [{ opacity: 0, transform: "translateY(0.6rem)" }, { opacity: 1, transform: "none" }], { duration: 260 });
      links.replaceChildren(...(fact ? LINKS[fact.href] : [EMAIL_LINK]).map(([name, href]) => {
        const a = el("a", "", name);
        a.href = href;
        return a;
      }));
    }
    shownText = text;

    /* The question again, with each word marked. */
    const q = input.value;
    const out = [];
    let from = 0;
    for (const w of words) {
      out.push(q.slice(from, w.start));
      const piece = q.slice(w.start, w.end);
      if (!w.term) out.push(piece);
      else out.push(el(entry.terms.has(w.term) ? "span" : "s", entry.terms.has(w.term) ? "ask-hit" : "", piece));
      from = w.end;
    }
    out.push(q.slice(from));
    parsed.replaceChildren(...(empty ? ["Nothing typed yet."] : out));

    note.textContent = leftOut ? "This topic isn’t covered here, so there’s no answer, whatever the scores say." : NOTE;
    for (const [id, r] of rows) r.button.setAttribute("aria-pressed", String(fact?.id === id));
  }

  function rank() {
    const top = found.ranked.slice(0, ROWS);
    const before = new Map([...list.children].map((li) => [li, li.getBoundingClientRect().top]));
    const held = document.activeElement;
    const next = top.map((r) => rows.get(r.fact.id).li);
    const moved = next.some((li, i) => list.children[i] !== li);
    if (moved) list.replaceChildren(...next);
    if (moved && list.contains(held)) held.focus({ preventScroll: true });

    top.forEach((r, i) => {
      const row = rows.get(r.fact.id);
      const old = before.has(row.li) ? row.value : 0;
      row.value = r.score;
      row.score.textContent = Math.round(r.score * 100);
      row.button.disabled = r.score === 0;
      row.fill.style.transform = `scaleX(${r.score})`;
      if (old !== r.score) animate(row.fill, [{ transform: `scaleX(${old})` }, { transform: `scaleX(${r.score})` }], { duration: 380 });
      if (!moved) return;
      const y = row.li.getBoundingClientRect().top;
      if (!before.has(row.li)) animate(row.li, [{ opacity: 0, transform: "translateY(2rem)" }, { opacity: 1, transform: "none" }], { duration: 300, delay: i * 25, fill: "backwards" });
      else if (Math.abs(before.get(row.li) - y) > 1) animate(row.li, [{ transform: `translateY(${before.get(row.li) - y}px)` }, { transform: "none" }], { duration: 380 });
    });
  }

  function update(typing) {
    clearTimeout(debounce);
    found = ask(input.value, { typing });
    rank();
    /* While someone is still typing, keep the last answer instead of flashing "no answer". */
    if (found.best || !typing || !input.value.trim()) show(found.best);
    exampleButtons.forEach((b, i) => b.setAttribute("aria-pressed", String(EXAMPLES[i].text === input.value)));
  }

  function announce() {
    live.textContent = live.textContent === shownText ? `${shownText}\u00a0` : shownText; // a changed text is read out again
  }

  function finish() {
    clearTimeout(debounce);
    clearTimeout(settle);
    update(false);
    if (input.value.trim()) announce();
  }

  function fit() {
    input.style.setProperty("--n", Math.max(input.value.length, 14));
  }

  function stopTyping(complete) {
    if (!typingFrame) return;
    cancelAnimationFrame(typingFrame);
    typingFrame = 0;
    if (complete) {
      input.value = typingText;
      fit();
      finish();
    }
  }

  function typeIn(text) {
    stopTyping(false);
    clearTimeout(debounce);
    clearTimeout(settle);
    typedByVisitor = false;
    typingText = text;
    if (reducedMotion.matches) {
      input.value = text;
      fit();
      finish();
      return;
    }
    const began = performance.now();
    input.style.setProperty("--n", Math.max(text.length, 14));
    const step = (now) => {
      const shown = Math.ceil(((now - began) / 380) * text.length);
      if (shown >= text.length) {
        stopTyping(true);
        return;
      }
      input.value = text.slice(0, Math.max(shown, 1));
      typingFrame = requestAnimationFrame(step);
    };
    typingFrame = requestAnimationFrame(step);
  }

  input.addEventListener("focus", () => {
    stopTyping(true);
    if (!typedByVisitor) requestAnimationFrame(() => input.select()); // an example is there to be replaced
  });
  input.addEventListener("input", () => {
    stopTyping(false);
    typedByVisitor = true;
    fit();
    clearTimeout(debounce);
    clearTimeout(settle);
    debounce = setTimeout(() => update(true), 150);
    settle = setTimeout(finish, 900);
  });
  form.addEventListener("submit", (e) => {
    e.preventDefault();
    finish();
    if (matchMedia("(pointer: coarse)").matches) input.blur(); // closes the on-screen keyboard
  });

  input.value = EXAMPLES[0].text;
  fit();
  update(false);

  return {
    pause() {
      stopTyping(true);
    },
  };
}
