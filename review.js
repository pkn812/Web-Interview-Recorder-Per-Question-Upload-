// ─────────────────────────────────────────────
// STATE
// ─────────────────────────────────────────────
let sessions = [];
let currentIndex = 0;
let currentSession = null;
let questions = [];
let sttAvailable = false;

// ─────────────────────────────────────────────
// INIT
// ─────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', async () => {
  initTabs();
  initReactions();
  // Check if server-side STT (OpenAI Whisper) is available
  try {
    const sttRes = await fetch('/api/stt-status');
    const sttData = await sttRes.json();
    sttAvailable = sttData.available;
  } catch(e) { /* ignore */ }
  await loadSessions();
});

async function loadSessions() {
  try {
    const res = await fetch('/api/sessions');
    const data = await res.json();
    sessions = data.sessions || [];

    const qRes = await fetch('/api/questions');
    const qData = await qRes.json();
    questions = qData.questions || [];

    document.getElementById('loading-state').classList.add('hidden');

    if (sessions.length === 0) {
      document.getElementById('empty-state').classList.remove('hidden');
      return;
    }

    document.getElementById('review-layout').classList.remove('hidden');
    document.getElementById('bottom-bar').classList.remove('hidden');
    document.getElementById('topbar-count').textContent = `${sessions.length} candidate(s)`;
    loadCandidate(0);
  } catch (e) {
    document.getElementById('loading-state').innerHTML =
      `<div class="empty-icon">⚠️</div><div>Failed to load: ${e.message}</div>`;
  }
}

// ─────────────────────────────────────────────
// LOAD CANDIDATE
// ─────────────────────────────────────────────
async function loadCandidate(index) {
  currentIndex = index;
  const folder = sessions[index].folder;

  const res = await fetch(`/api/sessions/${encodeURIComponent(folder)}`);
  const data = await res.json();
  currentSession = data.session;

  renderCandidateInfo();
  renderQuestionCards();
  updateNavButtons();
  updateStatusPill();
  loadReaction();
  loadNotes();
  loadTimeline();
}

function renderCandidateInfo() {
  const s = currentSession;
  document.getElementById('candidate-name').textContent = s.userName || 'Unknown';
  document.getElementById('submitted-at').textContent = s.finishedAt
    ? `Submitted on ${formatDate(s.finishedAt)}`
    : `Started on ${formatDate(s.startedAt)}`;
  document.getElementById('info-folder').textContent = s.folder;
  document.getElementById('info-questions').textContent =
    `${(s.questions || []).filter(Boolean).length} answered`;
  document.getElementById('info-status').textContent = s.status || 'in progress';
}

// ─────────────────────────────────────────────
// QUESTION CARDS
// ─────────────────────────────────────────────
function renderQuestionCards() {
  const panel = document.getElementById('right-panel');
  panel.innerHTML = '';
  const qs = currentSession.questions || [];
  const total = questions.length || qs.length;

  for (let i = 0; i < total; i++) {
    const qConfig = questions[i] || {};
    const qData = qs[i];
    const card = document.createElement('div');
    card.className = 'question-card';
    card.id = `qcard-${i}`;

    const type = qConfig.type || 'video';
    const hasResponse = qData && qData.file;
    const hasFiles = qData && qData.files && qData.files.length > 0;
    const timeStr = qConfig.timerSec ? formatDuration(qConfig.timerSec) : '';
    const attempts = qData && qData.retake ? '2 Attempts' : '1 Attempt';

    let headerRight = '';
    if (type === 'video' && hasResponse) {
      headerRight = `<div class="q-meta">
        <span class="q-badge">⏱ ${timeStr} • ${attempts}</span>
        <button class="q-menu">⋮</button>
      </div>`;
    }

    let contentHTML = '';

    if (type === 'file_upload') {
      if (hasFiles) {
        contentHTML = qData.files.map(f => {
          const ext = f.name ? f.name.split('.').pop().toLowerCase() : 'file';
          const icon = { pdf:'📄', doc:'📝', docx:'📝', png:'🖼', jpg:'🖼' }[ext] || '📁';
          const sizeStr = f.sizeBytes ? (f.sizeBytes / 1024 / 1024).toFixed(1) + ' MB' : '';
          return `<div class="q-file-display">
            <div class="q-file-icon">${icon}</div>
            <div class="q-file-info">
              <div class="q-file-name">${f.name || f.file}</div>
              <div class="q-file-size">${sizeStr}</div>
            </div>
            <a class="q-file-link" href="/uploads/${currentSession.folder}/${f.file}" target="_blank" download>Download</a>
          </div>`;
        }).join('');
      } else {
        contentHTML = `<div class="q-file-display">
          <div class="q-file-icon">📭</div>
          <div class="q-file-info"><div class="q-file-name">No files uploaded</div></div>
        </div>`;
      }
    } else {
      // Video question
      if (hasResponse) {
        const videoSrc = `/uploads/${currentSession.folder}/${qData.file}`;
        contentHTML = `<div class="q-video-wrap">
          <video controls preload="metadata" src="${videoSrc}"></video>
        </div>`;
      } else {
        contentHTML = `<div class="q-file-display">
          <div class="q-file-icon">🎥</div>
          <div class="q-file-info"><div class="q-file-name">No video response</div></div>
        </div>`;
      }
    }

    // Transcript
    const transcript = currentSession.transcripts ? currentSession.transcripts[i] : null;
    let transcriptHTML = '';
    if (type === 'video') {
      if (transcript) {
        transcriptHTML = `<div class="q-transcript">
          <div class="q-transcript-header">
            <span class="q-transcript-label">Transcript:</span>
            <button class="q-transcript-copy" onclick="copyTranscript(${i})">📋 Copy</button>
          </div>
          <div class="q-transcript-text" id="transcript-${i}">${transcript}</div>
        </div>`;
      } else if (hasResponse) {
        transcriptHTML = `<div class="q-transcript">
          <div class="q-transcript-header">
            <span class="q-transcript-label">Transcript:</span>
          </div>
          <div class="q-transcript-text" id="transcript-${i}" style="color:#9ca3af;font-style:italic;">No transcript captured during recording. New recordings with microphone will auto-generate transcripts.</div>
        </div>`;
      }
    }

    card.innerHTML = `
      <div class="question-card-header">
        <span class="q-counter">Question ${i + 1} of ${total}</span>
        ${headerRight}
      </div>
      <div class="q-text">${qConfig.text || `Question ${i + 1}`}</div>
      ${contentHTML}
      ${transcriptHTML}
    `;
    panel.appendChild(card);
  }

  // Add "Generate All Transcripts" button
  const transcriptBar = document.createElement('div');
  transcriptBar.style.cssText = 'display:flex;gap:12px;align-items:center;';
  const genAllBtn = document.createElement('button');
  genAllBtn.className = 'followup-btn';
  genAllBtn.innerHTML = sttAvailable
    ? '📝 Generate All Transcripts (AI)'
    : '🎤 Generate All Transcripts (Browser)';
  genAllBtn.onclick = () => generateAllTranscripts();
  transcriptBar.appendChild(genAllBtn);
  panel.appendChild(transcriptBar);

  // Add followup button at bottom
  const followup = document.createElement('button');
  followup.className = 'followup-btn';
  followup.innerHTML = 'Ask Followup Questions ✉';
  followup.onclick = () => toast('Followup questions feature coming soon!');
  panel.appendChild(followup);
}

// ─────────────────────────────────────────────
// COPY TRANSCRIPT
// ─────────────────────────────────────────────
function copyTranscript(index) {
  const el = document.getElementById(`transcript-${index}`);
  if (!el) return;
  navigator.clipboard.writeText(el.textContent).then(() => {
    toast('Transcript copied!');
  });
}

async function generateTranscript(index) {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) {
    toast('Speech Recognition not supported in this browser. Use Chrome.');
    return;
  }

  // Request microphone permission first
  try {
    const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    micStream.getTracks().forEach(t => t.stop()); // release immediately, we just needed the permission
  } catch(e) {
    toast('Microphone access required for transcript generation. Please allow and try again.');
    return;
  }

  const card = document.getElementById(`qcard-${index}`);
  const video = card ? card.querySelector('video') : null;
  if (!video) { toast('No video found for this question.'); return; }

  const textEl = document.getElementById(`transcript-${index}`);
  textEl.style.color = '';
  textEl.style.fontStyle = '';
  textEl.textContent = '🎤 Listening… (playing video audio)';

  // Play the video to feed audio to the browser
  video.currentTime = 0;
  video.muted = false;
  video.volume = 0.3;
  await video.play();

  const recognition = new SpeechRecognition();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = 'en-US';

  let finalTranscript = '';

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const t = event.results[i][0].transcript;
      if (event.results[i].isFinal) finalTranscript += t + ' ';
      else interim += t;
    }
    textEl.textContent = finalTranscript + interim;
  };

  recognition.onerror = (e) => {
    if (e.error !== 'no-speech') console.warn('STT error:', e.error);
  };

  recognition.onend = () => {
    if (!video.paused && !video.ended) {
      try { recognition.start(); } catch(e) { /* ignore */ }
    }
  };

  video.onended = () => {
    try { recognition.stop(); } catch(e) {}
    video.muted = true;
    if (finalTranscript.trim()) {
      textEl.textContent = finalTranscript.trim();
      // Save transcript to server
      saveTranscript(index, finalTranscript.trim());
      toast('Transcript generated!');
    } else {
      textEl.textContent = 'No speech detected. Try playing the video louder.';
    }
  };

  video.onpause = () => {
    if (video.ended) return;
    try { recognition.stop(); } catch(e) {}
  };

  recognition.start();
}

async function saveTranscript(index, text) {
  try {
    await fetch(`/api/sessions/${encodeURIComponent(currentSession.folder)}/transcript`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ questionIndex: index, text })
    });
  } catch(e) { console.warn('Save transcript error:', e); }
}

async function generateAllTranscripts() {
  if (sttAvailable) {
    // Use server-side OpenAI Whisper
    toast('Generating transcripts with AI… This may take a moment.');
    // Update all transcript sections to show loading
    const total = questions.length;
    for (let i = 0; i < total; i++) {
      const textEl = document.getElementById(`transcript-${i}`);
      if (textEl && textEl.textContent.includes('No transcript')) {
        textEl.style.color = '';
        textEl.style.fontStyle = 'italic';
        textEl.textContent = '⏳ Generating transcript…';
      }
    }

    try {
      const res = await fetch(`/api/sessions/${encodeURIComponent(currentSession.folder)}/transcribe`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' }
      });
      const data = await res.json();
      if (!data.ok) {
        toast('Transcription failed: ' + (data.error || 'Unknown error'));
        return;
      }
      toast(`${data.transcribed} question(s) transcribed!`);
      // Reload the candidate to show transcripts
      await loadCandidate(currentIndex);
    } catch(e) {
      toast('Transcription error: ' + e.message);
    }
  } else {
    // Browser-based: generate one at a time
    toast('Using browser speech recognition. Click each "Generate Transcript" button and let the video play.');
  }
}

// ─────────────────────────────────────────────
// REACTIONS
// ─────────────────────────────────────────────
function initReactions() {
  document.querySelectorAll('.reaction-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const val = parseInt(btn.dataset.value);
      document.querySelectorAll('.reaction-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      await saveReview(val);
    });
  });
}

function loadReaction() {
  document.querySelectorAll('.reaction-btn').forEach(b => b.classList.remove('active'));
  if (currentSession.review) {
    const btn = document.querySelector(`.reaction-btn[data-value="${currentSession.review}"]`);
    if (btn) btn.classList.add('active');
  }
}

async function saveReview(value) {
  try {
    await fetch(`/api/sessions/${encodeURIComponent(currentSession.folder)}/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ review: value })
    });
    currentSession.review = value;
    toast('Review saved!');
  } catch (e) { console.warn('Save review error:', e); }
}

// ─────────────────────────────────────────────
// NOTES
// ─────────────────────────────────────────────
function initTabs() {
  document.querySelectorAll('.notes-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      document.querySelectorAll('.notes-tab').forEach(t => t.classList.remove('active'));
      tab.classList.add('active');
      const target = tab.dataset.tab;
      document.getElementById('notes-panel').classList.toggle('hidden', target !== 'notes');
      document.getElementById('timeline-panel').classList.toggle('hidden', target !== 'timeline');
    });
  });
}

function loadNotes() {
  const list = document.getElementById('notes-list');
  list.innerHTML = '';
  const notes = currentSession.notes || [];
  notes.forEach(n => {
    const item = document.createElement('div');
    item.className = 'note-item';
    item.innerHTML = `${n.text}<div class="note-item-time">${formatDate(n.createdAt)}</div>`;
    list.appendChild(item);
  });
}

function loadTimeline() {
  const list = document.getElementById('timeline-list');
  list.innerHTML = '';
  const events = [];
  if (currentSession.startedAt) events.push({ text: 'Session started', time: currentSession.startedAt });
  (currentSession.questions || []).forEach((q, i) => {
    if (q && q.uploadedAt) events.push({ text: `Q${i + 1} uploaded`, time: q.uploadedAt });
  });
  if (currentSession.finishedAt) events.push({ text: 'Session completed', time: currentSession.finishedAt });
  if (currentSession.reviewStatus) events.push({ text: `Marked as ${currentSession.reviewStatus}`, time: currentSession.statusChangedAt || '' });

  events.forEach(ev => {
    const item = document.createElement('div');
    item.className = 'timeline-item';
    item.innerHTML = `<div class="timeline-dot"></div>
      <div><div class="timeline-text">${ev.text}</div>
      <div class="timeline-time">${formatDate(ev.time)}</div></div>`;
    list.appendChild(item);
  });
}

async function addNote() {
  const input = document.getElementById('note-input');
  const text = input.value.trim();
  if (!text) return;

  try {
    await fetch(`/api/sessions/${encodeURIComponent(currentSession.folder)}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text })
    });
    if (!currentSession.notes) currentSession.notes = [];
    currentSession.notes.push({ text, createdAt: new Date().toISOString() });
    loadNotes();
    input.value = '';
    toast('Note added!');
  } catch (e) { console.warn('Add note error:', e); }
}

function clearNote() {
  document.getElementById('note-input').value = '';
}

// ─────────────────────────────────────────────
// STATUS ACTIONS
// ─────────────────────────────────────────────
async function shortlistCandidate() {
  await setStatus('shortlisted');
}

async function rejectCandidate() {
  await setStatus('rejected');
}

async function setStatus(status) {
  try {
    await fetch(`/api/sessions/${encodeURIComponent(currentSession.folder)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ reviewStatus: status })
    });
    currentSession.reviewStatus = status;
    updateStatusPill();
    toast(`Candidate ${status}!`);
  } catch (e) { console.warn('Set status error:', e); }
}

function updateStatusPill() {
  const pill = document.getElementById('status-pill');
  const status = currentSession.reviewStatus || 'to_review';
  pill.classList.remove('shortlisted', 'rejected');
  if (status === 'shortlisted') {
    pill.textContent = 'Shortlisted';
    pill.classList.add('shortlisted');
  } else if (status === 'rejected') {
    pill.textContent = 'Rejected';
    pill.classList.add('rejected');
  } else {
    pill.textContent = 'To be reviewed';
  }
}

function shareCandidate() {
  const url = `${window.location.origin}/review?folder=${currentSession.folder}`;
  navigator.clipboard.writeText(url).then(() => toast('Link copied to clipboard!'));
}

// ─────────────────────────────────────────────
// NAVIGATION
// ─────────────────────────────────────────────
function prevCandidate() {
  if (currentIndex > 0) loadCandidate(currentIndex - 1);
}
function nextCandidate() {
  if (currentIndex < sessions.length - 1) loadCandidate(currentIndex + 1);
}
function updateNavButtons() {
  document.getElementById('btn-prev').disabled = currentIndex === 0;
  document.getElementById('btn-next-candidate').disabled = currentIndex >= sessions.length - 1;
  document.getElementById('topbar-count').textContent =
    `${currentIndex + 1} of ${sessions.length} candidate(s)`;
}

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
function formatDate(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', {
    month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit'
  });
}

function formatDuration(sec) {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m}m ${s}s` : `${m}m 0s`;
}

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}
