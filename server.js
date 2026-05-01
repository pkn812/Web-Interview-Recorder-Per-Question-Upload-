/**
 * server.js – Web Interview Recorder Backend
 * Node.js + Express + Multer + FFmpeg + Nodemailer
 * Run: node server.js
 */

const express  = require('express');
const multer   = require('multer');
const cors     = require('cors');
const fs       = require('fs');
const path     = require('path');
const { DateTime } = require('luxon');
const { transcribeQuestion } = require('./stt');

const app = express();
const PORT = process.env.PORT || 3000;

// ─────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────
const VALID_TOKENS  = (process.env.TOKENS || 'token123,token456').split(',');
const UPLOAD_DIR    = path.join(__dirname, 'uploads');
const TZ            = 'Asia/Bangkok';
const MAX_FILE_SIZE = 200 * 1024 * 1024; // 200 MB
const ACCEPTED_MIME = ['video/webm', 'video/mp4', 'video/ogg'];

// Load questions from config file
const QUESTIONS_CONFIG = JSON.parse(
  fs.readFileSync(path.join(__dirname, 'questions.json'), 'utf8')
);
const QUESTIONS = QUESTIONS_CONFIG.questions.slice(0, 5); // max 5

// Webhook / Email config (optional)
const WEBHOOK_URL   = process.env.WEBHOOK_URL || '';
const SMTP_HOST     = process.env.SMTP_HOST || '';
const SMTP_PORT     = parseInt(process.env.SMTP_PORT || '587', 10);
const SMTP_USER     = process.env.SMTP_USER || '';
const SMTP_PASS     = process.env.SMTP_PASS || '';
const NOTIFY_EMAIL  = process.env.NOTIFY_EMAIL || '';

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// ─────────────────────────────────────────────
// MIDDLEWARE
// ─────────────────────────────────────────────
app.use(cors());
app.use(express.json());
app.use(express.static(__dirname));  // serve frontend
app.use('/uploads', express.static(UPLOAD_DIR));  // serve uploaded files

// Route: review page
app.get('/review', (req, res) => {
  res.sendFile(path.join(__dirname, 'review.html'));
});

// Multer: disk storage with retake-aware filename
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const folder = sanitizeFolder(req.body.folder);
    const dir    = path.join(UPLOAD_DIR, folder);
    fs.mkdirSync(dir, { recursive: true });
    cb(null, dir);
  },
  filename: (req, file, cb) => {
    const idx      = parseInt(req.body.questionIndex, 10);
    const isRetake = req.body.isRetake === 'true' || req.body.isRetake === true;
    const name     = isRetake ? `Q${idx + 1}_retake.webm` : `Q${idx + 1}.webm`;
    cb(null, name);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: MAX_FILE_SIZE },
  fileFilter: (req, file, cb) => {
    if (ACCEPTED_MIME.includes(file.mimetype) || file.mimetype.startsWith('video/')) {
      cb(null, true);
    } else {
      cb(new Error(`Rejected MIME type: ${file.mimetype}`));
    }
  }
});

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
function sanitizeName(name) {
  return name.trim()
    .replace(/\s+/g, '_')
    .replace(/[^a-zA-Z0-9_\u0E00-\u9FFF-]/g, '')
    .slice(0, 50) || 'unknown_user';
}

function sanitizeFolder(folder) {
  // Only allow the expected format DD_MM_YYYY_HH_mm_<name>
  return folder.replace(/[^a-zA-Z0-9_\u0E00-\u9FFF-]/g, '').slice(0, 80);
}

function nowISO() {
  return DateTime.now().setZone(TZ).toISO();
}

function log(msg) {
  const ts = DateTime.now().setZone(TZ).toISO();
  console.log(`[${ts}] ${msg}`);
}

function readMeta(folder) {
  const metaPath = path.join(UPLOAD_DIR, folder, 'meta.json');
  if (fs.existsSync(metaPath)) {
    return JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  }
  return null;
}

function writeMeta(folder, data) {
  const metaPath = path.join(UPLOAD_DIR, folder, 'meta.json');
  fs.writeFileSync(metaPath, JSON.stringify(data, null, 2), 'utf8');
}

// ─────────────────────────────────────────────
// REMUX / TRANSCODE (async, fire-and-forget)
// ─────────────────────────────────────────────
function transcodeToMp4(webmPath, mp4Path) {
  return new Promise((resolve, reject) => {
    try {
      const ffmpeg      = require('fluent-ffmpeg');
      const ffmpegPath  = require('ffmpeg-static');
      ffmpeg.setFfmpegPath(ffmpegPath);

      ffmpeg(webmPath)
        .videoCodec('libx264')
        .audioCodec('aac')
        .outputOptions(['-preset', 'fast', '-crf', '23', '-movflags', '+faststart'])
        .save(mp4Path)
        .on('end', () => {
          log(`Transcode complete: ${path.basename(mp4Path)}`);
          resolve(mp4Path);
        })
        .on('error', (err) => {
          log(`Transcode error: ${err.message}`);
          reject(err);
        });
    } catch (err) {
      log(`FFmpeg not available: ${err.message}`);
      reject(err);
    }
  });
}

// ─────────────────────────────────────────────
// WEBHOOK / EMAIL NOTIFICATIONS (fire-and-forget)
// ─────────────────────────────────────────────
async function sendWebhook(meta) {
  if (!WEBHOOK_URL) return;
  try {
    const res = await fetch(WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(meta)
    });
    log(`Webhook sent: ${res.status}`);
  } catch (err) {
    log(`Webhook error: ${err.message}`);
  }
}

async function sendEmailNotification(meta) {
  if (!SMTP_HOST || !NOTIFY_EMAIL) return;
  try {
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({
      host: SMTP_HOST,
      port: SMTP_PORT,
      secure: SMTP_PORT === 465,
      auth: SMTP_USER ? { user: SMTP_USER, pass: SMTP_PASS } : undefined
    });

    const questionsHtml = (meta.questions || [])
      .filter(Boolean)
      .map(q => `<li>Q${q.index + 1} — ${(q.sizeBytes / 1024 / 1024).toFixed(1)} MB${q.isRetake ? ' (retake)' : ''}</li>`)
      .join('');

    await transporter.sendMail({
      from: SMTP_USER || 'noreply@interview-recorder.local',
      to: NOTIFY_EMAIL,
      subject: `Interview Complete: ${meta.userName} (${meta.folder})`,
      html: `
        <h2>Interview Session Complete</h2>
        <p><strong>Candidate:</strong> ${meta.userName}</p>
        <p><strong>Folder:</strong> <code>${meta.folder}</code></p>
        <p><strong>Questions answered:</strong> ${meta.questionsCount || 0}</p>
        <p><strong>Started:</strong> ${meta.startedAt}</p>
        <p><strong>Finished:</strong> ${meta.finishedAt}</p>
        <ul>${questionsHtml}</ul>
      `
    });
    log(`Email notification sent to ${NOTIFY_EMAIL}`);
  } catch (err) {
    log(`Email error: ${err.message}`);
  }
}


// ─────────────────────────────────────────────
// API ROUTES
// ─────────────────────────────────────────────

/**
 * GET /api/questions
 * Returns the question set with timer durations
 */
app.get('/api/questions', (req, res) => {
  res.json({
    ok: true,
    defaultTimerSec: QUESTIONS_CONFIG.defaultTimerSec || 180,
    questions: QUESTIONS.map(q => ({
      text: q.text,
      type: q.type || 'video',
      timerSec: q.timerSec || QUESTIONS_CONFIG.defaultTimerSec || 180
    }))
  });
});


/**
 * POST /api/verify-token
 * Body: { token }
 * Response: { ok: true } | 401
 */
app.post('/api/verify-token', (req, res) => {
  const { token } = req.body;
  if (!token) return res.status(400).json({ ok: false, error: 'Token required' });
  if (!VALID_TOKENS.includes(token)) {
    log(`verify-token FAIL: ${token}`);
    return res.status(401).json({ ok: false, error: 'Invalid token' });
  }
  log(`verify-token OK`);
  res.json({ ok: true });
});


/**
 * POST /api/session/start
 * Body: { token, userName }
 * Response: { ok: true, folder: "DD_MM_YYYY_HH_mm_ten_user" }
 */
app.post('/api/session/start', (req, res) => {
  const { token, userName } = req.body;

  if (!VALID_TOKENS.includes(token))
    return res.status(401).json({ ok: false, error: 'Invalid token' });
  if (!userName)
    return res.status(400).json({ ok: false, error: 'userName required' });

  const now    = DateTime.now().setZone(TZ);
  const safeName = sanitizeName(userName);
  const folder = `${now.toFormat('dd_MM_yyyy_HH_mm')}_${safeName}`;
  const dir    = path.join(UPLOAD_DIR, folder);
  fs.mkdirSync(dir, { recursive: true });

  // Initialize metadata
  const meta = {
    userName,
    folder,
    startedAt:  nowISO(),
    uploadedAt: null,
    timeZone:   TZ,
    token,
    questions:  []
  };
  writeMeta(folder, meta);

  log(`session/start: folder=${folder}`);
  res.json({ ok: true, folder });
});


/**
 * POST /api/upload-one   (multipart/form-data)
 * Fields: token, folder, questionIndex, isRetake, video
 * Response: { ok: true, savedAs: "Q1.webm" }
 */
app.post('/api/upload-one', (req, res, next) => {
  // Validate token before multer processes the file
  upload.single('video')(req, res, async (err) => {
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE')
        return res.status(413).json({ ok: false, error: 'File too large (max 200 MB)' });
      return res.status(400).json({ ok: false, error: err.message });
    }
    if (err) return res.status(400).json({ ok: false, error: err.message });

    const { token, folder, questionIndex } = req.body;
    const isRetake = req.body.isRetake === 'true' || req.body.isRetake === true;

    if (!VALID_TOKENS.includes(token))
      return res.status(401).json({ ok: false, error: 'Invalid token' });
    if (!folder || questionIndex === undefined || !req.file)
      return res.status(400).json({ ok: false, error: 'Missing fields' });

    const idx      = parseInt(questionIndex, 10);
    const savedAs  = isRetake ? `Q${idx + 1}_retake.webm` : `Q${idx + 1}.webm`;
    const safeFolder = sanitizeFolder(folder);

    // Update metadata incrementally
    const meta = readMeta(safeFolder);
    if (meta) {
      if (!meta.questions) meta.questions = [];

      // For retakes, update the existing entry or create new
      const entry = {
        index:      idx,
        file:       savedAs,
        uploadedAt: nowISO(),
        sizeBytes:  req.file.size,
        mimeType:   req.file.mimetype,
        isRetake:   isRetake
      };

      if (isRetake) {
        // Store retake alongside original
        meta.questions[idx] = { ...meta.questions[idx], retake: entry };
      } else {
        meta.questions[idx] = entry;
      }

      meta.uploadedAt = nowISO();
      writeMeta(safeFolder, meta);
    }

    log(`upload-one: folder=${folder} q=${idx} retake=${isRetake} size=${req.file.size}`);
    res.json({ ok: true, savedAs });

    // Fire-and-forget: STT first (needs .webm), then transcode to MP4, then delete .webm
    const webmPath = path.join(UPLOAD_DIR, safeFolder, savedAs);
    const mp4Name  = savedAs.replace('.webm', '.mp4');
    const mp4Path  = path.join(UPLOAD_DIR, safeFolder, mp4Name);

    (async () => {
      // 1. STT on the original .webm (if enabled)
      if (process.env.OPENAI_API_KEY) {
        const questionText = QUESTIONS[idx] ? QUESTIONS[idx].text : `Question ${idx + 1}`;
        try { await transcribeQuestion(UPLOAD_DIR, safeFolder, idx, questionText); }
        catch (err) { log(`STT background error: ${err.message}`); }
      }

      // 2. Transcode .webm → .mp4
      try {
        await transcodeToMp4(webmPath, mp4Path);

        // 3. Update meta.json — mp4 is now the primary file
        const m = readMeta(safeFolder);
        if (m && m.questions[idx]) {
          if (isRetake && m.questions[idx].retake) {
            m.questions[idx].retake.file = mp4Name;
          } else {
            m.questions[idx].file = mp4Name;
          }
          writeMeta(safeFolder, m);
        }

        // 4. Delete the source .webm
        fs.unlink(webmPath, (err) => {
          if (err) log(`Could not delete ${savedAs}: ${err.message}`);
          else log(`Deleted source: ${savedAs} (kept ${mp4Name})`);
        });
      } catch (err) {
        log(`Transcode background error: ${err.message} — keeping .webm`);
      }
    })();
  });
});


/**
 * POST /api/ratings
 * Body: { token, folder, ratings: { skills, experience, communication, clarity, adaptability } }
 * Response: { ok: true }
 */
app.post('/api/ratings', (req, res) => {
  const { token, folder, ratings } = req.body;

  if (!VALID_TOKENS.includes(token))
    return res.status(401).json({ ok: false, error: 'Invalid token' });
  if (!folder || !ratings)
    return res.status(400).json({ ok: false, error: 'Missing folder or ratings' });

  const safeFolder = sanitizeFolder(folder);
  const meta = readMeta(safeFolder);
  if (meta) {
    meta.ratings = ratings;
    meta.ratedAt = nowISO();
    writeMeta(safeFolder, meta);
    log(`ratings saved: folder=${folder} ratings=${JSON.stringify(ratings)}`);
  }

  res.json({ ok: true });
});


/**
 * POST /api/session/finish
 * Body: { token, folder, questionsCount }
 * Response: { ok: true }
 */
app.post('/api/session/finish', (req, res) => {
  const { token, folder, questionsCount } = req.body;

  if (!VALID_TOKENS.includes(token))
    return res.status(401).json({ ok: false, error: 'Invalid token' });

  const safeFolder = sanitizeFolder(folder || '');
  const meta = readMeta(safeFolder);
  if (meta) {
    meta.finishedAt      = nowISO();
    meta.questionsCount  = questionsCount;
    meta.status          = 'finished';
    writeMeta(safeFolder, meta);

    // Fire-and-forget: webhook + email
    sendWebhook(meta).catch(err => log(`Webhook error: ${err.message}`));
    sendEmailNotification(meta).catch(err => log(`Email error: ${err.message}`));
  }

  log(`session/finish: folder=${folder} questions=${questionsCount}`);
  res.json({ ok: true });
});


// ─────────────────────────────────────────────
// FILE UPLOAD ENDPOINT (for file_upload questions)
// ─────────────────────────────────────────────
const fileUpload = multer({
  storage: multer.diskStorage({
    destination: (req, file, cb) => {
      const folder = sanitizeFolder(req.body.folder);
      const dir = path.join(UPLOAD_DIR, folder);
      fs.mkdirSync(dir, { recursive: true });
      cb(null, dir);
    },
    filename: (req, file, cb) => {
      const idx = parseInt(req.body.questionIndex, 10);
      const ext = path.extname(file.originalname);
      const safeName = file.originalname.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
      cb(null, `Q${idx + 1}_file_${safeName}`);
    }
  }),
  limits: { fileSize: MAX_FILE_SIZE }
});

app.post('/api/upload-files', fileUpload.array('files', 10), (req, res) => {
  const { token, folder, questionIndex } = req.body;
  if (!VALID_TOKENS.includes(token))
    return res.status(401).json({ ok: false, error: 'Invalid token' });
  if (!folder || questionIndex === undefined || !req.files || req.files.length === 0)
    return res.status(400).json({ ok: false, error: 'Missing fields' });

  const idx = parseInt(questionIndex, 10);
  const safeFolder = sanitizeFolder(folder);
  const meta = readMeta(safeFolder);
  if (meta) {
    if (!meta.questions) meta.questions = [];
    meta.questions[idx] = {
      index: idx,
      type: 'file_upload',
      files: req.files.map(f => ({
        file: f.filename,
        name: f.originalname,
        sizeBytes: f.size,
        mimeType: f.mimetype
      })),
      uploadedAt: nowISO()
    };
    meta.uploadedAt = nowISO();
    writeMeta(safeFolder, meta);
  }

  log(`upload-files: folder=${folder} q=${idx} files=${req.files.length}`);
  res.json({ ok: true, count: req.files.length });
});


// ─────────────────────────────────────────────
// REVIEW API ENDPOINTS
// ─────────────────────────────────────────────

/** GET /api/sessions — list all submitted sessions */
app.get('/api/sessions', (req, res) => {
  try {
    const dirs = fs.readdirSync(UPLOAD_DIR).filter(d =>
      fs.statSync(path.join(UPLOAD_DIR, d)).isDirectory()
    );
    const sessions = dirs.map(folder => {
      const meta = readMeta(folder);
      if (!meta) return null;
      return {
        folder: meta.folder,
        userName: meta.userName,
        status: meta.status,
        reviewStatus: meta.reviewStatus,
        startedAt: meta.startedAt,
        finishedAt: meta.finishedAt,
        questionsCount: meta.questionsCount
      };
    }).filter(Boolean).sort((a, b) => {
      const da = new Date(b.finishedAt || b.startedAt || 0);
      const db = new Date(a.finishedAt || a.startedAt || 0);
      return da - db;
    });
    res.json({ ok: true, sessions });
  } catch (e) {
    res.json({ ok: true, sessions: [] });
  }
});

/** GET /api/sessions/:folder — full session detail with transcripts */
app.get('/api/sessions/:folder', (req, res) => {
  const folder = sanitizeFolder(req.params.folder);
  const meta = readMeta(folder);
  if (!meta) return res.status(404).json({ ok: false, error: 'Session not found' });

  // Load transcript.txt if it exists
  const txPath = path.join(UPLOAD_DIR, folder, 'transcript.txt');
  let transcripts = {};
  if (fs.existsSync(txPath)) {
    const txContent = fs.readFileSync(txPath, 'utf8');
    // Parse sections: ## Question N
    const sections = txContent.split(/---/);
    sections.forEach(sec => {
      const match = sec.match(/## Question (\d+)/);
      if (match) {
        const idx = parseInt(match[1], 10) - 1;
        const lines = sec.split('\n').filter(l => !l.startsWith('##') && !l.startsWith('>') && l.trim());
        transcripts[idx] = lines.join(' ').trim();
      }
    });
  }

  res.json({ ok: true, session: { ...meta, transcripts } });
});

/** POST /api/sessions/:folder/review — save review reaction */
app.post('/api/sessions/:folder/review', (req, res) => {
  const folder = sanitizeFolder(req.params.folder);
  const { review } = req.body;
  const meta = readMeta(folder);
  if (!meta) return res.status(404).json({ ok: false, error: 'Not found' });
  meta.review = review;
  meta.reviewedAt = nowISO();
  writeMeta(folder, meta);
  log(`review saved: folder=${folder} review=${review}`);
  res.json({ ok: true });
});

/** POST /api/sessions/:folder/notes — add a note */
app.post('/api/sessions/:folder/notes', (req, res) => {
  const folder = sanitizeFolder(req.params.folder);
  const { text } = req.body;
  if (!text) return res.status(400).json({ ok: false, error: 'Note text required' });
  const meta = readMeta(folder);
  if (!meta) return res.status(404).json({ ok: false, error: 'Not found' });
  if (!meta.notes) meta.notes = [];
  meta.notes.push({ text, createdAt: nowISO() });
  writeMeta(folder, meta);
  log(`note added: folder=${folder}`);
  res.json({ ok: true });
});

/** POST /api/sessions/:folder/status — set shortlist/reject */
app.post('/api/sessions/:folder/status', (req, res) => {
  const folder = sanitizeFolder(req.params.folder);
  const { reviewStatus } = req.body;
  const meta = readMeta(folder);
  if (!meta) return res.status(404).json({ ok: false, error: 'Not found' });
  meta.reviewStatus = reviewStatus;
  meta.statusChangedAt = nowISO();
  writeMeta(folder, meta);
  log(`status changed: folder=${folder} status=${reviewStatus}`);
  res.json({ ok: true });
});

/** POST /api/sessions/:folder/transcript — save a generated transcript */
app.post('/api/sessions/:folder/transcript', (req, res) => {
  const folder = sanitizeFolder(req.params.folder);
  const { questionIndex, text } = req.body;
  if (text === undefined || questionIndex === undefined)
    return res.status(400).json({ ok: false, error: 'Missing fields' });

  const txPath = path.join(UPLOAD_DIR, folder, 'transcript.txt');
  let existing = '';
  if (fs.existsSync(txPath)) existing = fs.readFileSync(txPath, 'utf8');

  // Append or replace the section for this question
  const section = `\n---\n## Question ${questionIndex + 1}\n${text}\n`;
  const marker = `## Question ${questionIndex + 1}`;
  if (existing.includes(marker)) {
    // Replace existing section
    const parts = existing.split(/---/);
    const updated = parts.map(p => p.includes(marker) ? `\n## Question ${questionIndex + 1}\n${text}\n` : p);
    fs.writeFileSync(txPath, updated.join('---'), 'utf8');
  } else {
    fs.appendFileSync(txPath, section, 'utf8');
  }

  log(`transcript saved: folder=${folder} q=${questionIndex}`);
  res.json({ ok: true });
});

/** POST /api/sessions/:folder/transcribe — trigger server-side transcription */
app.post('/api/sessions/:folder/transcribe', async (req, res) => {
  const folder = sanitizeFolder(req.params.folder);
  const meta = readMeta(folder);
  if (!meta) return res.status(404).json({ ok: false, error: 'Not found' });

  if (!process.env.OPENAI_API_KEY) {
    return res.status(400).json({ ok: false, error: 'OPENAI_API_KEY not configured on server.' });
  }

  const questions = meta.questions || [];
  let transcribed = 0;

  for (let i = 0; i < questions.length; i++) {
    const q = questions[i];
    if (!q || !q.file || q.type === 'file_upload') continue;

    // Check for video file (could be .webm or .mp4)
    const dir = path.join(UPLOAD_DIR, folder);
    let videoFile = null;
    const webm = path.join(dir, `Q${i + 1}.webm`);
    const mp4 = path.join(dir, `Q${i + 1}.mp4`);
    if (fs.existsSync(webm)) videoFile = webm;
    else if (fs.existsSync(mp4)) videoFile = mp4;

    if (!videoFile) continue;

    try {
      const qText = QUESTIONS[i] ? QUESTIONS[i].text : `Question ${i + 1}`;
      await transcribeQuestion(UPLOAD_DIR, folder, i, qText);
      transcribed++;
    } catch (e) {
      log(`Transcribe error Q${i + 1}: ${e.message}`);
    }
  }

  log(`transcribe-all: folder=${folder} transcribed=${transcribed}`);
  res.json({ ok: true, transcribed });
});

/** GET /api/stt-status — check if server-side STT is available */
app.get('/api/stt-status', (req, res) => {
  res.json({ ok: true, available: !!process.env.OPENAI_API_KEY });
});

// ─────────────────────────────────────────────
// ERROR HANDLER
app.use((err, req, res, next) => {
  log(`ERROR: ${err.message}`);
  res.status(500).json({ ok: false, error: err.message });
});


// ─────────────────────────────────────────────
// START
// ─────────────────────────────────────────────
app.listen(PORT, () => {
  log(`Server running on http://localhost:${PORT}`);
  log(`  Recording: http://localhost:${PORT}`);
  log(`  Review:    http://localhost:${PORT}/review`);
  log(`Valid tokens: ${VALID_TOKENS.length} configured`);
  log(`Upload directory: ${UPLOAD_DIR}`);
  log(`Questions loaded: ${QUESTIONS.length}`);
  if (WEBHOOK_URL) log(`Webhook: ${WEBHOOK_URL}`);
  if (SMTP_HOST)   log(`Email notifications: ${NOTIFY_EMAIL} via ${SMTP_HOST}`);
  if (process.env.OPENAI_API_KEY) log(`STT: OpenAI Whisper enabled`);
});
