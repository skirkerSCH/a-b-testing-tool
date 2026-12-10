# Ad Face-Off: a classroom A/B ad gallery

Student teams each upload two versions of an ad (Ad A and Ad B). Classmates on other teams pick the
better one, say who they think the target customer is, and rate how effective the ad would be in a
campaign designed to maximize **profits** (1–10). When everyone has finished, each team sees its
feedback, and the teacher can present class rankings.

- **Home page / student intro:** `https://<your-app>.onrender.com/`: an animated explainer you can project to introduce the activity (Space or arrow keys move between sections). Open it from the teacher panel's **Student intro** button to show your class's join code on the last slide.
- **Students join here:** `https://<your-app>.onrender.com/play` (the intro's "Join your class" button goes there too)
- **Teacher panel:** `https://<your-app>.onrender.com/teacher`

## How a class session works

| Step | What the teacher does | What students see |
|---|---|---|
| 1. Set up | Create a class, paste the roster (first name, last initial, email), add your teams, and pick each student's team. Share the join code or join link. | Join with the code and their email, then wait. |
| 2. Uploads open | Click **Open uploads**. Watch teams turn "Ready" on the Ads tab. | Upload Ad A and Ad B (any teammate can upload or replace them). |
| 3. Reviewing | Click **Start reviewing** (uploads close). Watch progress live. Mark anyone who left as absent. | Review every other team's pair, one at a time: pick the better ad, describe the target customer, rate 1–10. |
| 4. Results | Released **automatically** when every active student finishes, or click **Release results now**. Click **Present rankings** for the projector. | Their own team's votes, average rating, rating spread, and the anonymous target-customer answers. |

**Active students** are students who have joined and aren't marked absent. Students who never join
don't hold anything up.

### Fairness details
- The left/right position of Ad A and Ad B is randomized per student, so the "first" ad doesn't win by default.
- Each student sees the campaigns in a different random order, and team names are hidden while reviewing.
- Students can't review their own team. Students see feedback anonymously; only the teacher sees names.

### Images
Any shape works: square, portrait (like 4:5 or 9:16), or landscape (like 16:9). The browser fixes
phone-photo rotation, shrinks large images to 2000px on the long side, and uploads a JPEG. When both
ads in a pair are landscape, the review screen stacks them so each gets the full width. Students can
tap ⤢ to see any ad full screen. (iPhone HEIC photos may not open in Chrome, so ask students to export JPG/PNG.)

### Teacher tools
- **Roster & teams:** paste rows straight from Google Sheets or Excel (`First name, Last initial, Email`, header optional). Re-importing updates existing emails. Add teams in the Project teams box, then pick each student's team from the menu in the Students table.
- **Results & insights** (live, even mid-review): rankings table, per-team vote split, average rating overall and when each ad was picked, rating histogram, every target-customer answer with the reviewer's name, and a reviewer-tendencies table (who rates harshly or generously).
- **Exports:** all responses CSV, and a team summary CSV.
- **Present rankings:** a dark, projector-friendly page that reveals teams from last place to first (Space / → to reveal).
- **Settings:** edit the wording of the two questions, turn auto-release on or off, show rankings on student screens, regenerate the join code, reset the activity, or delete the class.

## Deploying on Render

1. Put this folder in a GitHub (or GitLab) repository.
2. In Render, choose **New → Blueprint** and pick the repo. Render reads `render.yaml` and creates:
   - a **web service** (Node), and
   - a **Postgres database** (ads and responses are stored here, so nothing is lost when the app restarts).
3. When asked, enter an **ADMIN_PASSWORD**. This is the teacher login. `SESSION_SECRET` is generated for you.
4. When the deploy finishes, open `https://<your-app>.onrender.com/teacher`.

**Plans and cost:** the Blueprint uses Render's free plans. On the free web plan the app sleeps after
about 15 minutes idle, and the first visit then takes up to a minute to wake it up, so open the teacher
page a few minutes before class. Render's free Postgres expires after a limited time (30 days when this
was written). Download your CSVs before then, or switch the database to a paid plan in the Render
dashboard to keep data longer. Check Render's current pricing page for the latest details.

## Running it on your own computer

You need Node.js 20 or newer.

```bash
npm install
npm start
```

Then open http://localhost:3000/teacher (local password: `teacher`), http://localhost:3000 for the student intro, and http://localhost:3000/play for the
student view. With no `DATABASE_URL` set, the app uses a built-in local Postgres (PGlite) stored in `.data/`.

### Environment variables

| Name | Needed | What it does |
|---|---|---|
| `ADMIN_PASSWORD` | On Render | Teacher login password. Defaults to `teacher` only when running locally without `DATABASE_URL`. |
| `DATABASE_URL` | On Render | Postgres connection string (set automatically by the Blueprint). |
| `SESSION_SECRET` | On Render | Signs login cookies (generated automatically by the Blueprint). |
| `PORT` | No | Set automatically by Render. Defaults to 3000. |

## Project layout

```
server/
  index.js     Express app, security headers, static files
  db.js        Postgres (Render) or PGlite (local) + schema
  auth.js      Signed-cookie sessions, teacher password check
  logic.js     Progress, auto-release, results and rankings math
  student.js   Join, uploads, reviews, results API
  teacher.js   Classes, roster import, teams, phases, insights, CSV export
  images.js    Image validation, storage in Postgres, serving
public/
  index.html + js/intro.js       Student intro (home page)
  play.html + js/student.js      Student app
  teacher.html + js/teacher.js   Teacher panel
  present.html + js/present.js   Projector rankings
  js/common.js, css/             Shared helpers and styles
```

## Privacy note
Students sign in with only a join code and their roster email (no password), which keeps class start-up
fast. Anyone who knows both could act as that student, so share join codes only with your class and
generate a new code after the activity.
