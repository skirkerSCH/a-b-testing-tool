// Teacher/admin API: classes, roster, teams, ads, phases, results, exports.
import express from 'express';
import { q, tx } from './db.js';
import {
  HttpError, TEACHER_COOKIE, sign, setCookie, clearCookie, getTeacher, requireTeacher,
  checkAdminPassword, adminPassword, loginLimiter,
} from './auth.js';
import {
  PHASES, makeJoinCode, classProgress, summarizeProgress, maybeAutoRelease, computeResults, orientation,
} from './logic.js';
import { imageBody, readImageUpload, saveAd } from './images.js';

const router = express.Router();
const TEACHER_SESSION_SEC = 60 * 60 * 24 * 30;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ---- Auth ------------------------------------------------------------------

router.get('/me', (req, res) => {
  res.json({ authed: !!getTeacher(req), configured: !!adminPassword() });
});

router.post('/login', (req, res) => {
  if (!adminPassword()) {
    throw new HttpError(503, 'Teacher login is disabled: set the ADMIN_PASSWORD environment variable on the server.');
  }
  const limiter = loginLimiter(req);
  if (!checkAdminPassword(req.body?.password)) {
    limiter.fail();
    throw new HttpError(401, 'Incorrect password.');
  }
  limiter.ok();
  setCookie(req, res, TEACHER_COOKIE, sign({ role: 'teacher' }, TEACHER_SESSION_SEC), TEACHER_SESSION_SEC);
  res.json({ ok: true });
});

router.post('/logout', (req, res) => {
  clearCookie(req, res, TEACHER_COOKIE);
  res.json({ ok: true });
});

router.use(requireTeacher);

// ---- Helpers ---------------------------------------------------------------

async function getClass(id) {
  const c = (await q('select * from classes where id = $1', [Number(id)])).rows[0];
  if (!c) throw new HttpError(404, 'Class not found.');
  return c;
}

async function getTeam(id) {
  const t = (await q('select * from teams where id = $1', [Number(id)])).rows[0];
  if (!t) throw new HttpError(404, 'Team not found.');
  return t;
}

async function getStudent(id) {
  const s = (await q('select * from students where id = $1', [Number(id)])).rows[0];
  if (!s) throw new HttpError(404, 'Student not found.');
  return s;
}

function cleanName(v, max = 60) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function cleanInitial(v) {
  return String(v ?? '').trim().replace(/\.$/, '').charAt(0).toUpperCase();
}

async function uniqueJoinCode() {
  for (let i = 0; i < 20; i++) {
    const code = makeJoinCode();
    const exists = (await q('select 1 from classes where join_code = $1', [code])).rows[0];
    if (!exists) return code;
  }
  throw new HttpError(500, 'Could not generate a join code.');
}

/** Find a team by name (case-insensitive) or create it. */
async function findOrCreateTeam(run, classId, name) {
  const clean = cleanName(name);
  if (!clean) return null;
  const found = (await run('select id from teams where class_id = $1 and lower(name) = lower($2)', [classId, clean])).rows[0];
  if (found) return found.id;
  return (await run('insert into teams (class_id, name) values ($1, $2) returning id', [classId, clean])).rows[0].id;
}

function serializeClass(c) {
  return {
    id: c.id,
    name: c.name,
    joinCode: c.join_code,
    phase: c.phase,
    autoRelease: c.auto_release,
    rankingsShared: c.rankings_shared,
    qTarget: c.q_target,
    qRating: c.q_rating,
    resultsReleasedAt: c.results_released_at,
    createdAt: c.created_at,
  };
}

// ---- Classes ---------------------------------------------------------------

router.get('/classes', async (_req, res) => {
  const { rows } = await q(
    `select c.*,
            (select count(*)::int from students s where s.class_id = c.id) as student_count,
            (select count(*)::int from students s where s.class_id = c.id and s.joined_at is not null) as joined_count,
            (select count(*)::int from teams t where t.class_id = c.id) as team_count
       from classes c order by c.created_at desc`
  );
  res.json({
    classes: rows.map((c) => ({
      ...serializeClass(c),
      studentCount: c.student_count,
      joinedCount: c.joined_count,
      teamCount: c.team_count,
    })),
  });
});

router.post('/classes', async (req, res) => {
  const name = cleanName(req.body?.name, 80);
  if (!name) throw new HttpError(400, 'Give the class a name.');
  const code = await uniqueJoinCode();
  const c = (await q('insert into classes (name, join_code) values ($1, $2) returning *', [name, code])).rows[0];
  res.json({ class: serializeClass(c) });
});

router.get('/classes/:id', async (req, res) => {
  const c = await getClass(req.params.id);
  const teams = (await q('select * from teams where class_id = $1 order by lower(name)', [c.id])).rows;
  const ads = (
    await q(
      `select a.id, a.team_id, a.slot, a.width, a.height, a.bytes, a.uploaded_at,
              (s.first_name || ' ' || s.last_initial) as uploader
         from ads a join teams t on t.id = a.team_id
         left join students s on s.id = a.uploaded_by
        where t.class_id = $1`,
      [c.id]
    )
  ).rows;
  const students = (
    await q('select * from students where class_id = $1 order by lower(first_name), lower(last_initial)', [c.id])
  ).rows;
  const progress = await classProgress(c.id);
  const progressById = new Map(progress.map((p) => [p.id, p]));
  const reviewTotal = (await q('select count(*)::int as n from reviews where class_id = $1', [c.id])).rows[0].n;
  const { activeCount, completeCount } = summarizeProgress(progress);

  const teamOut = teams.map((t) => {
    const pair = { A: null, B: null };
    for (const a of ads) {
      if (a.team_id !== t.id) continue;
      pair[a.slot] = {
        id: a.id,
        url: `/api/ads/${a.id}/image`,
        width: a.width,
        height: a.height,
        orientation: orientation(a.width, a.height),
        bytes: a.bytes,
        uploadedAt: a.uploaded_at,
        uploadedBy: a.uploader || 'Teacher',
      };
    }
    return {
      id: t.id,
      name: t.name,
      memberCount: students.filter((s) => s.team_id === t.id).length,
      ads: pair,
      ready: !!(pair.A && pair.B),
    };
  });

  res.json({
    class: serializeClass(c),
    teams: teamOut,
    students: students.map((s) => {
      const p = progressById.get(s.id) || { required: 0, done: 0 };
      return {
        id: s.id,
        firstName: s.first_name,
        lastInitial: s.last_initial,
        email: s.email,
        teamId: s.team_id,
        joinedAt: s.joined_at,
        lastSeenAt: s.last_seen_at,
        absent: s.absent,
        required: p.required,
        done: p.done,
      };
    }),
    summary: {
      studentCount: students.length,
      joinedCount: students.filter((s) => s.joined_at).length,
      activeCount,
      completeCount,
      teamCount: teams.length,
      readyTeamCount: teamOut.filter((t) => t.ready).length,
      reviewTotal,
    },
  });
});

router.patch('/classes/:id', async (req, res) => {
  const c = await getClass(req.params.id);
  const b = req.body || {};
  const sets = [];
  const vals = [];
  const add = (col, val) => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}`);
  };
  if (b.name !== undefined) {
    const name = cleanName(b.name, 80);
    if (!name) throw new HttpError(400, 'Class name cannot be empty.');
    add('name', name);
  }
  if (b.phase !== undefined) {
    if (!PHASES.includes(b.phase)) throw new HttpError(400, 'Unknown phase.');
    add('phase', b.phase);
    if (b.phase === 'results' && c.phase !== 'results') sets.push('results_released_at = now()');
  }
  if (b.autoRelease !== undefined) add('auto_release', !!b.autoRelease);
  if (b.rankingsShared !== undefined) add('rankings_shared', !!b.rankingsShared);
  if (b.qTarget !== undefined) {
    const v = String(b.qTarget).trim().slice(0, 300);
    if (!v) throw new HttpError(400, 'Question text cannot be empty.');
    add('q_target', v);
  }
  if (b.qRating !== undefined) {
    const v = String(b.qRating).trim().slice(0, 300);
    if (!v) throw new HttpError(400, 'Question text cannot be empty.');
    add('q_rating', v);
  }
  if (sets.length) {
    vals.push(c.id);
    await q(`update classes set ${sets.join(', ')} where id = $${vals.length}`, vals);
  }
  // Turning auto-release back on while everyone is already done should release now.
  if (b.autoRelease === true) await maybeAutoRelease(c.id);
  res.json({ class: serializeClass(await getClass(c.id)) });
});

router.post('/classes/:id/new-code', async (req, res) => {
  const c = await getClass(req.params.id);
  const code = await uniqueJoinCode();
  await q('update classes set join_code = $1 where id = $2', [code, c.id]);
  res.json({ joinCode: code });
});

router.post('/classes/:id/reset', async (req, res) => {
  const c = await getClass(req.params.id);
  const what = req.body?.what;
  await tx(async (run) => {
    await run('delete from reviews where class_id = $1', [c.id]);
    if (what === 'all') {
      await run('delete from ads where team_id in (select id from teams where class_id = $1)', [c.id]);
      await run('update students set joined_at = null, last_seen_at = null, absent = false where class_id = $1', [c.id]);
      await run(`update classes set phase = 'setup', results_released_at = null where id = $1`, [c.id]);
    } else {
      await run(`update classes set phase = 'review', results_released_at = null where id = $1`, [c.id]);
    }
  });
  res.json({ ok: true });
});

router.delete('/classes/:id', async (req, res) => {
  const c = await getClass(req.params.id);
  await q('delete from classes where id = $1', [c.id]);
  res.json({ ok: true });
});

// ---- Teams -----------------------------------------------------------------

router.post('/classes/:id/teams', async (req, res) => {
  const c = await getClass(req.params.id);
  const name = cleanName(req.body?.name);
  if (!name) throw new HttpError(400, 'Give the team a name.');
  const dup = (await q('select 1 from teams where class_id = $1 and lower(name) = lower($2)', [c.id, name])).rows[0];
  if (dup) throw new HttpError(409, 'A team with that name already exists.');
  const t = (await q('insert into teams (class_id, name) values ($1, $2) returning *', [c.id, name])).rows[0];
  res.json({ team: t });
});

router.patch('/teams/:id', async (req, res) => {
  const t = await getTeam(req.params.id);
  const name = cleanName(req.body?.name);
  if (!name) throw new HttpError(400, 'Team name cannot be empty.');
  const dup = (await q('select 1 from teams where class_id = $1 and lower(name) = lower($2) and id <> $3', [t.class_id, name, t.id])).rows[0];
  if (dup) throw new HttpError(409, 'A team with that name already exists.');
  await q('update teams set name = $1 where id = $2', [name, t.id]);
  res.json({ ok: true });
});

router.delete('/teams/:id', async (req, res) => {
  const t = await getTeam(req.params.id);
  await q('delete from teams where id = $1', [t.id]);
  await maybeAutoRelease(t.class_id);
  res.json({ ok: true });
});

router.post('/teams/:id/ads/:slot', imageBody, async (req, res) => {
  const t = await getTeam(req.params.id);
  const slot = String(req.params.slot).toUpperCase();
  if (!['A', 'B'].includes(slot)) throw new HttpError(400, 'Slot must be A or B.');
  await saveAd({ teamId: t.id, slot, img: readImageUpload(req) });
  res.json({ ok: true });
});

router.delete('/teams/:id/ads/:slot', async (req, res) => {
  const t = await getTeam(req.params.id);
  await q('delete from ads where team_id = $1 and slot = $2', [t.id, String(req.params.slot).toUpperCase()]);
  res.json({ ok: true });
});

// ---- Students --------------------------------------------------------------

router.post('/classes/:id/students', async (req, res) => {
  const c = await getClass(req.params.id);
  const b = req.body || {};
  const firstName = cleanName(b.firstName, 40);
  const lastInitial = cleanInitial(b.lastInitial);
  const email = String(b.email || '').trim().toLowerCase();
  if (!firstName) throw new HttpError(400, 'First name is required.');
  if (!EMAIL_RE.test(email)) throw new HttpError(400, 'Enter a valid email address.');
  const dup = (await q('select 1 from students where class_id = $1 and email = $2', [c.id, email])).rows[0];
  if (dup) throw new HttpError(409, 'A student with that email is already in this class.');
  let teamId = b.teamId ? Number(b.teamId) : null;
  if (!teamId && b.teamName) teamId = await findOrCreateTeam(q, c.id, b.teamName);
  if (teamId) {
    const t = await getTeam(teamId);
    if (t.class_id !== c.id) throw new HttpError(400, 'That team is in a different class.');
  }
  await q('insert into students (class_id, team_id, first_name, last_initial, email) values ($1, $2, $3, $4, $5)', [
    c.id, teamId, firstName, lastInitial, email,
  ]);
  res.json({ ok: true });
});

/** Parse one CSV line, handling simple quoted fields. Accepts commas or tabs. */
function splitRow(line) {
  const delim = line.includes('\t') ? '\t' : ',';
  const out = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delim) { out.push(cur.trim()); cur = ''; }
    else cur += ch;
  }
  out.push(cur.trim());
  return out;
}

router.post('/classes/:id/import', async (req, res) => {
  const c = await getClass(req.params.id);
  const text = String(req.body?.text || '');
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) throw new HttpError(400, 'Paste at least one row.');

  // Default column order: first name, last initial, email, team.
  let cols = { first: 0, last: 1, email: 2, team: 3 };
  let start = 0;
  const header = splitRow(lines[0]).map((h) => h.toLowerCase());
  if (header.some((h) => h.includes('email'))) {
    const find = (...keys) => header.findIndex((h) => keys.some((k) => h.includes(k)));
    cols = {
      first: find('first', 'given'),
      last: find('last', 'initial', 'surname'),
      email: find('email'),
      team: find('team', 'group', 'project'),
    };
    if (cols.first < 0 || cols.email < 0) {
      throw new HttpError(400, 'The header row needs at least "First name" and "Email" columns.');
    }
    start = 1;
  }

  const report = { added: 0, updated: 0, errors: [] };
  await tx(async (run) => {
    for (let i = start; i < lines.length; i++) {
      const row = splitRow(lines[i]);
      const firstName = cleanName(row[cols.first], 40);
      const lastInitial = cols.last >= 0 ? cleanInitial(row[cols.last]) : '';
      const email = String(row[cols.email] || '').trim().toLowerCase();
      const teamName = cols.team >= 0 ? row[cols.team] : '';
      if (!firstName || !EMAIL_RE.test(email)) {
        report.errors.push({ line: i + 1, text: lines[i], message: !firstName ? 'Missing first name' : 'Invalid email' });
        continue;
      }
      const teamId = teamName ? await findOrCreateTeam(run, c.id, teamName) : null;
      const existing = (await run('select id, team_id from students where class_id = $1 and email = $2', [c.id, email])).rows[0];
      if (existing) {
        await run('update students set first_name = $1, last_initial = $2, team_id = coalesce($3, team_id) where id = $4', [
          firstName, lastInitial, teamId, existing.id,
        ]);
        report.updated += 1;
      } else {
        await run('insert into students (class_id, team_id, first_name, last_initial, email) values ($1, $2, $3, $4, $5)', [
          c.id, teamId, firstName, lastInitial, email,
        ]);
        report.added += 1;
      }
    }
  });
  res.json(report);
});

router.patch('/students/:id', async (req, res) => {
  const s = await getStudent(req.params.id);
  const b = req.body || {};
  const sets = [];
  const vals = [];
  const add = (col, val) => {
    vals.push(val);
    sets.push(`${col} = $${vals.length}`);
  };
  if (b.firstName !== undefined) {
    const v = cleanName(b.firstName, 40);
    if (!v) throw new HttpError(400, 'First name is required.');
    add('first_name', v);
  }
  if (b.lastInitial !== undefined) add('last_initial', cleanInitial(b.lastInitial));
  if (b.email !== undefined) {
    const v = String(b.email).trim().toLowerCase();
    if (!EMAIL_RE.test(v)) throw new HttpError(400, 'Enter a valid email address.');
    const dup = (await q('select 1 from students where class_id = $1 and email = $2 and id <> $3', [s.class_id, v, s.id])).rows[0];
    if (dup) throw new HttpError(409, 'Another student already uses that email.');
    add('email', v);
  }
  if (b.teamId !== undefined) {
    const teamId = b.teamId ? Number(b.teamId) : null;
    if (teamId) {
      const t = await getTeam(teamId);
      if (t.class_id !== s.class_id) throw new HttpError(400, 'That team is in a different class.');
    }
    add('team_id', teamId);
  }
  if (b.absent !== undefined) add('absent', !!b.absent);
  if (sets.length) {
    vals.push(s.id);
    await q(`update students set ${sets.join(', ')} where id = $${vals.length}`, vals);
  }
  await maybeAutoRelease(s.class_id);
  res.json({ ok: true });
});

router.delete('/students/:id', async (req, res) => {
  const s = await getStudent(req.params.id);
  await q('delete from students where id = $1', [s.id]);
  await maybeAutoRelease(s.class_id);
  res.json({ ok: true });
});

// ---- Results, rankings, exports -------------------------------------------

router.get('/classes/:id/results', async (req, res) => {
  const c = await getClass(req.params.id);
  const data = await computeResults(c.id, { withNames: true });
  const addUrl = (ad) => (ad ? { ...ad, url: `/api/ads/${ad.id}/image` } : null);
  for (const r of data.results) {
    r.ads = { A: addUrl(r.ads.A), B: addUrl(r.ads.B) };
  }
  for (const r of data.rankings) r.favoriteAd = addUrl(r.favoriteAd);

  // Reviewer tendencies: how generous each student's ratings were.
  const reviewers = (
    await q(
      `select s.id, s.first_name, s.last_initial, count(r.id)::int as n, avg(r.rating)::float8 as avg_given
         from students s join reviews r on r.reviewer_id = s.id
        where s.class_id = $1
        group by s.id order by avg_given desc`,
      [c.id]
    )
  ).rows.map((r) => ({
    id: r.id,
    name: `${r.first_name} ${r.last_initial}`.trim(),
    count: r.n,
    avgGiven: Math.round(r.avg_given * 10) / 10,
  }));

  res.json({ class: serializeClass(c), ...data, reviewers });
});

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  // Guard against spreadsheet formula injection, then quote.
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
}

function sendCsv(res, filename, header, rows) {
  const body = [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="${filename}"`);
  res.send('﻿' + body);
}

function fileSafe(name) {
  return name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'class';
}

router.get('/classes/:id/export/responses.csv', async (req, res) => {
  const c = await getClass(req.params.id);
  const { rows } = await q(
    `select s.first_name, s.last_initial, s.email, rt.name as reviewer_team, t.name as reviewed_team,
            r.choice, r.shown_order, r.target_customer, r.rating, r.updated_at
       from reviews r
       join students s on s.id = r.reviewer_id
       join teams t on t.id = r.team_id
       left join teams rt on rt.id = s.team_id
      where r.class_id = $1
      order by t.name, s.first_name`,
    [c.id]
  );
  sendCsv(
    res,
    `${fileSafe(c.name)}-responses.csv`,
    ['Reviewer first name', 'Last initial', 'Email', 'Reviewer team', 'Reviewed team', 'Preferred ad', 'Shown order (left-right)', 'Target customer', 'Effectiveness (1-10)', 'Submitted'],
    rows.map((r) => [r.first_name, r.last_initial, r.email, r.reviewer_team, r.reviewed_team, r.choice, r.shown_order, r.target_customer, r.rating, new Date(r.updated_at).toISOString()])
  );
});

router.get('/classes/:id/export/summary.csv', async (req, res) => {
  const c = await getClass(req.params.id);
  const { results, rankings } = await computeResults(c.id);
  const rankOf = new Map(rankings.map((r) => [r.teamId, r.rank]));
  const sorted = [...results].sort((a, b) => (rankOf.get(a.teamId) ?? 999) - (rankOf.get(b.teamId) ?? 999));
  sendCsv(
    res,
    `${fileSafe(c.name)}-team-summary.csv`,
    ['Rank', 'Team', 'Reviews', 'Avg effectiveness', 'Votes for A', 'Votes for B', 'Preferred ad', 'Avg rating when A picked', 'Avg rating when B picked'],
    sorted.map((r) => [rankOf.get(r.teamId) ?? '', r.teamName, r.reviewCount, r.avgRating ?? '', r.votes.A, r.votes.B, r.winner ?? '', r.avgRatingWhenChosen.A ?? '', r.avgRatingWhenChosen.B ?? ''])
  );
});

export default router;
