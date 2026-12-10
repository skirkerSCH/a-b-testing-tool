// Shared classroom logic: progress, auto-release, results and rankings.
import crypto from 'node:crypto';
import { q } from './db.js';

export const PHASES = ['setup', 'upload', 'review', 'results'];

const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O/1/I/L

export function makeJoinCode(len = 6) {
  let out = '';
  const bytes = crypto.randomBytes(len);
  for (let i = 0; i < len; i++) out += CODE_ALPHABET[bytes[i] % CODE_ALPHABET.length];
  return out;
}

/** Stable pseudo-random number in [0,1) from a string — used to shuffle per student. */
export function hashUnit(str) {
  const h = crypto.createHash('sha256').update(str).digest();
  return h.readUInt32BE(0) / 2 ** 32;
}

/**
 * Which ad a student sees on the left for a given team ('AB' = Ad A on the left).
 * Alternating by id parity keeps each team's reviewers split ~50/50 between the
 * two orders, so position bias can't decide a team's vote.
 */
export function sideOrder(studentId, teamId) {
  return (studentId + teamId) % 2 === 0 ? 'AB' : 'BA';
}

export function orientation(w, h) {
  const r = w / h;
  if (r > 1.15) return 'landscape';
  if (r < 0.87) return 'portrait';
  return 'square';
}

/** Teams that have BOTH ads uploaded — the only ones that get reviewed. */
export async function eligibleTeams(classId) {
  const { rows } = await q(
    `select t.id, t.name from teams t
      where t.class_id = $1 and (select count(*) from ads a where a.team_id = t.id) = 2
      order by t.id`,
    [classId]
  );
  return rows;
}

/** Per-student review progress for a class. */
export async function classProgress(classId) {
  const { rows } = await q(
    `with elig as (
        select t.id from teams t
         where t.class_id = $1 and (select count(*) from ads a where a.team_id = t.id) = 2
     )
     select s.id, s.team_id, (s.joined_at is not null) as joined, s.absent,
            (select count(*)::int from elig e where e.id is distinct from s.team_id) as required,
            (select count(*)::int from reviews r
              where r.reviewer_id = s.id
                and r.team_id in (select id from elig)
                and r.team_id is distinct from s.team_id) as done
       from students s
      where s.class_id = $1`,
    [classId]
  );
  return rows;
}

export function summarizeProgress(progress) {
  const active = progress.filter((p) => p.joined && !p.absent);
  const complete = active.filter((p) => p.done >= p.required);
  return { activeCount: active.length, completeCount: complete.length };
}

/**
 * If the class is reviewing, auto-release is on, and every active participant
 * (joined and not marked absent) has reviewed every eligible team, move to results.
 */
export async function maybeAutoRelease(classId) {
  const { rows } = await q('select phase, auto_release from classes where id = $1', [classId]);
  const c = rows[0];
  if (!c || c.phase !== 'review' || !c.auto_release) return false;
  const progress = await classProgress(classId);
  const { activeCount, completeCount } = summarizeProgress(progress);
  if (activeCount === 0 || completeCount < activeCount) return false;
  const total = await q('select count(*)::int as n from reviews where class_id = $1', [classId]);
  if (!total.rows[0].n) return false;
  await q(
    `update classes set phase = 'results', results_released_at = now() where id = $1 and phase = 'review'`,
    [classId]
  );
  return true;
}

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * Everything about how each team's ads were received.
 * Reviews a student left for their own team (e.g. after a team change) are ignored.
 */
export async function computeResults(classId, { withNames = false } = {}) {
  const teams = (await q('select id, name from teams where class_id = $1 order by lower(name)', [classId])).rows;
  const ads = (
    await q(
      `select a.id, a.team_id, a.slot, a.width, a.height from ads a
         join teams t on t.id = a.team_id where t.class_id = $1`,
      [classId]
    )
  ).rows;
  const reviews = (
    await q(
      `select r.id, r.team_id, r.choice, r.target_customer, r.rating, r.shown_order, r.created_at, r.updated_at,
              s.id as reviewer_id, s.first_name, s.last_initial, s.email, s.team_id as reviewer_team_id
         from reviews r join students s on s.id = r.reviewer_id
        where r.class_id = $1 and r.team_id is distinct from s.team_id
        order by r.created_at`,
      [classId]
    )
  ).rows;

  const byTeam = new Map(
    teams.map((t) => [
      t.id,
      { teamId: t.id, teamName: t.name, ads: {}, reviews: [] },
    ])
  );
  for (const a of ads) {
    const t = byTeam.get(a.team_id);
    if (t) t.ads[a.slot] = { id: a.id, width: a.width, height: a.height, orientation: orientation(a.width, a.height) };
  }
  for (const r of reviews) byTeam.get(r.team_id)?.reviews.push(r);

  const results = [];
  for (const t of byTeam.values()) {
    const n = t.reviews.length;
    const votes = { A: 0, B: 0 };
    const sumWhen = { A: 0, B: 0 };
    const distribution = Array(10).fill(0);
    let sum = 0;
    for (const r of t.reviews) {
      votes[r.choice] += 1;
      sumWhen[r.choice] += r.rating;
      distribution[r.rating - 1] += 1;
      sum += r.rating;
    }
    const winner = votes.A === votes.B ? (n ? 'tie' : null) : votes.A > votes.B ? 'A' : 'B';
    results.push({
      teamId: t.teamId,
      teamName: t.teamName,
      ads: t.ads,
      reviewCount: n,
      avgRating: n ? round1(sum / n) : null,
      avgRatingExact: n ? sum / n : null,
      votes,
      votePct: {
        A: n ? Math.round((votes.A / n) * 100) : 0,
        B: n ? Math.round((votes.B / n) * 100) : 0,
      },
      avgRatingWhenChosen: {
        A: votes.A ? round1(sumWhen.A / votes.A) : null,
        B: votes.B ? round1(sumWhen.B / votes.B) : null,
      },
      winner,
      distribution,
      responses: t.reviews.map((r) => ({
        choice: r.choice,
        rating: r.rating,
        targetCustomer: r.target_customer,
        ...(withNames
          ? {
              reviewerId: r.reviewer_id,
              reviewer: `${r.first_name} ${r.last_initial}`.trim(),
              email: r.email,
              shownOrder: r.shown_order,
              submittedAt: r.updated_at,
            }
          : {}),
      })),
    });
  }

  // Rankings by average effectiveness rating; ties share a rank.
  const ranked = results
    .filter((r) => r.reviewCount > 0)
    .sort((a, b) => b.avgRatingExact - a.avgRatingExact || b.reviewCount - a.reviewCount || a.teamName.localeCompare(b.teamName));
  let lastScore = null;
  let lastRank = 0;
  const rankings = ranked.map((r, i) => {
    const score = Math.round(r.avgRatingExact * 100);
    const rank = score === lastScore ? lastRank : i + 1;
    lastScore = score;
    lastRank = rank;
    const winSlot = r.winner === 'B' ? 'B' : 'A';
    return {
      rank,
      teamId: r.teamId,
      teamName: r.teamName,
      avgRating: r.avgRating,
      avgRatingExact: Math.round(r.avgRatingExact * 100) / 100,
      reviewCount: r.reviewCount,
      winner: r.winner,
      votes: r.votes,
      favoriteAd: r.ads[winSlot] || null,
    };
  });

  return { results, rankings, unrankedTeams: results.filter((r) => !r.reviewCount).map((r) => r.teamName) };
}
