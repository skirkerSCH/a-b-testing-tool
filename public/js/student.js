import {
  api, esc, $, $$, toast, prepareImage, adFrame, thumb, enableZoom, histogram, medal, orientationLabel, poll,
} from './common.js';

const app = $('#app');
const who = $('#who');

let state = null; // latest /api/me/state
let viewKey = ''; // which screen is currently drawn
let queue = null; // review queue
let current = 0; // index into queue
let showQueueWhenDone = false;
const drafts = {}; // teamId -> { chosenAdId, targetCustomer, rating }
const uploading = { A: false, B: false };
let polling = false;

enableZoom(app);

// ---------------------------------------------------------------- boot / poll

async function boot() {
  try {
    state = await api('GET', '/api/me/state');
  } catch (e) {
    if (e.status === 401) return renderJoin();
    return renderMessage('⚠️', 'Something went wrong', e.message);
  }
  await render();
  if (!polling) {
    polling = true;
    poll(refresh, 4000);
  }
}

const keyFor = (s) => `${s.class.phase}|${s.team?.id || 0}`;
const adsSig = (s) => `${s?.team?.ads?.A?.id || ''}|${s?.team?.ads?.B?.id || ''}`;

async function refresh() {
  let next;
  try {
    next = await api('GET', '/api/me/state');
  } catch (e) {
    if (e.status === 401) location.reload();
    return;
  }
  const prev = state;
  state = next;
  renderWho();
  if (keyFor(next) !== viewKey) return render();
  const phase = next.class.phase;
  if (phase === 'upload' && adsSig(prev) !== adsSig(next) && !uploading.A && !uploading.B) renderUpload();
  if (phase === 'review') {
    updateClassProgress();
    if (queue && next.progress && next.progress.required !== queue.length && !app.contains(document.activeElement)) {
      await loadQueue();
      renderReview();
    }
  }
  if (phase === 'results' && prev.class.rankingsShared !== next.class.rankingsShared) renderResults();
}

async function render() {
  if (viewKey && viewKey !== keyFor(state)) window.scrollTo({ top: 0 });
  viewKey = keyFor(state);
  renderWho();
  switch (state.class.phase) {
    case 'setup': return renderWaiting();
    case 'upload': return renderUpload();
    case 'review':
      await loadQueue();
      return renderReview();
    case 'results': return renderResults();
    default: return renderWaiting();
  }
}

function renderWho() {
  if (!state) {
    who.innerHTML = '';
    return;
  }
  const s = state.student;
  who.innerHTML = `<div style="display:flex;align-items:center;gap:12px">
      <div><b>${esc(s.firstName)} ${esc(s.lastInitial)}${s.lastInitial ? '.' : ''}</b><br>
      <span class="tiny muted">${state.team ? esc(state.team.name) : 'No team yet'}</span></div>
      <button class="btn ghost sm" id="leave">Leave</button></div>`;
  $('#leave').onclick = async () => {
    await api('POST', '/api/logout').catch(() => {});
    location.href = '/play';
  };
}

function renderMessage(icon, title, body, extra = '') {
  app.innerHTML = `<div class="wrap narrow"><div class="card status-card">
    <div class="big-icon">${icon}</div><h1>${esc(title)}</h1><p class="muted">${esc(body)}</p>${extra}</div></div>`;
}

// ---------------------------------------------------------------- join

function renderJoin() {
  state = null;
  renderWho();
  const prefill = new URLSearchParams(location.search).get('code') || '';
  app.innerHTML = `<div class="center-screen"><form class="card join-card" id="join-form" novalidate>
      <div class="hero-emoji" aria-hidden="true">🗳️</div>
      <h1>Join your class</h1>
      <p class="muted">Enter the join code your teacher shared and your school email.</p>
      <div class="field"><label for="code">Join code</label>
        <input id="code" class="code-input" type="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="10" value="${esc(prefill)}" required></div>
      <div class="field"><label for="email">School email</label>
        <input id="email" type="email" autocomplete="email" inputmode="email" placeholder="you@school.org" required></div>
      <button class="btn primary lg block" type="submit">Join</button>
      <div class="error-text" id="join-err" role="alert"></div>
    </form></div>`;
  const form = $('#join-form');
  (prefill ? $('#email') : $('#code')).focus();
  form.onsubmit = async (e) => {
    e.preventDefault();
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    $('#join-err').textContent = '';
    try {
      await api('POST', '/api/join', { code: $('#code').value, email: $('#email').value });
      if (prefill) history.replaceState(null, '', '/play');
      await boot();
    } catch (err) {
      $('#join-err').textContent = err.message;
      btn.disabled = false;
    }
  };
}

// ---------------------------------------------------------------- setup (waiting)

function teamBlock() {
  if (!state.team) {
    return `<div class="notice warn" style="margin-top:12px">You're not on a team yet. Let your teacher know so they can add you.</div>`;
  }
  return `<p style="margin-top:16px;margin-bottom:4px"><b>${esc(state.team.name)}</b></p>
    <ul class="pill-list">${state.team.members.map((m) => `<li>${esc(m)}</li>`).join('')}</ul>`;
}

function renderWaiting() {
  renderMessage(
    '👋',
    `You're in, ${state.student.firstName}!`,
    "Your teacher hasn't opened uploads yet. This page updates by itself, so there's no need to refresh.",
    teamBlock()
  );
}

// ---------------------------------------------------------------- upload

function slotHtml(slot) {
  const ad = state.team.ads[slot];
  const head = `<div class="slot-head"><span class="slot-label">Ad ${slot}</span>
    ${ad ? `<span class="badge ok">✓ ${orientationLabel(ad.orientation)}</span>` : '<span class="badge warn">Needed</span>'}</div>`;
  if (uploading[slot]) {
    return `<div class="slot">${head}<div class="dropzone" aria-busy="true"><div><div class="spinner"></div>Uploading…</div></div></div>`;
  }
  if (!ad) {
    return `<div class="slot">${head}
      <label class="dropzone" data-drop="${slot}">
        <input type="file" accept="image/*" data-file="${slot}">
        <div><div class="dz-icon" aria-hidden="true">⬆️</div><b>Choose an image for Ad ${slot}</b>
        <div class="muted small">or drag and drop it here · JPG, PNG, WebP</div></div>
      </label></div>`;
  }
  return `<div class="slot">${head}
    ${adFrame(ad, { alt: `Ad ${slot}` })}
    <div class="meta-row"><span>${ad.width}×${ad.height}</span>${ad.uploadedBy ? `<span>· uploaded by ${esc(ad.uploadedBy)}</span>` : ''}</div>
    <div class="btn-row">
      <label class="btn ghost sm file-btn">Replace<input type="file" accept="image/*" data-file="${slot}"></label>
      <button type="button" class="btn danger ghost sm" data-remove="${slot}">Remove</button>
    </div></div>`;
}

function renderUpload() {
  if (!state.team) {
    return renderMessage('🧩', "You're not on a team yet", 'Ask your teacher to add you to a project team so you can upload your ads.');
  }
  const count = (state.team.ads.A ? 1 : 0) + (state.team.ads.B ? 1 : 0);
  app.innerHTML = `<div class="wrap">
    <div class="card">
      <div class="card-head">
        <div style="max-width:620px"><h1>Upload your team's two ads</h1>
          <p class="muted" style="margin:0">Anyone on <b>${esc(state.team.name)}</b> can upload or replace these until your teacher closes uploads.
          Square, portrait, and landscape images all work.</p></div>
        <span class="badge ${count === 2 ? 'ok' : 'warn'}">${count === 2 ? '✓ Both ads uploaded' : `${count} of 2 uploaded`}</span>
      </div>
      <div class="slots">${slotHtml('A')}${slotHtml('B')}</div>
      <div class="notice ${count === 2 ? 'ok' : ''}" style="margin-top:18px">
        ${count === 2
          ? "<b>You're all set!</b> When your teacher starts the review round, this page will switch to rating other teams' ads automatically. No need to refresh. You can still replace an ad until then."
          : `<b>Next:</b> upload ${count === 0 ? 'both ads' : 'your second ad'}. Then wait for your teacher to start the review round. This page will switch to rating other teams' ads automatically.`}
      </div>
    </div>
    <p class="muted small" style="text-align:center;margin-top:14px">Teammates: ${state.team.members.map(esc).join(', ')}</p>
  </div>`;

  $$('input[data-file]', app).forEach((input) => {
    input.onchange = () => input.files[0] && handleFile(input.dataset.file, input.files[0]);
  });
  $$('[data-drop]', app).forEach((zone) => {
    zone.ondragover = (e) => { e.preventDefault(); zone.classList.add('over'); };
    zone.ondragleave = () => zone.classList.remove('over');
    zone.ondrop = (e) => {
      e.preventDefault();
      zone.classList.remove('over');
      const file = e.dataTransfer.files[0];
      if (file) handleFile(zone.dataset.drop, file);
    };
  });
  $$('[data-remove]', app).forEach((btn) => {
    btn.onclick = async () => {
      const slot = btn.dataset.remove;
      if (!confirm(`Remove Ad ${slot}? Your teammates will see it disappear too.`)) return;
      try {
        const r = await api('DELETE', `/api/me/ads/${slot}`);
        state.team.ads = r.ads;
        renderUpload();
      } catch (e) {
        toast(e.message, 'error');
      }
    };
  });
}

async function handleFile(slot, file) {
  uploading[slot] = true;
  renderUpload();
  try {
    const img = await prepareImage(file);
    const r = await api('POST', `/api/me/ads/${slot}?w=${img.width}&h=${img.height}`, undefined, { blob: img.blob });
    state.team.ads = r.ads;
    toast(`Ad ${slot} uploaded`, 'ok');
  } catch (e) {
    toast(e.message, 'error');
    if (e.status === 409) await refresh();
  } finally {
    uploading[slot] = false;
    if (state.class.phase === 'upload') renderUpload();
  }
}

// ---------------------------------------------------------------- review

async function loadQueue() {
  try {
    queue = (await api('GET', '/api/me/reviews')).queue;
  } catch (e) {
    queue = [];
    toast(e.message, 'error');
  }
  for (const item of queue) {
    if (!drafts[item.teamId]) {
      drafts[item.teamId] = item.review ? { ...item.review } : { chosenAdId: null, targetCustomer: '', rating: null };
    }
  }
  const firstOpen = queue.findIndex((i) => !i.review);
  if (current >= queue.length || current < 0) current = 0;
  if (!showQueueWhenDone && firstOpen >= 0 && queue[current]?.review) current = firstOpen;
}

const doneCount = () => queue.filter((i) => i.review).length;

function renderReview() {
  if (!queue.length) {
    return renderMessage('⏳', 'Nothing to review yet', "No other team has both ads uploaded yet. This page will update when there's something to look at.");
  }
  if (doneCount() === queue.length && !showQueueWhenDone) return renderDone();

  const item = queue[current];
  const draft = drafts[item.teamId];
  const total = queue.length;
  const done = doneCount();
  const bothLandscape = item.ads.every((a) => a && a.orientation === 'landscape');
  const remainingAfter = queue.filter((i, idx) => !i.review && idx !== current).length;

  app.innerHTML = `<div class="wrap">
    <div class="review-top">
      <h1 style="margin:0">Campaign ${current + 1} <span class="muted" style="font-weight:600">of ${total}</span></h1>
      <div class="progress" aria-label="${done} of ${total} reviewed"><span style="width:${(done / total) * 100}%"></span></div>
      <span class="small muted nowrap">${done}/${total} done</span>
    </div>
    <div class="chips" aria-label="Jump to a campaign">
      ${queue.map((q, i) => `<button type="button" class="chip ${q.review ? 'done' : ''} ${i === current ? 'current' : ''}" data-goto="${i}"
          aria-label="Campaign ${i + 1}${q.review ? ', done' : ''}" ${i === current ? 'aria-current="true"' : ''}>${q.review ? '✓' : ''}${i + 1}</button>`).join('')}
    </div>

    <form class="card" id="review-form" style="margin-top:14px" novalidate>
      <div class="q-title"><span class="q-num">1</span><span>Which ad is better?
        <span class="hint" style="display:block">Tap an ad to pick it. Use ⤢ to see it full size.</span></span></div>
      <div class="compare ${bothLandscape ? 'stack' : ''}" role="radiogroup" aria-label="Pick the better ad">
        ${item.ads.map((ad, i) => {
          const sel = draft.chosenAdId === ad.id;
          return `<div class="ad-option ${sel ? 'selected' : ''}" role="radio" aria-checked="${sel}" aria-label="Ad ${i + 1}" tabindex="0" data-pick="${esc(ad.id)}">
            <div class="ad-stage" style="--ar:${(ad.width / ad.height).toFixed(4)}"><img src="${esc(ad.url)}" alt="Ad ${i + 1}" decoding="async">
              <button type="button" class="zoom-btn" data-zoom="${esc(ad.url)}" aria-label="Enlarge Ad ${i + 1}">⤢</button></div>
            <div class="opt-foot"><span class="opt-name">Ad ${i + 1}</span><span class="pick-pill">${sel ? '✓ Picked' : 'Pick this one'}</span></div>
          </div>`;
        }).join('')}
      </div>

      <div class="q-block">
        <label class="q-title" for="tc"><span class="q-num">2</span><span>${esc(state.class.qTarget)}</span></label>
        <textarea id="tc" maxlength="500" placeholder="Describe them: age, lifestyle, what they care about…">${esc(draft.targetCustomer)}</textarea>
      </div>

      <div class="q-block">
        <div class="q-title" id="rating-label"><span class="q-num">3</span><span>${esc(state.class.qRating)}</span></div>
        <div class="rating-row" role="radiogroup" aria-labelledby="rating-label">
          ${Array.from({ length: 10 }, (_, i) => i + 1).map((n) => `<button type="button" class="rating-btn ${draft.rating === n ? 'on' : ''}" role="radio" aria-checked="${draft.rating === n}" data-rate="${n}">${n}</button>`).join('')}
        </div>
        <div class="rating-ends"><span>1 · Not effective</span><span>10 · Extremely effective</span></div>
      </div>

      <div class="error-text" id="review-err" role="alert"></div>
      <div class="btn-row end" style="margin-top:8px">
        ${current > 0 ? '<button type="button" class="btn ghost" data-prev>← Previous</button>' : ''}
        <button class="btn primary lg" type="submit">${remainingAfter === 0 ? 'Submit ✓' : 'Save & next →'}</button>
      </div>
    </form>
  </div>`;

  const form = $('#review-form');
  const pick = (el) => {
    draft.chosenAdId = el.dataset.pick;
    $$('.ad-option', form).forEach((o) => {
      const on = o === el;
      o.classList.toggle('selected', on);
      o.setAttribute('aria-checked', on);
      $('.pick-pill', o).textContent = on ? '✓ Picked' : 'Pick this one';
    });
  };
  $$('.ad-option', form).forEach((el) => {
    el.onclick = () => pick(el);
    el.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(el); }
    };
  });
  $$('.rating-btn', form).forEach((b) => {
    b.onclick = () => {
      draft.rating = Number(b.dataset.rate);
      $$('.rating-btn', form).forEach((x) => {
        x.classList.toggle('on', x === b);
        x.setAttribute('aria-checked', x === b);
      });
    };
  });
  $('#tc').oninput = (e) => { draft.targetCustomer = e.target.value; };
  $$('[data-goto]').forEach((b) => {
    b.onclick = () => { current = Number(b.dataset.goto); renderReview(); window.scrollTo({ top: 0 }); };
  });
  const prevBtn = $('[data-prev]', form);
  if (prevBtn) prevBtn.onclick = () => { current -= 1; renderReview(); window.scrollTo({ top: 0 }); };

  form.onsubmit = async (e) => {
    e.preventDefault();
    const err = $('#review-err');
    err.textContent = '';
    if (!draft.chosenAdId) { err.textContent = 'Pick the ad you think is better.'; return; }
    if (draft.targetCustomer.trim().length < 2) { err.textContent = 'Describe who you think the target customer is.'; $('#tc').focus(); return; }
    if (!draft.rating) { err.textContent = 'Choose a rating from 1 to 10.'; return; }
    const btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      const r = await api('POST', '/api/me/reviews', {
        teamId: item.teamId,
        chosenAdId: draft.chosenAdId,
        targetCustomer: draft.targetCustomer,
        rating: draft.rating,
      });
      item.review = { ...draft };
      if (r.released) {
        state = await api('GET', '/api/me/state');
        return render();
      }
      const nextOpen = queue.findIndex((q, idx) => !q.review && idx > current);
      const anyOpen = queue.findIndex((q) => !q.review);
      if (nextOpen >= 0) current = nextOpen;
      else if (anyOpen >= 0) current = anyOpen;
      else showQueueWhenDone = false;
      renderReview();
      window.scrollTo({ top: 0 });
    } catch (ex) {
      err.textContent = ex.message;
      btn.disabled = false;
      if (ex.status === 409) {
        await loadQueue();
        renderReview();
        toast(ex.message, 'error');
      }
    }
  };
}

function classProgressHtml() {
  const p = state.progress || { classActive: 0, classComplete: 0 };
  const pct = p.classActive ? (p.classComplete / p.classActive) * 100 : 0;
  return `<div class="progress ok" style="margin:18px auto 8px;max-width:360px"><span style="width:${pct}%"></span></div>
    <p class="small muted">${p.classComplete} of ${p.classActive} classmates finished</p>`;
}

function updateClassProgress() {
  const el = $('#class-progress');
  if (el) el.innerHTML = classProgressHtml();
}

function renderDone() {
  app.innerHTML = `<div class="wrap narrow"><div class="card status-card">
    <div class="big-icon" style="background:var(--ok-soft)">🎉</div>
    <h1>You reviewed every campaign!</h1>
    <p class="muted">Your team's feedback will appear here automatically once everyone finishes.</p>
    <div id="class-progress">${classProgressHtml()}</div>
    <button class="btn ghost" id="again">Look over my answers</button>
  </div></div>`;
  $('#again').onclick = () => {
    showQueueWhenDone = true;
    current = 0;
    renderReview();
  };
}

// ---------------------------------------------------------------- results

function voteCard(t, slot) {
  const ad = t.ads[slot];
  const isWinner = t.winner === slot;
  return `<div class="vote-card ${isWinner ? 'winner' : ''}">
    ${ad ? adFrame({ ...ad }, { alt: `Ad ${slot}`, maxH: '42vh' }) : '<div class="thumb empty">Removed</div>'}
    <div class="slot-head" style="margin-top:12px"><span class="slot-label">Ad ${slot}</span>
      ${isWinner ? '<span class="badge gold">★ Class favorite</span>' : ''}</div>
    <div class="vote-bar"><span style="width:${t.votePct[slot]}%"></span></div>
    <div class="small"><b>${t.votes[slot]} vote${t.votes[slot] === 1 ? '' : 's'}</b> (${t.votePct[slot]}%)
      ${t.avgRatingWhenChosen[slot] !== null ? `<span class="muted">· rated ${t.avgRatingWhenChosen[slot]}/10 by those who picked it</span>` : ''}</div>
  </div>`;
}

function rankingsHtml(rankings, myTeamId) {
  if (!rankings || !rankings.length) return '';
  return `<div class="card"><div class="card-head"><h2>Class rankings</h2><span class="muted small">by average effectiveness rating</span></div>
    <ol class="rank-list">${rankings.map((r) => `<li class="rank-item ${r.teamId === myTeamId ? 'me' : ''}">
      <span class="rank-num">${medal(r.rank)}</span>${thumb(r.favoriteAd, `${r.teamName} favorite ad`, '')}
      <div><b>${esc(r.teamName)}</b>${r.teamId === myTeamId ? ' <span class="badge accent">Your team</span>' : ''}
        <div class="small muted">${r.reviewCount} review${r.reviewCount === 1 ? '' : 's'}</div></div>
      <div class="rank-score">${r.avgRating.toFixed(1)}<small>avg / 10</small></div></li>`).join('')}</ol></div>`;
}

async function renderResults() {
  let data;
  try {
    data = await api('GET', '/api/me/results');
  } catch (e) {
    return renderMessage('⚠️', "Couldn't load results", e.message);
  }
  const t = data.team;
  const rankings = rankingsHtml(data.rankings, t?.teamId);
  if (!t) {
    app.innerHTML = `<div class="wrap">${rankings || ''}</div>`;
    if (!rankings) renderMessage('📊', 'Results are in', "You weren't on a team for this activity, so there's no team feedback to show.");
    return;
  }
  if (!t.reviewCount) {
    app.innerHTML = `<div class="wrap"><div class="card status-card"><div class="big-icon">📭</div>
      <h1>No feedback for ${esc(t.teamName)}</h1><p class="muted">Your team's ads weren't reviewed. (Both ads need to be uploaded before reviewing starts.)</p></div>${rankings}</div>`;
    return;
  }
  const fav = t.winner === 'tie' ? 'Tie' : `Ad ${t.winner}`;
  const favSub = t.winner === 'tie' ? `${t.votes.A} – ${t.votes.B}` : `picked by ${t.votePct[t.winner]}%`;
  app.innerHTML = `<div class="wrap">
    <h1>Feedback for ${esc(t.teamName)}</h1>
    <p class="muted">Here's what ${t.reviewCount} classmate${t.reviewCount === 1 ? '' : 's'} thought. Responses are anonymous.</p>
    <div class="stat-grid">
      <div class="stat"><div class="label">Avg. effectiveness</div><div class="value">${t.avgRating.toFixed(1)}<small> / 10</small></div><div class="sub">for a profit-focused campaign</div></div>
      <div class="stat"><div class="label">Class favorite</div><div class="value">${fav}</div><div class="sub">${favSub}</div></div>
      <div class="stat"><div class="label">Reviews</div><div class="value">${t.reviewCount}</div><div class="sub">from classmates on other teams</div></div>
    </div>

    <div class="card" style="margin-top:18px"><h2>Which ad won?</h2>
      ${t.winner === 'tie' ? '<p class="muted">It\'s a tie! Your classmates were evenly split.</p>' : ''}
      <div class="two-col" style="margin-top:12px">${voteCard(t, 'A')}${voteCard(t, 'B')}</div></div>

    <div class="card"><div class="card-head"><h2>Effectiveness ratings</h2><span class="muted small">How many classmates gave each score</span></div>
      ${histogram(t.distribution)}</div>

    <div class="card"><h2>Who classmates think your target customer is</h2>
      <div class="quotes" style="margin-top:12px">${t.responses.map((r) => `<div class="quote"><p>“${esc(r.targetCustomer)}”</p>
        <div class="tags"><span class="badge">Picked Ad ${r.choice}</span><span class="badge accent">Rated ${r.rating}/10</span></div></div>`).join('')}</div></div>
    ${rankings}
  </div>`;
}

boot();
