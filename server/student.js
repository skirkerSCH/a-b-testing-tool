// Student-facing API: join, state polling, ad uploads, reviews, results.
import express from 'express';
import { q } from './db.js';
import {
  HttpError, STUDENT_COOKIE, sign, setCookie, clearCookie, getStudentToken,
} from './auth.js';
import {
  eligibleTeams, classProgress, summarizeProgress, maybeAutoRelease, computeResults, hashUnit, orientation, sideOrder,
} from './logic.js';
import { imageBody, readImageUpload, saveAd } from './images.js';

const router = express.Router();
const STUDENT_SESSION_SEC = 60 * 60 * 24 * 14;

const lastSeenWrites = new Map();

async function loadStudent(req) {
  const tok = getStudentToken(req);
  if (!tok) throw new HttpError(401, 'Please join your class first.');
  const { rows } = await q(
    `select s.*, c.name as class_name, c.phase, c.q_target, c.q_rating, c.rankings_shared, c.join_code,
            t.name as team_name
       from students s
       join classes c on c.id = s.class_id
       left join teams t on t.id = s.team_id
      where s.id = $1 and s.class_id = $2`,
    [tok.sid, tok.cid]
  );
  if (!rows[0]) throw new HttpError(401, 'Your session has ended. Please join again.');
  return rows[0];
}

function requireStudent(req, _res, next) {
  loadStudent(req)
    .then((s) => {
      req.student = s;
      next();
    })
    .catch(next);
}

router.post('/join', async (req, res) => {
  const code = String(req.body?.code || '').trim().toUpperCase().replace(/\s+/g, '');
  const email = String(req.body?.email || '').trim().toLowerCase();
  if (!code || !email) throw new HttpError(400, 'Enter your join code and your school email.');
  const cls = (await q('select id from classes where join_code = $1', [code])).rows[0];
  if (!cls) throw new HttpError(404, "That join code doesn't match a class. Double-check it with your teacher.");
  const student = (await q('select id from students where class_id = $1 and email = $2', [cls.id, email])).rows[0];
  if (!student) {
    throw new HttpError(404, "We couldn't find that email on this class roster. Check the spelling, or ask your teacher to add you.");
  }
  await q('update students set joined_at = coalesce(joined_at, now()), last_seen_at = now(), absent = false where id = $1', [student.id]);
  setCookie(req, res, STUDENT_COOKIE, sign({ sid: student.id, cid: cls.id }, STUDENT_SESSION_SEC), STUDENT_SESSION_SEC);
  res.json({ ok: true });
});

router.post('/logout', (req, res) => {
  clearCookie(req, res, STUDENT_COOKIE);
  res.json({ ok: true });
});

function adInfo(a) {
  if (!a) return null;
  return {
    id: a.id,
    width: a.width,
    height: a.height,
    orientation: orientation(a.width, a.height),
    url: `/api/ads/${a.id}/image`,
    uploadedBy: a.uploader || null,
    uploadedAt: a.uploaded_at,
  };
}

async function teamAds(teamId) {
  const { rows } = await q(
    `select a.id, a.slot, a.width, a.height, a.uploaded_at,
            (s.first_name || ' ' || s.last_initial) as uploader
       from ads a left join students s on s.id = a.uploaded_by
      where a.team_id = $1`,
    [teamId]
  );
  const out = { A: null, B: null };
  for (const r of rows) out[r.slot] = adInfo(r);
  return out;
}

router.get('/me/state', requireStudent, async (req, res) => {
  const s = req.student;
  const now = Date.now();
  if ((lastSeenWrites.get(s.id) || 0) < now - 60_000) {
    lastSeenWrites.set(s.id, now);
    await q('update students set last_seen_at = now() where id = $1', [s.id]);
  }
  let team = null;
  if (s.team_id) {
    const members = (
      await q('select first_name, last_initial from students where team_id = $1 order by lower(first_name)', [s.team_id])
    ).rows.map((m) => `${m.first_name} ${m.last_initial}`.trim());
    team = { id: s.team_id, name: s.team_name, members, ads: await teamAds(s.team_id) };
  }
  let progress = null;
  if (s.phase === 'review' || s.phase === 'results') {
    const all = await classProgress(s.class_id);
    const me = all.find((p) => p.id === s.id) || { required: 0, done: 0 };
    const { activeCount, completeCount } = summarizeProgress(all);
    progress = { required: me.required, done: me.done, classActive: activeCount, classComplete: completeCount };
  }
  res.json({
    student: { id: s.id, firstName: s.first_name, lastInitial: s.last_initial, email: s.email },
    class: {
      name: s.class_name,
      phase: s.phase,
      qTarget: s.q_target,
      qRating: s.q_rating,
      rankingsShared: s.rankings_shared,
    },
    team,
    progress,
  });
});

// ---- Uploads ---------------------------------------------------------------

router.post('/me/ads/:slot', requireStudent, imageBody, async (req, res) => {
  const s = req.student;
  const slot = String(req.params.slot).toUpperCase();
  if (!['A', 'B'].includes(slot)) throw new HttpError(400, 'Slot must be A or B.');
  if (!s.team_id) throw new HttpError(400, "You aren't on a team yet. Ask your teacher to add you to one.");
  if (s.phase !== 'upload') throw new HttpError(409, 'Uploads are closed right now.');
  const img = readImageUpload(req);
  await saveAd({ teamId: s.team_id, slot, img, uploadedBy: s.id });
  res.json({ ok: true, ads: await teamAds(s.team_id) });
});

router.delete('/me/ads/:slot', requireStudent, async (req, res) => {
  const s = req.student;
  const slot = String(req.params.slot).toUpperCase();
  if (!s.team_id) throw new HttpError(400, "You aren't on a team yet.");
  if (s.phase !== 'upload') throw new HttpError(409, 'Uploads are closed right now.');
  await q('delete from ads where team_id = $1 and slot = $2', [s.team_id, slot]);
  res.json({ ok: true, ads: await teamAds(s.team_id) });
});

// ---- Reviews ---------------------------------------------------------------

/** The list of other teams this student must review, in a per-student shuffled order. */
async function reviewQueue(s) {
  const teams = (await eligibleTeams(s.class_id)).filter((t) => t.id !== s.team_id);
  teams.sort((a, b) => hashUnit(`${s.id}:order:${a.id}`) - hashUnit(`${s.id}:order:${b.id}`));
  const ids = teams.map((t) => t.id);
  const ads = ids.length
    ? (await q('select id, team_id, slot, width, height from ads where team_id = any($1::int[])', [ids])).rows
    : [];
  const mine = (await q('select * from reviews where reviewer_id = $1', [s.id])).rows;
  return teams.map((t, i) => {
    const pair = { A: null, B: null };
    for (const a of ads) if (a.team_id === t.id) pair[a.slot] = a;
    // Randomize left/right per student so position doesn't bias the vote.
    const order = sideOrder(s.id, t.id);
    const shown = order.split('').map((slot) => adInfo(pair[slot]));
    const existing = mine.find((r) => r.team_id === t.id);
    return {
      teamId: t.id,
      number: i + 1,
      order,
      ads: shown,
      review: existing
        ? {
            chosenAdId: pair[existing.choice]?.id || null,
            targetCustomer: existing.target_customer,
            rating: existing.rating,
          }
        : null,
    };
  });
}

router.get('/me/reviews', requireStudent, async (req, res) => {
  const s = req.student;
  if (s.phase !== 'review' && s.phase !== 'results') throw new HttpError(409, "Reviewing hasn't started yet.");
  res.json({ queue: await reviewQueue(s) });
});

router.post('/me/reviews', requireStudent, async (req, res) => {
  const s = req.student;
  if (s.phase !== 'review') throw new HttpError(409, 'Reviewing is closed right now.');
  const teamId = Number(req.body?.teamId);
  const chosenAdId = String(req.body?.chosenAdId || '');
  const targetCustomer = String(req.body?.targetCustomer || '').trim().slice(0, 500);
  const rating = Number(req.body?.rating);
  if (!Number.isInteger(teamId)) throw new HttpError(400, 'Missing campaign.');
  if (teamId === s.team_id) throw new HttpError(400, "You can't review your own team's ads.");
  if (targetCustomer.length < 2) throw new HttpError(400, 'Describe who you think the target customer is.');
  if (!Number.isInteger(rating) || rating < 1 || rating > 10) throw new HttpError(400, 'Pick a rating from 1 to 10.');
  const eligible = await eligibleTeams(s.class_id);
  if (!eligible.some((t) => t.id === teamId)) throw new HttpError(404, 'That campaign is no longer available.');
  const ad = (await q('select slot from ads where id::text = $1 and team_id = $2', [chosenAdId, teamId])).rows[0];
  if (!ad) throw new HttpError(409, "This team's ads just changed. Reload the page and look again.");
  const order = sideOrder(s.id, teamId);
  await q(
    `insert into reviews (class_id, reviewer_id, team_id, choice, target_customer, rating, shown_order)
     values ($1, $2, $3, $4, $5, $6, $7)
     on conflict (reviewer_id, team_id) do update
        set choice = excluded.choice, target_customer = excluded.target_customer,
            rating = excluded.rating, shown_order = excluded.shown_order, updated_at = now()`,
    [s.class_id, s.id, teamId, ad.slot, targetCustomer, rating, order]
  );
  const released = await maybeAutoRelease(s.class_id);
  res.json({ ok: true, released });
});

// ---- Results ---------------------------------------------------------------

router.get('/me/results', requireStudent, async (req, res) => {
  const s = req.student;
  if (s.phase !== 'results') throw new HttpError(409, "Results aren't available yet.");
  const { results, rankings } = await computeResults(s.class_id);
  const mine = s.team_id ? results.find((r) => r.teamId === s.team_id) || null : null;
  if (mine) {
    for (const slot of ['A', 'B']) if (mine.ads[slot]) mine.ads[slot].url = `/api/ads/${mine.ads[slot].id}/image`;
    // Shuffle the comments so order doesn't reveal who wrote what.
    mine.responses.sort((a, b) => hashUnit(`${s.team_id}:${a.targetCustomer}:${a.rating}`) - hashUnit(`${s.team_id}:${b.targetCustomer}:${b.rating}`));
    delete mine.avgRatingExact;
  }
  res.json({
    team: mine,
    rankings: s.rankings_shared
      ? rankings.map((r) => ({ ...r, favoriteAd: r.favoriteAd ? { ...r.favoriteAd, url: `/api/ads/${r.favoriteAd.id}/image` } : null }))
      : null,
  });
});

export default router;
export { teamAds, adInfo };
// Used by images route to authorize image access.
export function studentClassId(req) {
  return getStudentToken(req)?.cid ?? null;
}
