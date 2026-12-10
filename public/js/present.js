import { api, esc, $, medal, poll, enableZoom } from './common.js';

const app = $('#app');
const classId = Number(new URLSearchParams(location.search).get('class'));
let data = null;
let revealed = 0; // how many rows are revealed, counting up from last place
let lastRevealedId = null;

enableZoom(app);

async function load() {
  data = await api('GET', `/api/teacher/classes/${classId}/results`);
}

function render() {
  const c = data.class;
  const rows = data.rankings;
  const total = rows.length;
  revealed = Math.min(revealed, total);
  app.innerHTML = `<div class="stage">
    <div class="p-head">
      <div>
        <div class="eyebrow">Ad Face-Off · ${esc(c.name)}</div>
        <h1>Class Rankings</h1>
        <p class="p-sub">Average rating for: “${esc(c.qRating)}”</p>
      </div>
      <div>
        <div class="controls">
          <button class="btn primary" id="next" ${revealed >= total ? 'disabled' : ''}>Reveal next ▶</button>
          <button class="btn" id="all">Show all</button>
          <button class="btn" id="hide">Hide all</button>
          <button class="btn" id="fs">Full screen</button>
        </div>
        <div class="keys">Space / → reveal · ← hide one · A show all · F full screen</div>
      </div>
    </div>
    ${total
      ? `<ol class="board">${rows.map((r, i) => {
          const isRevealed = i >= total - revealed;
          const fav = r.winner === 'tie' ? 'Votes tied' : `Ad ${r.winner} preferred ${r.votes[r.winner]}–${r.votes[r.winner === 'A' ? 'B' : 'A']}`;
          return `<li class="prow ${isRevealed ? '' : 'hidden-row'} ${isRevealed && r.rank === 1 ? 'top' : ''} ${r.teamId === lastRevealedId ? 'just-revealed' : ''}">
            <div class="prank">${medal(r.rank)}</div>
            <div class="pthumb">${r.favoriteAd ? `<img src="${esc(r.favoriteAd.url)}" alt="">` : ''}</div>
            <div><div class="pname">${esc(r.teamName)}</div>
              <div class="pmeta">${r.reviewCount} reviews · ${fav}</div>
              <div class="pbar"><span style="width:${(r.avgRatingExact / 10) * 100}%"></span></div></div>
            <div class="pscore">${r.avgRatingExact.toFixed(2)}<small>avg / 10</small></div>
          </li>`;
        }).join('')}</ol>
        ${data.unrankedTeams.length ? `<p class="p-foot">Not ranked (no reviews): ${data.unrankedTeams.map(esc).join(', ')}</p>` : ''}`
      : '<div class="p-empty">No reviews yet. Rankings will appear here as students submit their ratings.</div>'}
  </div>`;
  lastRevealedId = null;
  $('#next').onclick = next;
  $('#all').onclick = () => { revealed = total; render(); };
  $('#hide').onclick = () => { revealed = 0; render(); };
  $('#fs').onclick = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.());
}

function next() {
  const total = data.rankings.length;
  if (revealed >= total) return;
  revealed += 1;
  lastRevealedId = data.rankings[total - revealed].teamId;
  render();
}

document.addEventListener('keydown', (e) => {
  if (!data) return;
  if (e.key === ' ' || e.key === 'ArrowRight') { e.preventDefault(); next(); }
  else if (e.key === 'ArrowLeft') { revealed = Math.max(0, revealed - 1); render(); }
  else if (e.key.toLowerCase() === 'a') { revealed = data.rankings.length; render(); }
  else if (e.key.toLowerCase() === 'f') $('#fs').click();
});

async function start() {
  if (!classId) {
    app.innerHTML = '<div class="stage"><div class="p-empty">Open this page from a class in the teacher panel.</div></div>';
    return;
  }
  try {
    await load();
  } catch (e) {
    app.innerHTML = `<div class="stage"><div class="p-empty">${esc(e.message)}<br><br><a href="/teacher" style="color:#8aa0ff">Go to teacher login</a></div></div>`;
    return;
  }
  render();
  // Keep scores current while the screen is up, without changing what's revealed.
  poll(async () => {
    await load();
    render();
  }, 8000);
}

start();
