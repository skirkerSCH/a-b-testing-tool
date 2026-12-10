// Student explainer: scroll-triggered animations, the face-off loop, and keyboard navigation
// so a teacher can present it like slides (Space / arrow keys).

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------- join details
// Teachers can open /?join=CODE to show their class's join code on the last slide.
const params = new URLSearchParams(location.search);
const joinCode = (params.get('join') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 10);

$$('[data-host]').forEach((el) => { el.textContent = `${location.host}/play`; });
if (joinCode) {
  const step = $('[data-code-step]');
  step.textContent = 'Enter code ';
  const b = document.createElement('b');
  b.className = 'code';
  b.textContent = joinCode;
  step.appendChild(b);
  $$('[data-join-link]').forEach((a) => { a.href = `/play?code=${joinCode}`; });
} else {
  // A returning student gets a "Continue" button instead of "Join".
  fetch('/api/me/state', { credentials: 'same-origin' })
    .then((r) => (r.ok ? r.json() : null))
    .then((s) => {
      if (!s?.student?.firstName) return;
      $$('[data-join-label]').forEach((el) => { el.textContent = `Continue as ${s.student.firstName} →`; });
    })
    .catch(() => {});
}

// ---------------------------------------------------------------- helpers
async function typeInto(el, text, speed, tok) {
  el.textContent = '';
  for (const ch of text) {
    if (!tok.alive) return;
    el.textContent += ch;
    await sleep(speed);
  }
}

function restartAnimation(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth; // force reflow so the animation plays again
  el.classList.add(cls);
}

// ---------------------------------------------------------------- 1. hero face-off loop
function buildConfetti() {
  const box = $('.confetti');
  const colors = ['#f0a91b', '#ffd36b', '#3b5bfd', '#8aa0ff', '#ff6b4a', '#34d399', '#ffffff'];
  for (let i = 0; i < 22; i++) {
    const a = (Math.PI * 2 * i) / 22 + Math.random() * 0.4;
    const dist = 90 + Math.random() * 110;
    const piece = document.createElement('i');
    if (i % 3 === 0) piece.className = 'round';
    piece.style.setProperty('--x', `${Math.cos(a) * dist}px`);
    piece.style.setProperty('--y', `${Math.sin(a) * dist - 50}px`);
    piece.style.setProperty('--r', `${Math.round(Math.random() * 720 - 360)}deg`);
    piece.style.setProperty('--c', colors[i % colors.length]);
    box.appendChild(piece);
  }
}

async function heroLoop() {
  const v = $('.versus');
  const tap = $('.tap');
  const confetti = $('.confetti');
  if (reduce) {
    v.dataset.pick = 'a';
    return;
  }
  buildConfetti();
  await sleep(2300);
  let side = 'a';
  for (;;) {
    if (document.hidden) { await sleep(500); continue; }
    delete v.dataset.pick;
    v.dataset.aim = side;
    await sleep(950);
    restartAnimation(tap, 'press');
    await sleep(170);
    v.dataset.pick = side;
    confetti.dataset.side = side;
    restartAnimation(confetti, 'go');
    await sleep(2900);
    side = side === 'a' ? 'b' : 'a';
  }
}

// ---------------------------------------------------------------- 2. A/B difference cycle
const VARIANTS = {
  head: { a: 'Snack smarter.', b: 'Fuel for finals week.', label: 'headline' },
  img: { a: '🥨', b: '🍫', label: 'picture' },
  offer: { a: '$2.99', b: 'Buy 2, get 1 free', label: 'offer' },
  cta: { a: 'SHOP NOW', b: 'GRAB YOURS →', label: 'call to action' },
};
const KEYS = Object.keys(VARIANTS);

function showDiff(key) {
  for (const k of KEYS) {
    const a = $(`#abtest .v-a [data-el="${k}"]`);
    const b = $(`#abtest .v-b [data-el="${k}"]`);
    a.textContent = VARIANTS[k].a;
    b.textContent = k === key ? VARIANTS[k].b : VARIANTS[k].a;
    a.classList.remove('diff');
    if (k === key) restartAnimation(b, 'diff');
    else b.classList.remove('diff');
  }
  $$('#abtest [data-chip]').forEach((c) => c.classList.toggle('on', c.dataset.chip === key));
  const label = $('#abtest [data-diff-label]');
  label.textContent = VARIANTS[key].label;
  restartAnimation(label, 'pop');
}

async function runAB(tok) {
  let i = 0;
  if (reduce) return showDiff('head');
  await sleep(500);
  while (tok.alive) {
    showDiff(KEYS[i % KEYS.length]);
    i += 1;
    await sleep(2600);
  }
}

// ---------------------------------------------------------------- 3. phone join demo
async function runJoin(tok) {
  const s = $('#join');
  const boxes = $$('.codeboxes span', s);
  const email = $('.ps-input .typed', s);
  const btn = $('.ps-btn', s);
  const done = $('.ps-done', s);
  const code = (joinCode || 'K7P4QX').padEnd(6, ' ').slice(0, 6);
  boxes.forEach((b) => { b.textContent = ''; b.classList.remove('filled'); });
  email.textContent = '';
  btn.classList.remove('press');
  done.classList.remove('show');
  if (reduce) {
    boxes.forEach((b, i) => { b.textContent = code[i]; b.classList.add('filled'); });
    email.textContent = 'you@school.org';
    return;
  }
  await sleep(700);
  for (let i = 0; i < 6; i++) {
    if (!tok.alive) return;
    boxes[i].textContent = code[i];
    boxes[i].classList.add('filled');
    await sleep(190);
  }
  await sleep(250);
  await typeInto(email, 'you@school.org', 60, tok);
  await sleep(400);
  if (!tok.alive) return;
  btn.classList.add('press');
  await sleep(300);
  btn.classList.remove('press');
  done.classList.add('show');
}

// ---------------------------------------------------------------- 5. review typing
async function runReview(tok) {
  const el = $('#review .q2 .typed');
  const text = 'Busy college students who skip breakfast';
  if (reduce) { el.textContent = text; return; }
  el.textContent = '';
  await sleep(1100);
  await typeInto(el, text, 45, tok);
}

// ---------------------------------------------------------------- 6. results counter
async function runResults(tok) {
  const el = $('#results [data-count]');
  const target = Number(el.dataset.count);
  if (reduce) { el.textContent = target.toFixed(1); return; }
  el.textContent = '0.0';
  await sleep(700);
  const start = performance.now();
  const dur = 1500;
  await new Promise((resolve) => {
    const frame = (now) => {
      if (!tok.alive) return resolve();
      const t = Math.min(1, (now - start) / dur);
      const eased = 1 - (1 - t) ** 3;
      el.textContent = (target * eased).toFixed(1);
      if (t < 1) requestAnimationFrame(frame);
      else resolve();
    };
    requestAnimationFrame(frame);
  });
}

// ---------------------------------------------------------------- 8. floating emojis
function buildFloaters() {
  const box = $('.floaters');
  const emojis = ['💰', '📈', '🏆', '🎯', '💡', '📣', '🛍️', '⭐', '🔥', '🥇'];
  for (let i = 0; i < 16; i++) {
    const s = document.createElement('span');
    s.textContent = emojis[i % emojis.length];
    s.style.setProperty('--x', `${Math.round(Math.random() * 96)}%`);
    s.style.setProperty('--s', `${1.6 + Math.random() * 2.2}rem`);
    s.style.setProperty('--t', `${9 + Math.random() * 9}s`);
    s.style.setProperty('--dl', `${-Math.random() * 18}s`);
    s.style.setProperty('--r', `${Math.round(Math.random() * 120 - 60)}deg`);
    box.appendChild(s);
  }
}

// ---------------------------------------------------------------- scroll triggers
const RUNNERS = { abtest: runAB, join: runJoin, review: runReview, results: runResults };
const tokens = new Map();
const slides = $$('.slide');

const revealer = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      const s = e.target;
      if (e.intersectionRatio >= 0.3 && !s.classList.contains('in')) {
        s.classList.add('in');
        const run = RUNNERS[s.id];
        if (run) {
          const tok = { alive: true };
          tokens.set(s.id, tok);
          run(tok);
        }
      } else if (!e.isIntersecting && s.classList.contains('in')) {
        // Reset when fully off screen so the animation replays when you come back.
        s.classList.remove('in');
        const tok = tokens.get(s.id);
        if (tok) tok.alive = false;
      }
    }
  },
  { threshold: [0, 0.3] }
);
slides.forEach((s) => { if (s.id !== 'hero') revealer.observe(s); });

// ---------------------------------------------------------------- dots + keyboard (present like slides)
const dots = $('.i-dots');
let current = 0;
slides.forEach((s, i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('aria-label', s.dataset.title || `Section ${i + 1}`);
  b.title = s.dataset.title || '';
  b.onclick = () => go(i);
  dots.appendChild(b);
});
const dotButtons = $$('button', dots);

const centerWatcher = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      current = slides.indexOf(e.target);
      dotButtons.forEach((b, i) => b.classList.toggle('on', i === current));
    }
  },
  { rootMargin: '-50% 0px -50% 0px' }
);
slides.forEach((s) => centerWatcher.observe(s));

function go(i) {
  const n = Math.max(0, Math.min(slides.length - 1, i));
  slides[n].scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
}

document.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const next = ['ArrowDown', 'ArrowRight', 'PageDown'].includes(e.key) || (e.key === ' ' && !e.shiftKey);
  const prev = ['ArrowUp', 'ArrowLeft', 'PageUp'].includes(e.key) || (e.key === ' ' && e.shiftKey);
  if (next) { e.preventDefault(); go(current + 1); }
  else if (prev) { e.preventDefault(); go(current - 1); }
  else if (e.key === 'Home') { e.preventDefault(); go(0); }
  else if (e.key === 'End') { e.preventDefault(); go(slides.length - 1); }
});

$$('[data-next]').forEach((b) => { b.onclick = () => go(1); });

buildFloaters();
heroLoop();
