// ─────────────────────────────────────────────
// CONFIG
// ─────────────────────────────────────────────
const API = '';
const MAX_RETRIES = 3;
const BACKOFF_MS = [1000, 2000, 4000];
const MAX_FILE_MB = 200;
const SIZE_WARN_MB = 150;
const SIZE_DANGER_MB = 190;

let QUESTIONS = [];
let DEFAULT_TIMER_SEC = 180;

// ─────────────────────────────────────────────
// STATE
// ─────────────────────────────────────────────
let state = {
  token: '', userName: '', folder: '',
  qIndex: 0, stream: null, recorder: null,
  chunks: [], blob: null,
  timerID: null, countdownID: null,
  remainingSec: 0, elapsedSec: 0,
  isRecording: false, isUploading: false,
  retakeUsed: [],
  uploaded: [],
  currentSizeMB: 0,
  recognition: null,
  liveTranscript: '',  // captured from live STT during recording
  selectedFiles: [],   // for file upload questions
};

// ─────────────────────────────────────────────
// LOGIN
// ─────────────────────────────────────────────
async function handleLogin() {
  const token = document.getElementById('inp-token').value.trim();
  const userName = document.getElementById('inp-name').value.trim();
  if (!token || !userName) { showLoginError('Please enter both token and name.'); return; }

  try {
    const r = await fetch(`${API}/api/verify-token`, {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ token })
    });
    if (!r.ok) { showLoginError('Invalid token. Please check and try again.'); return; }

    const qRes = await fetch(`${API}/api/questions`);
    const qData = await qRes.json();
    QUESTIONS = qData.questions;
    DEFAULT_TIMER_SEC = qData.defaultTimerSec || 180;

    const s = await fetch(`${API}/api/session/start`, {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ token, userName })
    });
    const sData = await s.json();
    if (!s.ok) { showLoginError('Failed to start session.'); return; }

    state.token = token;
    state.userName = userName;
    state.folder = sData.folder;
    state.retakeUsed = new Array(QUESTIONS.length).fill(false);
    state.uploaded = new Array(QUESTIONS.length).fill(false);

    await requestCamera();
    show('interview');
    loadQuestion();
  } catch(e) {
    showLoginError('Network error: ' + e.message);
  }
}

function showLoginError(msg) {
  const el = document.getElementById('login-error');
  el.textContent = msg; el.style.display = 'block';
}

// ─────────────────────────────────────────────
// CAMERA
// ─────────────────────────────────────────────
async function requestCamera() {
  setStatus('idle', 'Requesting camera & microphone…');

  try {
    // Release any existing stream first
    if (state.stream) {
      state.stream.getTracks().forEach(t => t.stop());
      state.stream = null;
    }

    let stream = null;

    // Attempt 1: Try both together
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: true });
    } catch(e) {
      console.warn('Video+Audio failed:', e.name);
    }

    // Attempt 2: Get them separately and combine
    if (!stream) {
      let videoStream = null, audioStream = null;
      try {
        audioStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      } catch(e) { console.warn('Audio-only failed:', e.name); }

      try {
        videoStream = await navigator.mediaDevices.getUserMedia({ video: true });
      } catch(e) { console.warn('Video-only failed:', e.name); }

      if (audioStream && videoStream) {
        // Combine both into one stream
        stream = new MediaStream([
          ...videoStream.getVideoTracks(),
          ...audioStream.getAudioTracks()
        ]);
      } else if (audioStream) {
        stream = audioStream;
      } else if (videoStream) {
        stream = videoStream;
      }
    }

    if (stream) {
      state.stream = stream;
      document.getElementById('preview').srcObject = stream;
      const videoTracks = stream.getVideoTracks();
      const audioTracks = stream.getAudioTracks();

      let readyMsg = '✓ Ready — press Record to begin.';
      if (videoTracks.length === 0 && audioTracks.length > 0) {
        readyMsg = '🎤 Microphone ready (no camera). Audio will be recorded.';
      } else if (audioTracks.length === 0 && videoTracks.length > 0) {
        readyMsg = '⚠ WARNING: No microphone! Video only — your voice will NOT be recorded.';
        setStatus('error', readyMsg);
        return true;
      }
      if (audioTracks.length > 0) {
        readyMsg += ` (Mic: ${audioTracks[0].label || 'detected'})`;
      }
      setStatus('idle', readyMsg);
      return true;
    }

    // All attempts failed
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cams = devices.filter(d => d.kind === 'videoinput');
    const mics = devices.filter(d => d.kind === 'audioinput');
    console.log('Available devices:', { cameras: cams.length, mics: mics.length, devices });

    let msg = '⚠ Could not access camera/microphone. ';
    if (cams.length === 0 && mics.length === 0) {
      msg += 'No devices detected. Please connect a camera or microphone, then click Record to retry.';
    } else {
      msg += `Found ${cams.length} camera(s), ${mics.length} mic(s) but access was blocked. Check browser permissions.`;
    }
    setStatus('error', msg);
    return false;

  } catch(e) {
    console.warn('Camera error:', e.name, e.message);
    setStatus('error', '⚠ Camera error: ' + e.message + ' — Click Record to retry.');
    return false;
  }
}

// ─────────────────────────────────────────────
// QUESTION LOADING
// ─────────────────────────────────────────────
function loadQuestion() {
  const i = state.qIndex;
  const total = QUESTIONS.length;
  const q = QUESTIONS[i];
  const isFileUpload = q.type === 'file_upload';

  document.getElementById('q-badge').textContent = `Question ${i+1} of ${total}`;
  document.getElementById('q-text').textContent = q.text;

  // Step dots
  const stepsRow = document.getElementById('steps-row');
  stepsRow.innerHTML = '';
  for (let s = 0; s < total; s++) {
    const dot = document.createElement('div');
    dot.className = 'step-dot' + (s < i ? ' done' : s === i ? ' active' : '');
    stepsRow.appendChild(dot);
  }

  // Toggle panels based on question type
  const videoPanel = document.getElementById('video-panel');
  const filePanel = document.getElementById('file-panel');
  const timerBox = document.getElementById('timer-box');

  if (isFileUpload) {
    videoPanel.classList.add('hidden');
    filePanel.classList.remove('hidden');
    timerBox.style.display = 'none';
    state.selectedFiles = [];
    renderFileList();
    document.getElementById('btn-upload-files').disabled = true;
    document.getElementById('btn-file-next').classList.add('hidden');
    setFileStatus('idle', 'Select files to upload.');
  } else {
    videoPanel.classList.remove('hidden');
    filePanel.classList.add('hidden');
    timerBox.style.display = '';

    const timerSec = q.timerSec || DEFAULT_TIMER_SEC;
    state.remainingSec = timerSec;
    updateTimerDisplay(timerSec);

    state.chunks = [];
    state.blob = null;
    state.currentSizeMB = 0;
    updateSizeBadge(0);

    btnShow('record', true); btnShow('next', false);
    btnShow('retry', false); btnShow('rerecord', false);
    setStatus('idle', 'Ready — press Record to begin.');
    stopTimer();
  }
}

// ─────────────────────────────────────────────
// FILE UPLOAD HANDLING
// ─────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  const dropzone = document.getElementById('file-dropzone');
  const fileInput = document.getElementById('file-input');

  if (dropzone) {
    dropzone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropzone.classList.add('drag-over');
    });
    dropzone.addEventListener('dragleave', () => {
      dropzone.classList.remove('drag-over');
    });
    dropzone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropzone.classList.remove('drag-over');
      addFiles(e.dataTransfer.files);
    });
  }

  if (fileInput) {
    fileInput.addEventListener('change', (e) => {
      addFiles(e.target.files);
      e.target.value = '';
    });
  }
});

function addFiles(fileList) {
  for (const f of fileList) {
    if (!state.selectedFiles.find(sf => sf.name === f.name && sf.size === f.size)) {
      state.selectedFiles.push(f);
    }
  }
  renderFileList();
  document.getElementById('btn-upload-files').disabled = state.selectedFiles.length === 0;
}

function removeFile(index) {
  state.selectedFiles.splice(index, 1);
  renderFileList();
  document.getElementById('btn-upload-files').disabled = state.selectedFiles.length === 0;
}

function renderFileList() {
  const container = document.getElementById('file-list');
  container.innerHTML = '';
  state.selectedFiles.forEach((f, i) => {
    const sizeMB = (f.size / 1024 / 1024).toFixed(1);
    const ext = f.name.split('.').pop().toLowerCase();
    const icon = { pdf: '📄', doc: '📝', docx: '📝', png: '🖼', jpg: '🖼', jpeg: '🖼' }[ext] || '📁';
    const item = document.createElement('div');
    item.className = 'file-item';
    item.innerHTML = `
      <div class="file-item-icon">${icon}</div>
      <div class="file-item-info">
        <div class="file-item-name">${f.name}</div>
        <div class="file-item-size">${sizeMB} MB</div>
      </div>
      <button class="file-item-remove" onclick="removeFile(${i})">✕</button>
    `;
    container.appendChild(item);
  });
}

async function uploadFiles() {
  if (state.selectedFiles.length === 0) return;
  state.isUploading = true;

  const prog = document.getElementById('file-upload-progress');
  const fill = document.getElementById('file-upload-fill');
  prog.classList.add('active');
  fill.style.width = '0%';
  document.getElementById('btn-upload-files').disabled = true;

  setFileStatus('uploading', 'Uploading files…');

  try {
    const fd = new FormData();
    fd.append('token', state.token);
    fd.append('folder', state.folder);
    fd.append('questionIndex', state.qIndex);
    state.selectedFiles.forEach(f => fd.append('files', f));

    const result = await xhrUpload(`${API}/api/upload-files`, fd, pct => {
      fill.style.width = pct + '%';
      setFileStatus('uploading', `Uploading… ${pct}%`);
    });

    prog.classList.remove('active');
    state.isUploading = false;

    if (!result.ok) throw new Error(result.error || 'Upload failed');

    state.uploaded[state.qIndex] = true;
    setFileStatus('success', `✓ ${state.selectedFiles.length} file(s) uploaded successfully.`);
    toast('Files uploaded!');

    document.getElementById('btn-upload-files').classList.add('hidden');
    document.getElementById('btn-file-skip').classList.add('hidden');
    const btnFileNext = document.getElementById('btn-file-next');
    btnFileNext.classList.remove('hidden');

    if (state.qIndex >= QUESTIONS.length - 1) {
      btnFileNext.textContent = 'Finish ✓';
      btnFileNext.onclick = finishSession;
    } else {
      btnFileNext.textContent = 'Next →';
      btnFileNext.onclick = proceedToNext;
    }
  } catch(e) {
    prog.classList.remove('active');
    state.isUploading = false;
    setFileStatus('error', 'Upload failed: ' + e.message);
    document.getElementById('btn-upload-files').disabled = false;
  }
}

function setFileStatus(type, text) {
  const el = document.getElementById('file-status-bar');
  el.className = 'status-bar ' + type;
  document.getElementById('file-status-text').textContent = text;
}

function skipFileUpload() {
  if (state.qIndex >= QUESTIONS.length - 1) {
    finishSession();
  } else {
    proceedToNext();
  }
}

// ─────────────────────────────────────────────
// COUNTDOWN TIMER
// ─────────────────────────────────────────────
function startCountdown() {
  const q = QUESTIONS[state.qIndex];
  state.remainingSec = q.timerSec || DEFAULT_TIMER_SEC;
  state.elapsedSec = 0;
  updateTimerDisplay(state.remainingSec);

  state.countdownID = setInterval(() => {
    state.remainingSec--;
    state.elapsedSec++;
    updateTimerDisplay(state.remainingSec);

    if (state.remainingSec <= 0) {
      clearInterval(state.countdownID);
      state.countdownID = null;
      setStatus('time-warning', '⏰ Time is up! You may continue or press Next to submit.');
    } else if (state.remainingSec <= 10) {
      document.getElementById('timer-value').className = 'timer-value danger';
    } else if (state.remainingSec <= 30) {
      document.getElementById('timer-value').className = 'timer-value warning';
    }
  }, 1000);
}

function updateTimerDisplay(sec) {
  const m = Math.floor(Math.max(0, sec) / 60);
  const s = String(Math.max(0, sec) % 60).padStart(2, '0');
  document.getElementById('timer-value').textContent = `${m}:${s}`;
}

function stopTimer() {
  if (state.countdownID) { clearInterval(state.countdownID); state.countdownID = null; }
  document.getElementById('timer-value').className = 'timer-value';
}

// ─────────────────────────────────────────────
// SIZE TRACKING
// ─────────────────────────────────────────────
function updateSizeBadge(mb) {
  const badge = document.getElementById('size-badge');
  if (mb <= 0) { badge.classList.remove('active','warning','danger'); return; }
  badge.classList.add('active');
  badge.textContent = `${mb.toFixed(1)} MB`;
  badge.classList.toggle('warning', mb >= SIZE_WARN_MB && mb < SIZE_DANGER_MB);
  badge.classList.toggle('danger', mb >= SIZE_DANGER_MB);

  if (mb >= SIZE_DANGER_MB && state.isRecording) {
    setStatus('error', `⚠ Recording near size limit (${mb.toFixed(1)} MB). Consider stopping.`);
  } else if (mb >= SIZE_WARN_MB && state.isRecording) {
    setStatus('recording', `● Recording… (${mb.toFixed(1)} MB — approaching limit)`);
  }
}

// ─────────────────────────────────────────────
// RECORDING
// ─────────────────────────────────────────────
async function startRecording() {
  // If no stream, try to get camera access first
  if (!state.stream) {
    setStatus('idle', 'Retrying camera access…');
    const ok = await requestCamera();
    if (!ok || !state.stream) {
      toast('Camera not available — cannot record.');
      return;
    }
  }

  // Block recording if no audio track (voice won't be captured)
  const audioTracks = state.stream.getAudioTracks();
  if (audioTracks.length === 0) {
    setStatus('error', '🔇 No microphone detected — your voice will not be recorded. Please allow microphone access in your browser settings, then reload the page.');
    toast('Microphone required to record!');
    // Try to get mic access again
    try {
      const micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
      micStream.getAudioTracks().forEach(t => state.stream.addTrack(t));
      setStatus('idle', '✓ Microphone connected! Press Record to begin.');
      toast('Microphone connected!');
    } catch(e) {
      console.warn('Mic retry failed:', e.name, e.message);
    }
    return;
  }

  try {
    state.chunks = [];
    state.currentSizeMB = 0;
    state.recorder = new MediaRecorder(state.stream);
    state.isRecording = true;

    state.recorder.ondataavailable = e => {
      if (e.data.size > 0) {
        state.chunks.push(e.data);
        state.currentSizeMB += e.data.size / (1024 * 1024);
        updateSizeBadge(state.currentSizeMB);
      }
    };

    state.recorder.start(500);
    startCountdown();
    startLiveSTT();

    setStatus('recording', '● Recording…');
    document.getElementById('rec-indicator').classList.add('active');

    // Reset btn-next onclick to stopAndUpload (it gets changed after upload)
    const btnNext = document.getElementById('btn-next');
    btnNext.onclick = function() { stopAndUpload(); };
    btnNext.textContent = 'Next →';

    btnShow('record', false); btnShow('next', true);
  } catch(e) {
    console.error('Recording failed:', e);
    setStatus('error', '⚠ Recording failed: ' + e.message);
    toast('Could not start recording.');
  }
}

// ─────────────────────────────────────────────
// UPLOAD
// ─────────────────────────────────────────────
async function stopAndUpload() {
  stopTimer();
  stopLiveSTT();
  state.isRecording = false;
  document.getElementById('rec-indicator').classList.remove('active');

  await new Promise(resolve => {
    state.recorder.onstop = resolve;
    state.recorder.stop();
  });

  state.blob = new Blob(state.chunks, { type: 'video/webm' });
  const sizeMB = state.blob.size / (1024 * 1024);

  if (state.blob.size > MAX_FILE_MB * 1024 * 1024) {
    setStatus('error', `File too large (${sizeMB.toFixed(1)} MB, max ${MAX_FILE_MB} MB).`);
    btnShow('retry', true); btnShow('next', false);
    return;
  }

  btnShow('next', false);
  const isRetake = state.retakeUsed[state.qIndex];
  await uploadWithRetry(state.blob, state.qIndex, 0, isRetake);
}

async function uploadWithRetry(blob, qIndex, attempt, isRetake) {
  state.isUploading = true;
  const prog = document.getElementById('upload-progress');
  const fill = document.getElementById('upload-fill');
  prog.classList.add('active');
  fill.style.width = '0%';
  const sizeMB = (blob.size / (1024 * 1024)).toFixed(1);

  if (attempt > 0) {
    setStatus('retrying', `Retrying… (attempt ${attempt + 1}/${MAX_RETRIES + 1})`);
    await sleep(BACKOFF_MS[attempt - 1] || 4000);
  } else {
    setStatus('uploading', `Uploading… 0% (0 / ${sizeMB} MB)`);
  }

  try {
    const fd = new FormData();
    fd.append('token', state.token);
    fd.append('folder', state.folder);
    fd.append('questionIndex', qIndex);
    fd.append('isRetake', isRetake ? 'true' : 'false');
    fd.append('video', blob, `Q${qIndex + 1}${isRetake ? '_retake' : ''}.webm`);

    const result = await xhrUpload(`${API}/api/upload-one`, fd, pct => {
      fill.style.width = pct + '%';
      const uploaded = (blob.size * pct / 100 / 1024 / 1024).toFixed(1);
      setStatus('uploading', `Uploading… ${pct}% (${uploaded} / ${sizeMB} MB)`);
    });

    prog.classList.remove('active');
    state.isUploading = false;
    if (!result.ok) throw new Error(result.error || 'Upload failed');

    state.uploaded[qIndex] = true;
    setStatus('success', `✓ Q${qIndex + 1} uploaded successfully.`);
    toast(`Question ${qIndex + 1} saved!`);

    // Save live transcript if captured
    if (state.liveTranscript && state.liveTranscript.trim()) {
      try {
        await fetch(`${API}/api/sessions/${encodeURIComponent(state.folder)}/transcript`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ questionIndex: qIndex, text: state.liveTranscript.trim() })
        });
        console.log(`Transcript saved for Q${qIndex + 1}`);
      } catch(e) { console.warn('Save transcript error:', e); }
    }

    showPostUploadButtons();

  } catch(e) {
    prog.classList.remove('active');
    state.isUploading = false;
    if (attempt < MAX_RETRIES) {
      await uploadWithRetry(blob, qIndex, attempt + 1, isRetake);
    } else {
      setStatus('error', `Upload failed after ${MAX_RETRIES + 1} attempts.`);
      btnShow('retry', true);
    }
  }
}

function showPostUploadButtons() {
  btnShow('record', false); btnShow('next', false); btnShow('retry', false);
  if (!state.retakeUsed[state.qIndex]) { btnShow('rerecord', true); }

  if (state.qIndex < QUESTIONS.length - 1) {
    btnShow('next', true);
    document.getElementById('btn-next').textContent = 'Next →';
    document.getElementById('btn-next').onclick = proceedToNext;
  } else {
    btnShow('next', true);
    document.getElementById('btn-next').textContent = 'Finish ✓';
    document.getElementById('btn-next').onclick = finishSession;
  }
}

function xhrUpload(url, formData, onProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.upload.onprogress = e => {
      if (e.lengthComputable) onProgress(Math.round(e.loaded / e.total * 100));
    };
    xhr.onload = () => {
      try { resolve(JSON.parse(xhr.responseText)); }
      catch { reject(new Error('Invalid server response')); }
    };
    xhr.onerror = () => reject(new Error('Network error'));
    xhr.send(formData);
  });
}

async function retryUpload() {
  btnShow('retry', false);
  const isRetake = state.retakeUsed[state.qIndex];
  await uploadWithRetry(state.blob, state.qIndex, 0, isRetake);
}

function handleRerecord() {
  stopLiveSTT();
  state.retakeUsed[state.qIndex] = true;
  state.chunks = []; state.blob = null;
  state.currentSizeMB = 0; updateSizeBadge(0);
  btnShow('rerecord', false); btnShow('next', false);
  btnShow('record', true);
  setStatus('idle', 'Re-record ready — press Record.');
}

function proceedToNext() {
  state.qIndex++;
  if (state.qIndex >= QUESTIONS.length) { finishSession(); }
  else { loadQuestion(); }
}

// ─────────────────────────────────────────────
// FINISH
// ─────────────────────────────────────────────
async function finishSession() {
  if (state.isRecording || state.isUploading) {
    toast('Please wait for the current operation to finish.'); return;
  }
  try {
    await fetch(`${API}/api/session/finish`, {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ token: state.token, folder: state.folder, questionsCount: state.qIndex + 1 })
    });
  } catch(e) { /* best effort */ }

  if (state.stream) state.stream.getTracks().forEach(t => t.stop());
  document.getElementById('finish-sub').innerHTML =
    `${state.qIndex + 1} response(s) submitted.<br>Folder: <code>${state.folder}</code><br>You may close this window.`;
  show('finish');
}

// ─────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────
function show(screen) {
  ['login','interview','finish'].forEach(s => {
    document.getElementById(`screen-${s}`).style.display = (s === screen) ? 'block' : 'none';
  });
}

function setStatus(type, text) {
  const el = document.getElementById('status-bar');
  el.className = 'status-bar ' + type;
  document.getElementById('status-text').textContent = text;
}

function btnShow(id, visible) {
  const el = document.getElementById(`btn-${id}`);
  if (!el) return;
  if (visible) el.classList.remove('hidden');
  else el.classList.add('hidden');
}

function toast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg; t.classList.add('show');
  setTimeout(() => t.classList.remove('show'), 2500);
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

// ─────────────────────────────────────────────
// LIVE SPEECH-TO-TEXT (Web Speech API)
// ─────────────────────────────────────────────
function startLiveSTT() {
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRecognition) { console.warn('Web Speech API not supported.'); return; }

  const caption = document.getElementById('live-caption');
  caption.classList.add('active');
  caption.textContent = '';

  const recognition = new SpeechRecognition();
  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.lang = 'en-US';
  let finalTranscript = '';
  state.liveTranscript = '';

  recognition.onresult = (event) => {
    let interim = '';
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const text = event.results[i][0].transcript;
      if (event.results[i].isFinal) { finalTranscript += text + ' '; state.liveTranscript = finalTranscript; }
      else { interim += text; }
    }
    const displayFinal = finalTranscript.slice(-200);
    caption.innerHTML = displayFinal + '<span class="interim">' + interim + '</span>';
    caption.scrollTop = caption.scrollHeight;
  };

  recognition.onerror = (event) => {
    if (event.error !== 'no-speech') console.warn('STT error:', event.error);
  };
  recognition.onend = () => {
    if (state.isRecording && state.recognition) {
      try { recognition.start(); } catch(e) { /* ignore */ }
    }
  };

  recognition.start();
  state.recognition = recognition;
}

function stopLiveSTT() {
  const caption = document.getElementById('live-caption');
  caption.classList.remove('active');
  if (state.recognition) {
    try { state.recognition.stop(); } catch(e) { /* ignore */ }
    state.recognition = null;
  }
}
