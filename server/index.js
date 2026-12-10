import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { initDb } from './db.js';
import { HttpError } from './auth.js';
import studentRouter from './student.js';
import teacherRouter from './teacher.js';
import { imageRouter } from './images.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();

app.set('trust proxy', 1); // Render terminates HTTPS in front of the app.
app.disable('x-powered-by');

app.use((_req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  res.set(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; script-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
  );
  next();
});

app.get('/healthz', (_req, res) => res.json({ ok: true }));

// The home page is the student explainer; the student app lives at /play.
// Older join links (/?code=XXXXXX) still land on the join form.
app.get('/', (req, res, next) => {
  if (typeof req.query.code === 'string' && req.query.code) {
    return res.redirect(`/play?code=${encodeURIComponent(req.query.code)}`);
  }
  next();
});

// CSRF guard: every state-changing API call must carry a custom header, which
// browsers will not send cross-site without a CORS preflight we never allow.
app.use('/api', (req, _res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.get('X-Requested-With') !== 'adab') {
    return next(new HttpError(403, 'Blocked request.'));
  }
  next();
});
app.use('/api', express.json({ limit: '1mb' }));
app.use('/api', imageRouter);
app.use('/api/teacher', teacherRouter);
app.use('/api', studentRouter);
app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));

app.use(
  express.static(path.join(__dirname, '..', 'public'), {
    extensions: ['html'],
    setHeaders(res, filePath) {
      if (filePath.endsWith('.html')) res.set('Cache-Control', 'no-cache');
    },
  })
);

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.error(err);
  let message = err.expose || err instanceof HttpError ? err.message : 'Something went wrong on the server.';
  if (err.type === 'entity.too.large') message = 'That image is too large. Try a smaller file.';
  res.status(status).json({ error: message });
});

const port = Number(process.env.PORT) || 3000;
initDb()
  .then((kind) => {
    // Express 5 passes listen errors (like a port already in use) to this callback.
    app.listen(port, (err) => {
      if (err) {
        console.error(
          err.code === 'EADDRINUSE'
            ? `Port ${port} is already in use. Is another copy of the app running? Stop it, or start on another port: PORT=3001 npm start`
            : `Could not start the server: ${err.message}`
        );
        process.exit(1);
      }
      console.log(`Ad Face-Off running on http://localhost:${port} (db: ${kind})`);
    });
  })
  .catch((err) => {
    console.error('Failed to start:', err);
    process.exit(1);
  });
