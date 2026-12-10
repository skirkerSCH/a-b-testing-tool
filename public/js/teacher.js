import {
  api, esc, $, $$, toast, prepareImage, thumb, enableZoom, histogram, medal, orientationLabel, poll, timeAgo,
} from './common.js';

const app = $('#app');
const who = $('#who');
const dlg = $('#dlg');

const PHASES = [
  { key: 'setup', title: 'Set up', desc: 'Build roster & teams. Students can join and wait.' },
  { key: 'upload', title: 'Uploads open', desc: 'Teams upload Ad A and Ad B.' },
  { key: 'review', title: 'Reviewing', desc: "Students pick & rate other teams' ads." },
  { key: 'results', title: 'Results', desc: 'Teams see feedback on their ads.' },
];
const PHASE_LABEL = { setup: 'Setting up', upload: 'Uploads open', review: 'Reviewing', results: 'Results out' };
const PHASE_BADGE = { setup: '', upload: 'accent', review: 'warn', results: 'ok' };
const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'roster', label: 'Roster & teams' },
  { key: 'ads', label: 'Ads' },
  { key: 'results', label: 'Results & insights' },
  { key: 'settings', label: 'Settings' },
];

let route = { classId: null, tab: 'overview' };
let data = null; // class dashboard payload
let results = null; // results payload
let busy = 0; // uploads etc. in flight — pause auto-refresh
let importReport = null;

enableZoom(document);

// ---------------------------------------------------------------- utilities

function parseHash() {
  const m = location.hash.match(/^#\/class\/(\d+)(?:\/(\w+))?/);
  return m ? { classId: Number(m[1]), tab: m[2] || 'overview' } : { classId: null, tab: 'overview' };
}

function openDialog({ title, html = '', okText = 'Save', okClass = 'primary', cancelText = 'Cancel' }) {
  $('#dlg-body').innerHTML = `<h2>${esc(title)}</h2>${html}`;
  $('#dlg-foot').innerHTML = `${cancelText ? `<button value="cancel" formnovalidate class="btn ghost">${esc(cancelText)}</button>` : ''}
    <button value="ok" class="btn ${okClass}">${esc(okText)}</button>`;
  dlg.returnValue = '';
  dlg.showModal();
  const first = $('input, textarea, select', $('#dlg-body'));
  if (first) first.focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => {
      if (dlg.returnValue !== 'ok') return resolve(null);
      resolve(Object.fromEntries(new FormData($('#dlg-form'))));
    }, { once: true });
  });
}

const confirmDialog = (title, message, okText = 'Continue', okClass = 'primary') =>
  openDialog({ title, html: `<p class="muted">${message}</p>`, okText, okClass }).then((r) => r !== null);

function isTyping() {
  const el = document.activeElement;
  return el && app.contains(el) && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName);
}

async function run(fn, okMsg) {
  try {
    const out = await fn();
    if (okMsg) toast(okMsg, 'ok');
    return out;
  } catch (e) {
    if (e.status === 401) return start();
    toast(e.message, 'error');
    return undefined;
  }
}

const studentName = (s) => `${s.firstName} ${s.lastInitial}${s.lastInitial ? '.' : ''}`;
const teamName = (id) => data.teams.find((t) => t.id === id)?.name || '';
const isOnline = (s) => s.lastSeenAt && Date.now() - new Date(s.lastSeenAt).getTime() < 90_000;

// ---------------------------------------------------------------- start / login

async function start() {
  let me;
  try {
    me = await api('GET', '/api/teacher/me');
  } catch (e) {
    app.innerHTML = `<div class="wrap"><div class="notice danger">${esc(e.message)}</div></div>`;
    return;
  }
  if (!me.authed) return renderLogin(me.configured);
  who.innerHTML = '<button class="btn ghost sm" id="logout">Log out</button>';
  $('#logout').onclick = async () => {
    await api('POST', '/api/teacher/logout').catch(() => {});
    location.href = '/teacher';
  };
  await navigate();
}

function renderLogin(configured) {
  who.innerHTML = '';
  app.innerHTML = `<div class="center-screen"><form class="card join-card" id="login-form">
      <div class="hero-emoji" aria-hidden="true">🧑‍🏫</div>
      <h1>Teacher login</h1>
      <p class="muted">Use the admin password set for this app.</p>
      ${configured ? '' : '<div class="notice warn" style="margin-bottom:14px">No ADMIN_PASSWORD is set on the server yet. Add it in your Render dashboard under Environment.</div>'}
      <div class="field"><label for="pw">Password</label><input id="pw" type="password" autocomplete="current-password" required></div>
      <button class="btn primary lg block" type="submit">Log in</button>
      <div class="error-text" id="login-err" role="alert"></div>
    </form></div>`;
  $('#pw').focus();
  $('#login-form').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('POST', '/api/teacher/login', { password: $('#pw').value });
      start();
    } catch (err) {
      $('#login-err').textContent = err.message;
    }
  };
}

async function navigate() {
  route = parseHash();
  if (!route.classId) return renderClasses();
  return renderClass({ fresh: true });
}

window.addEventListener('hashchange', () => navigate());

// ---------------------------------------------------------------- classes list

async function renderClasses() {
  const res = await run(() => api('GET', '/api/teacher/classes'));
  if (!res) return;
  app.innerHTML = `<div class="wrap">
    <div class="section-title" style="margin-top:4px"><h1>Your classes</h1></div>
    <form class="card" id="new-class" style="display:flex;gap:12px;align-items:flex-end;flex-wrap:wrap">
      <div style="flex:1;min-width:220px"><label for="nc">Create a class</label>
        <input id="nc" name="name" type="text" placeholder="e.g. Period 3 Marketing" maxlength="80" required></div>
      <button class="btn primary" type="submit">Create class</button>
    </form>
    ${res.classes.length ? `<div class="class-grid" style="margin-top:18px">${res.classes.map((c) => `
      <a class="card class-card" href="#/class/${c.id}">
        <div style="display:flex;justify-content:space-between;gap:8px;align-items:flex-start">
          <h2 style="margin:0">${esc(c.name)}</h2><span class="badge ${PHASE_BADGE[c.phase]}">${PHASE_LABEL[c.phase]}</span></div>
        <div class="muted small">${c.studentCount} students · ${c.teamCount} teams · ${c.joinedCount} joined</div>
        <div class="small">Join code <span class="join-code">${esc(c.joinCode)}</span></div>
      </a>`).join('')}</div>`
      : '<div class="empty-state"><div class="big">🗂️</div>No classes yet. Create one above, then add your roster.</div>'}
  </div>`;
}

// ---------------------------------------------------------------- class view

async function loadClass() {
  data = await api('GET', `/api/teacher/classes/${route.classId}`);
  if (route.tab === 'results') results = await api('GET', `/api/teacher/classes/${route.classId}/results`);
}

async function renderClass({ fresh = false } = {}) {
  try {
    await loadClass();
  } catch (e) {
    if (e.status === 401) return start();
    app.innerHTML = `<div class="wrap"><a href="#/" class="small">← All classes</a><div class="notice danger" style="margin-top:14px">${esc(e.message)}</div></div>`;
    return;
  }
  const c = data.class;
  const scroll = window.scrollY;
  const detailsState = new Map($$('details[data-key]', app).map((d) => [d.dataset.key, d.open]));
  app.innerHTML = `<div class="wrap">
    <a href="#/" class="small">← All classes</a>
    <div class="class-header" style="margin-top:8px">
      <div><h1 style="margin-bottom:2px">${esc(c.name)}</h1>
        <div class="muted small">${data.summary.studentCount} students · ${data.summary.teamCount} teams</div></div>
      <div class="btn-row">
        <a class="btn ghost" href="/?join=${encodeURIComponent(c.joinCode)}" target="_blank" rel="noopener">Student intro ↗</a>
        <a class="btn ghost" href="/present?class=${c.id}" target="_blank" rel="noopener">Present rankings ↗</a>
        <div class="code-box"><div><div class="lbl">Join code</div><div class="join-code">${esc(c.joinCode)}</div></div>
          <button type="button" class="btn sm" data-action="copy-link">Copy join link</button></div>
      </div>
    </div>
    <div class="stepper">${PHASES.map((p, i) => {
      const idx = PHASES.findIndex((x) => x.key === c.phase);
      const cls = i === idx ? 'current' : i < idx ? 'past' : '';
      return `<button type="button" class="step ${cls}" data-phase="${p.key}" ${i === idx ? 'aria-current="step"' : ''}>
        <span class="n">${i < idx ? '✓ ' : ''}Step ${i + 1}</span><span class="t">${p.title}</span><span class="d">${p.desc}</span></button>`;
    }).join('')}</div>
    <nav class="tabs">${TABS.map((t) => `<button type="button" class="tab ${route.tab === t.key ? 'on' : ''}" data-tab="${t.key}">${t.label}</button>`).join('')}</nav>
    <div id="tab-body">${tabHtml()}</div>
  </div>`;
  if (!fresh) {
    // Keep expanded/collapsed sections as the teacher left them across live refreshes.
    $$('details[data-key]', app).forEach((d) => {
      if (detailsState.has(d.dataset.key)) d.open = detailsState.get(d.dataset.key);
    });
    window.scrollTo(0, scroll);
  }
}

function tabHtml() {
  switch (route.tab) {
    case 'roster': return rosterHtml();
    case 'ads': return adsHtml();
    case 'results': return resultsHtml();
    case 'settings': return settingsHtml();
    default: return overviewHtml();
  }
}

// ---------------------------------------------------------------- overview

function nextStepNotice() {
  const c = data.class;
  const s = data.summary;
  switch (c.phase) {
    case 'setup':
      return `<div class="notice"><b>Next:</b> add students and teams under <a href="#/class/${c.id}/roster">Roster &amp; teams</a>, then share the join code.
        Students can join now and will wait until you open uploads.
        Tip: project the <a href="/?join=${encodeURIComponent(c.joinCode)}" target="_blank" rel="noopener">student intro</a> to explain the activity (it shows your join code on the last slide).
        <div class="btn-row" style="margin-top:10px"><button class="btn primary sm" data-phase="upload">Open uploads →</button></div></div>`;
    case 'upload':
      return `<div class="notice"><b>${s.readyTeamCount} of ${s.teamCount}</b> teams have uploaded both ads.
        When teams are ready, start reviewing (uploads close at that point).
        <div class="btn-row" style="margin-top:10px"><button class="btn primary sm" data-phase="review">Start reviewing →</button></div></div>`;
    case 'review':
      return `<div class="notice ${c.autoRelease ? '' : 'warn'}"><b>${s.completeCount} of ${s.activeCount}</b> active students have finished reviewing.
        ${c.autoRelease
          ? 'Results will release to teams automatically when every active student finishes.'
          : 'Auto-release is off, so results stay hidden until you release them.'}
        Mark students who left as absent so they don't hold things up.
        <div class="btn-row" style="margin-top:10px"><button class="btn primary sm" data-phase="results">Release results now</button></div></div>`;
    case 'results':
      return `<div class="notice ok">Results are out. Each team can see its own feedback.
        Rankings are <b>${c.rankingsShared ? 'visible' : 'hidden'}</b> on student screens.
        <div class="btn-row" style="margin-top:10px">
          <a class="btn primary sm" href="/present?class=${c.id}" target="_blank" rel="noopener">Present rankings ↗</a>
          <button class="btn ghost sm" data-action="toggle-share">${c.rankingsShared ? 'Hide rankings from students' : 'Show rankings to students'}</button></div></div>`;
    default:
      return '';
  }
}

function overviewHtml() {
  const s = data.summary;
  const phase = data.class.phase;
  const reviewing = phase === 'review' || phase === 'results';
  const rows = data.students.map((st) => {
    let status;
    if (!st.joinedAt) status = '<span class="badge">Not joined</span>';
    else if (st.absent) status = '<span class="badge warn">Absent</span>';
    else if (reviewing && st.done >= st.required) status = '<span class="badge ok">✓ Finished</span>';
    else status = `<span class="small"><span class="dot ${isOnline(st) ? 'on' : ''}"></span>${isOnline(st) ? 'Online' : 'Joined'}</span>`;
    const pct = st.required ? (st.done / st.required) * 100 : 100;
    return `<tr>
      <td><b>${esc(studentName(st))}</b><div class="tiny muted">${esc(st.email)}</div></td>
      <td>${st.teamId ? esc(teamName(st.teamId)) : '<span class="muted">—</span>'}</td>
      <td>${status}</td>
      <td class="nowrap">${reviewing ? `<span class="progress thin ${st.done >= st.required ? 'ok' : ''}"><span style="width:${pct}%"></span></span>${st.done}/${st.required}` : '<span class="muted">—</span>'}</td>
      <td class="small muted nowrap">${st.lastSeenAt ? timeAgo(st.lastSeenAt) : ''}</td>
      <td>${st.joinedAt ? `<button class="btn ghost sm" data-action="absent" data-id="${st.id}" data-val="${!st.absent}">${st.absent ? 'Mark present' : 'Mark absent'}</button>` : ''}</td>
    </tr>`;
  }).join('');
  return `${nextStepNotice()}
    <div class="stat-grid" style="margin-top:18px">
      <div class="stat"><div class="label">Joined</div><div class="value">${s.joinedCount}<small> / ${s.studentCount}</small></div><div class="sub">students on roster</div></div>
      <div class="stat"><div class="label">Teams ready</div><div class="value">${s.readyTeamCount}<small> / ${s.teamCount}</small></div><div class="sub">have both ads uploaded</div></div>
      <div class="stat"><div class="label">Finished reviewing</div><div class="value">${s.completeCount}<small> / ${s.activeCount}</small></div><div class="sub">active students (joined, not absent)</div></div>
      <div class="stat"><div class="label">Reviews in</div><div class="value">${s.reviewTotal}</div><div class="sub">picks + ratings submitted</div></div>
    </div>
    <div class="section-title"><h2>Student progress</h2><span class="muted small">Updates every few seconds</span></div>
    ${data.students.length
      ? `<div class="table-wrap"><table><thead><tr><th>Student</th><th>Team</th><th>Status</th><th>Reviews</th><th>Last seen</th><th></th></tr></thead><tbody>${rows}</tbody></table></div>`
      : `<div class="empty-state"><div class="big">🧑‍🎓</div>No students yet. Add them under <a href="#/class/${data.class.id}/roster">Roster &amp; teams</a>.</div>`}`;
}

// ---------------------------------------------------------------- roster

function teamOptions(selected) {
  return `<option value="">No team</option>${data.teams.map((t) => `<option value="${t.id}" ${t.id === selected ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}`;
}

function rosterHtml() {
  const report = importReport
    ? `<div class="notice ${importReport.errors.length ? 'warn' : 'ok'}" style="margin-top:12px">
        Added ${importReport.added}, updated ${importReport.updated}.
        ${importReport.errors.length ? `<br>Skipped ${importReport.errors.length} row(s):<ul style="margin:6px 0 0;padding-left:18px">${importReport.errors.map((e) => `<li>Line ${e.line}: ${esc(e.message)} <span class="muted">(${esc(e.text)})</span></li>`).join('')}</ul>` : ''}
      </div>`
    : '';
  const students = data.students.map((s) => `<tr>
      <td><b>${esc(s.firstName)}</b> ${esc(s.lastInitial)}${s.lastInitial ? '.' : ''}</td>
      <td class="small">${esc(s.email)}</td>
      <td><select data-team-for="${s.id}" aria-label="Team for ${esc(studentName(s))}">${teamOptions(s.teamId)}</select></td>
      <td>${s.joinedAt ? '<span class="badge ok">Joined</span>' : '<span class="badge">Not yet</span>'}</td>
      <td class="nowrap"><button class="btn ghost sm" data-action="edit-student" data-id="${s.id}">Edit</button>
        <button class="btn danger ghost sm" data-action="del-student" data-id="${s.id}">Remove</button></td>
    </tr>`).join('');
  return `<div class="two-col">
    <div>
      <form class="card" id="import-form">
        <h3>Import from a spreadsheet</h3>
        <p class="muted small">Copy rows from Google Sheets or Excel and paste them here, one student per line. Columns: <b>First name, Last initial, Email</b>.
          A header row is optional. Re-importing an email updates that student. Assign teams afterward in the Students table below.</p>
        <textarea name="text" rows="6" placeholder="Maya, R, mrodriguez@school.org&#10;Jordan, T, jtaylor@school.org&#10;Ava, K, akim@school.org" style="font-family:ui-monospace,Menlo,monospace;font-size:0.85rem" required></textarea>
        <div class="btn-row" style="margin-top:10px"><button class="btn primary" type="submit">Import students</button></div>
        ${report}
      </form>
      <form class="card" id="add-student-form">
        <h3>Add one student</h3>
        <div style="display:grid;grid-template-columns:2fr 1fr;gap:10px">
          <div class="field"><label for="as-first">First name</label><input id="as-first" name="firstName" type="text" maxlength="40" required></div>
          <div class="field"><label for="as-last">Last initial</label><input id="as-last" name="lastInitial" type="text" maxlength="2"></div>
        </div>
        <div class="field"><label for="as-email">Email</label><input id="as-email" name="email" type="email" required></div>
        <div class="field"><label for="as-team">Team</label><select id="as-team" name="teamId">${teamOptions(null)}</select></div>
        <button class="btn primary" type="submit">Add student</button>
      </form>
    </div>
    <div>
      <div class="card">
        <h3>Project teams</h3>
        <form id="add-team-form" style="display:flex;gap:8px;margin:10px 0 14px">
          <input name="name" type="text" placeholder="New team name" maxlength="60" required aria-label="New team name">
          <button class="btn" type="submit">Add</button>
        </form>
        ${data.teams.length ? `<div class="table-wrap"><table><tbody>${data.teams.map((t) => `<tr>
            <td><b>${esc(t.name)}</b><div class="tiny muted">${t.memberCount} member${t.memberCount === 1 ? '' : 's'}: ${data.students.filter((s) => s.teamId === t.id).map((s) => esc(studentName(s))).join(', ') || '—'}</div></td>
            <td class="nowrap" style="text-align:right"><button class="btn ghost sm" data-action="rename-team" data-id="${t.id}">Rename</button>
              <button class="btn danger ghost sm" data-action="del-team" data-id="${t.id}">Delete</button></td></tr>`).join('')}</tbody></table></div>`
          : '<p class="muted small">No teams yet. Add your teams here, then pick each student\'s team in the Students table below.</p>'}
      </div>
    </div>
  </div>
  <div class="section-title"><h2>Students (${data.students.length})</h2><span class="muted small">Pick a team for each student. Changes save right away. Students join with the class code and the email listed here.</span></div>
  ${data.students.length
    ? `<div class="table-wrap"><table><thead><tr><th>Name</th><th>Email</th><th>Team</th><th>Joined</th><th></th></tr></thead><tbody>${students}</tbody></table></div>`
    : '<div class="empty-state"><div class="big">📋</div>Import or add students to build your roster.</div>'}`;
}

// ---------------------------------------------------------------- ads

function adsHtml() {
  if (!data.teams.length) {
    return `<div class="empty-state"><div class="big">🖼️</div>No teams yet. Create teams under <a href="#/class/${data.class.id}/roster">Roster &amp; teams</a>.</div>`;
  }
  const slotHtml = (t, slot) => {
    const ad = t.ads[slot];
    return `<div>
      ${thumb(ad, `${t.name} Ad ${slot}`, `Ad ${slot} not uploaded`)}
      <div class="slot-cap"><span><b>Ad ${slot}</b>${ad ? ` · <span class="muted">${orientationLabel(ad.orientation)} ${ad.width}×${ad.height}</span>` : ''}</span></div>
      ${ad ? `<div class="tiny muted">by ${esc(ad.uploadedBy)} · ${timeAgo(ad.uploadedAt)}</div>` : ''}
      <div class="btn-row" style="margin-top:6px">
        <label class="btn ghost sm file-btn">${ad ? 'Replace' : 'Upload'}<input type="file" accept="image/*" data-upload="${t.id}:${slot}"></label>
        ${ad ? `<button class="btn danger ghost sm" data-action="del-ad" data-id="${t.id}:${slot}">Remove</button>` : ''}
      </div></div>`;
  };
  return `<p class="muted">Teams upload their own ads while uploads are open. You can also upload or replace an ad for any team, at any time.</p>
    <div class="team-grid">${data.teams.map((t) => `<div class="card" style="margin:0">
      <div class="card-head" style="margin-bottom:10px"><h3>${esc(t.name)}</h3>
        ${t.ready ? '<span class="badge ok">✓ Ready</span>' : '<span class="badge warn">Missing ad</span>'}</div>
      <div class="team-ads">${slotHtml(t, 'A')}${slotHtml(t, 'B')}</div></div>`).join('')}</div>`;
}

// ---------------------------------------------------------------- results

function resultsHtml() {
  if (!results) return '<p class="muted">Loading…</p>';
  const id = data.class.id;
  const actions = `<div class="btn-row">
      <a class="btn primary" href="/present?class=${id}" target="_blank" rel="noopener">Present rankings ↗</a>
      <a class="btn ghost" href="/api/teacher/classes/${id}/export/responses.csv" download>Download all responses (CSV)</a>
      <a class="btn ghost" href="/api/teacher/classes/${id}/export/summary.csv" download>Download team summary (CSV)</a></div>`;
  if (!results.rankings.length) {
    return `${actions}<div class="empty-state"><div class="big">📊</div>No reviews yet. Insights show up here live as students submit their picks.</div>`;
  }
  const rankRows = results.rankings.map((r) => `<tr>
      <td class="nowrap" style="font-weight:800;font-size:1.1rem">${medal(r.rank)}</td>
      <td><b>${esc(r.teamName)}</b></td>
      <td><b>${r.avgRatingExact.toFixed(2)}</b> <span class="muted">/ 10</span></td>
      <td>${r.reviewCount}</td>
      <td class="nowrap">A ${r.votes.A} · B ${r.votes.B}</td>
      <td>${r.winner === 'tie' ? '<span class="badge">Tie</span>' : `<span class="badge gold">Ad ${r.winner}</span>`}</td>
    </tr>`).join('');

  const rankOrder = new Map(results.rankings.map((r, i) => [r.teamId, i]));
  const teamCards = results.results.filter((t) => t.reviewCount).sort((a, b) => rankOrder.get(a.teamId) - rankOrder.get(b.teamId)).map((t) => {
    const vote = (slot) => `<div class="vote-card ${t.winner === slot ? 'winner' : ''}">
        ${thumb(t.ads[slot], `${t.teamName} Ad ${slot}`, 'Removed')}
        <div class="slot-head" style="margin-top:8px"><span class="slot-label" style="font-size:1rem">Ad ${slot}</span>
          ${t.winner === slot ? '<span class="badge gold">★ Preferred</span>' : ''}</div>
        <div class="vote-bar"><span style="width:${t.votePct[slot]}%"></span></div>
        <div class="small"><b>${t.votes[slot]}</b> vote${t.votes[slot] === 1 ? '' : 's'} (${t.votePct[slot]}%)
          ${t.avgRatingWhenChosen[slot] !== null ? `<span class="muted">· avg ${t.avgRatingWhenChosen[slot]} when picked</span>` : ''}</div></div>`;
    return `<div class="card">
      <div class="card-head"><h2>${esc(t.teamName)}</h2>
        <div class="btn-row"><span class="badge accent">Avg ${t.avgRating.toFixed(1)} / 10</span><span class="badge">${t.reviewCount} reviews</span></div></div>
      <div class="two-col">
        <div class="team-ads">${vote('A')}${vote('B')}</div>
        <div><h3 class="small muted" style="text-transform:uppercase;letter-spacing:.04em">Effectiveness ratings</h3>${histogram(t.distribution)}</div>
      </div>
      <details class="more" data-key="team-${t.teamId}" open><summary>Target customer guesses &amp; ratings (${t.responses.length})</summary>
        <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Reviewer</th><th>Picked</th><th>Rating</th><th>Who they think the target customer is</th></tr></thead>
        <tbody>${t.responses.map((r) => `<tr><td class="nowrap">${esc(r.reviewer)}</td><td>Ad ${r.choice}</td><td>${r.rating}</td><td>${esc(r.targetCustomer)}</td></tr>`).join('')}</tbody></table></div>
      </details>
    </div>`;
  }).join('');

  const reviewers = results.reviewers.length
    ? `<details class="more card" data-key="reviewers"><summary>Reviewer tendencies: who rates generously vs. harshly</summary>
        <div class="table-wrap" style="margin-top:10px"><table><thead><tr><th>Student</th><th>Reviews</th><th>Avg rating given</th></tr></thead>
        <tbody>${results.reviewers.map((r) => `<tr><td>${esc(r.name)}</td><td>${r.count}</td><td>${r.avgGiven.toFixed(1)}</td></tr>`).join('')}</tbody></table></div></details>`
    : '';

  return `${actions}
    <div class="section-title"><h2>Class rankings</h2><span class="muted small">Ranked by average effectiveness rating (question 3). Updates live.</span></div>
    <div class="table-wrap"><table><thead><tr><th>Rank</th><th>Team</th><th>Avg rating</th><th>Reviews</th><th>Votes</th><th>Preferred</th></tr></thead><tbody>${rankRows}</tbody></table></div>
    ${results.unrankedTeams.length ? `<p class="small muted" style="margin-top:8px">No reviews yet: ${results.unrankedTeams.map(esc).join(', ')}</p>` : ''}
    <div class="section-title"><h2>Team by team</h2><span class="muted small">Reviewer names are visible only to you.</span></div>
    ${teamCards}
    ${reviewers}`;
}

// ---------------------------------------------------------------- settings

function settingsHtml() {
  const c = data.class;
  return `<div class="two-col">
    <div>
      <form class="card" id="class-name-form">
        <h3>Class name</h3>
        <div class="field"><input name="name" type="text" value="${esc(c.name)}" maxlength="80" required aria-label="Class name"></div>
        <button class="btn" type="submit">Save name</button>
      </form>
      <form class="card" id="questions-form">
        <h3>Questions students answer</h3>
        <p class="muted small">Students always start by picking the better ad. Then they answer these two questions for each campaign.</p>
        <div class="field"><label for="q-target">Target customer question</label><textarea id="q-target" name="qTarget" rows="2" maxlength="300" required>${esc(c.qTarget)}</textarea></div>
        <div class="field"><label for="q-rating">1–10 rating question</label><textarea id="q-rating" name="qRating" rows="3" maxlength="300" required>${esc(c.qRating)}</textarea>
          <div class="hint">This rating is what the class rankings are based on.</div></div>
        <button class="btn" type="submit">Save questions</button>
      </form>
    </div>
    <div>
      <div class="card">
        <h3>Results</h3>
        <label class="check" style="margin:12px 0"><input type="checkbox" data-setting="autoRelease" ${c.autoRelease ? 'checked' : ''}>
          <span>Release results automatically when every active student has finished reviewing<span class="hint" style="display:block">Turn off if you want to reveal results yourself.</span></span></label>
        <label class="check"><input type="checkbox" data-setting="rankingsShared" ${c.rankingsShared ? 'checked' : ''}>
          <span>Show class rankings on student screens<span class="hint" style="display:block">Only applies once results are out. You can always present rankings yourself.</span></span></label>
      </div>
      <div class="card">
        <h3>Join code</h3>
        <p class="muted small">Current code: <span class="join-code">${esc(c.joinCode)}</span>. Making a new code stops anyone from joining with the old one. Students already in stay in.</p>
        <button class="btn ghost" data-action="new-code">Generate a new code</button>
      </div>
      <div class="card" style="border-color:#f3c9c4">
        <h3 style="color:var(--danger)">Reset &amp; delete</h3>
        <div class="btn-row" style="flex-direction:column;align-items:stretch">
          <button class="btn danger ghost" data-action="reset" data-what="reviews">Clear all reviews (keep ads)</button>
          <button class="btn danger ghost" data-action="reset" data-what="all">Reset activity (clear ads, reviews &amp; joins; keep roster)</button>
          <button class="btn danger" data-action="del-class">Delete this class</button>
        </div>
      </div>
    </div>
  </div>`;
}

// ---------------------------------------------------------------- actions

async function setPhase(target) {
  const c = data.class;
  if (target === c.phase) return;
  const s = data.summary;
  const order = PHASES.map((p) => p.key);
  const goingBack = order.indexOf(target) < order.indexOf(c.phase);
  let ok = true;
  if (target === 'review') {
    const notReady = data.teams.filter((t) => !t.ready).map((t) => esc(t.name));
    ok = await confirmDialog(
      'Start reviewing?',
      `${goingBack ? 'Results will be hidden again. ' : 'Uploads will close. '}Students will review every other team that has both ads uploaded.
       ${notReady.length ? `<br><br><b>${notReady.length} team(s) will be skipped</b> because they're missing an ad: ${notReady.join(', ')}.` : ''}`,
      'Start reviewing'
    );
  } else if (target === 'results') {
    ok = await confirmDialog('Release results?', `${s.completeCount} of ${s.activeCount} active students have finished. Each team will see the feedback on its ads.`, 'Release results');
  } else if (goingBack) {
    ok = await confirmDialog(`Go back to “${PHASES.find((p) => p.key === target).title}”?`, 'Student screens will switch back. Uploaded ads and submitted reviews are kept.', 'Go back');
  }
  if (!ok) return;
  const res = await run(() => api('PATCH', `/api/teacher/classes/${c.id}`, { phase: target }), `Phase: ${PHASE_LABEL[target]}`);
  if (res) renderClass();
}

app.addEventListener('click', async (e) => {
  const phaseBtn = e.target.closest('[data-phase]');
  if (phaseBtn) return setPhase(phaseBtn.dataset.phase);
  const tabBtn = e.target.closest('[data-tab]');
  if (tabBtn) {
    location.hash = `#/class/${route.classId}/${tabBtn.dataset.tab}`;
    return;
  }
  const btn = e.target.closest('[data-action]');
  if (!btn) return;
  const id = btn.dataset.id;
  const c = data?.class;
  switch (btn.dataset.action) {
    case 'copy-link': {
      const link = `${location.origin}/play?code=${c.joinCode}`;
      try {
        await navigator.clipboard.writeText(link);
        toast('Join link copied', 'ok');
      } catch {
        prompt('Copy this join link:', link);
      }
      break;
    }
    case 'toggle-share':
      if (await run(() => api('PATCH', `/api/teacher/classes/${c.id}`, { rankingsShared: !c.rankingsShared }))) renderClass();
      break;
    case 'absent':
      if (await run(() => api('PATCH', `/api/teacher/students/${id}`, { absent: btn.dataset.val === 'true' }))) renderClass();
      break;
    case 'edit-student': {
      const s = data.students.find((x) => String(x.id) === id);
      const r = await openDialog({
        title: `Edit ${studentName(s)}`,
        html: `<div style="display:grid;grid-template-columns:2fr 1fr;gap:10px;margin-top:12px">
            <div class="field"><label for="es-first">First name</label><input id="es-first" name="firstName" type="text" value="${esc(s.firstName)}" maxlength="40" required></div>
            <div class="field"><label for="es-last">Last initial</label><input id="es-last" name="lastInitial" type="text" value="${esc(s.lastInitial)}" maxlength="2"></div></div>
          <div class="field"><label for="es-email">Email</label><input id="es-email" name="email" type="email" value="${esc(s.email)}" required></div>
          <div class="field"><label for="es-team">Team</label><select id="es-team" name="teamId">${teamOptions(s.teamId)}</select></div>`,
      });
      if (r && (await run(() => api('PATCH', `/api/teacher/students/${id}`, r), 'Student updated'))) renderClass();
      break;
    }
    case 'del-student': {
      const s = data.students.find((x) => String(x.id) === id);
      if (await confirmDialog(`Remove ${studentName(s)}?`, 'Their reviews will be deleted too. This cannot be undone.', 'Remove', 'danger')) {
        if (await run(() => api('DELETE', `/api/teacher/students/${id}`), 'Student removed')) renderClass();
      }
      break;
    }
    case 'rename-team': {
      const t = data.teams.find((x) => String(x.id) === id);
      const r = await openDialog({
        title: 'Rename team',
        html: `<div class="field" style="margin-top:12px"><label for="rt">Team name</label><input id="rt" name="name" type="text" value="${esc(t.name)}" maxlength="60" required></div>`,
      });
      if (r && (await run(() => api('PATCH', `/api/teacher/teams/${id}`, r), 'Team renamed'))) renderClass();
      break;
    }
    case 'del-team': {
      const t = data.teams.find((x) => String(x.id) === id);
      if (await confirmDialog(`Delete ${t.name}?`, "Its ads and the reviews of its ads will be deleted. Members stay on the roster without a team. This cannot be undone.", 'Delete team', 'danger')) {
        if (await run(() => api('DELETE', `/api/teacher/teams/${id}`), 'Team deleted')) renderClass();
      }
      break;
    }
    case 'del-ad': {
      const [teamId, slot] = id.split(':');
      if (await confirmDialog(`Remove Ad ${slot}?`, `This removes ${esc(teamName(Number(teamId)))}'s Ad ${slot}.`, 'Remove', 'danger')) {
        if (await run(() => api('DELETE', `/api/teacher/teams/${teamId}/ads/${slot}`), 'Ad removed')) renderClass();
      }
      break;
    }
    case 'new-code':
      if (await confirmDialog('Generate a new join code?', 'The old code will stop working for new joins.', 'Generate')) {
        if (await run(() => api('POST', `/api/teacher/classes/${c.id}/new-code`), 'New join code ready')) renderClass();
      }
      break;
    case 'reset': {
      const all = btn.dataset.what === 'all';
      const ok = await confirmDialog(
        all ? 'Reset the whole activity?' : 'Clear all reviews?',
        all
          ? 'This deletes every uploaded ad and every review, signs students out of the activity, and returns to Set up. Your roster and teams are kept. This cannot be undone.'
          : 'This deletes every pick and rating and puts the class back in Reviewing. Uploaded ads are kept. This cannot be undone.',
        all ? 'Reset activity' : 'Clear reviews',
        'danger'
      );
      if (ok && (await run(() => api('POST', `/api/teacher/classes/${c.id}/reset`, { what: all ? 'all' : 'reviews' }), 'Done'))) renderClass();
      break;
    }
    case 'del-class': {
      const r = await openDialog({
        title: 'Delete this class?',
        html: `<p class="muted">This permanently deletes <b>${esc(c.name)}</b>: roster, teams, ads, and reviews. Type <b>DELETE</b> to confirm.</p>
          <input name="confirm" type="text" autocomplete="off" required aria-label="Type DELETE to confirm">`,
        okText: 'Delete class',
        okClass: 'danger',
      });
      if (r && r.confirm.trim().toUpperCase() === 'DELETE') {
        if (await run(() => api('DELETE', `/api/teacher/classes/${c.id}`), 'Class deleted')) location.hash = '#/';
      } else if (r) toast('Not deleted: you need to type DELETE.', 'error');
      break;
    }
    default:
  }
});

app.addEventListener('change', async (e) => {
  const el = e.target;
  if (el.matches('[data-team-for]')) {
    if (await run(() => api('PATCH', `/api/teacher/students/${el.dataset.teamFor}`, { teamId: el.value || null }), 'Team updated')) renderClass();
  } else if (el.matches('[data-setting]')) {
    if (await run(() => api('PATCH', `/api/teacher/classes/${route.classId}`, { [el.dataset.setting]: el.checked }), 'Saved')) renderClass();
  } else if (el.matches('[data-upload]') && el.files[0]) {
    const [teamId, slot] = el.dataset.upload.split(':');
    busy += 1;
    el.closest('label').textContent = 'Uploading…';
    try {
      const img = await prepareImage(el.files[0]);
      await api('POST', `/api/teacher/teams/${teamId}/ads/${slot}?w=${img.width}&h=${img.height}`, undefined, { blob: img.blob });
      toast(`Ad ${slot} uploaded`, 'ok');
    } catch (err) {
      toast(err.message, 'error');
    } finally {
      busy -= 1;
      renderClass();
    }
  }
});

app.addEventListener('submit', async (e) => {
  const form = e.target;
  e.preventDefault();
  const fd = Object.fromEntries(new FormData(form));
  const submit = $('button[type=submit]', form);
  if (submit) submit.disabled = true;
  try {
    switch (form.id) {
      case 'new-class': {
        const r = await run(() => api('POST', '/api/teacher/classes', fd));
        if (r) location.hash = `#/class/${r.class.id}/roster`;
        break;
      }
      case 'import-form': {
        const r = await run(() => api('POST', `/api/teacher/classes/${route.classId}/import`, fd));
        if (r) {
          importReport = r;
          await renderClass();
          importReport = null;
        }
        break;
      }
      case 'add-student-form':
        if (await run(() => api('POST', `/api/teacher/classes/${route.classId}/students`, fd), 'Student added')) {
          await renderClass();
          $('#as-first')?.focus();
        }
        break;
      case 'add-team-form':
        if (await run(() => api('POST', `/api/teacher/classes/${route.classId}/teams`, fd), 'Team added')) renderClass();
        break;
      case 'class-name-form':
      case 'questions-form':
        if (await run(() => api('PATCH', `/api/teacher/classes/${route.classId}`, fd), 'Saved')) renderClass();
        break;
      default:
    }
  } finally {
    if (submit && document.contains(submit)) submit.disabled = false;
  }
});

// Live refresh for the screens that show changing data.
poll(async () => {
  if (!route.classId || !data || busy || dlg.open || isTyping()) return;
  if (!['overview', 'ads', 'results'].includes(route.tab)) return;
  await renderClass();
}, 5000);

start();
