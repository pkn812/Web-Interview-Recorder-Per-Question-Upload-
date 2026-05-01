/**
 * stt.js – (Bonus) Speech-to-Text per question
 *
 * Strategy: Uses OpenAI Whisper API (best accuracy/cost trade-off).
 * Called by server.js after each successful upload-one.
 *
 * Install extra dep:  npm install openai form-data
 * Set env:           OPENAI_API_KEY=sk-...
 *
 * Why Whisper?
 *  - Best accuracy for mixed Thai/English (this project's likely use case)
 *  - Affordable: ~$0.006/min
 *  - No local GPU needed
 *  - Simple REST API, same pattern as our other calls
 */

const fs      = require('fs');
const path    = require('path');

let openai = null;

function getClient() {
  if (!openai) {
    const { OpenAI } = require('openai');
    openai = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });
  }
  return openai;
}

/**
 * Transcribe a single question video and append to transcript.txt
 * @param {string} uploadDir  - base uploads directory
 * @param {string} folder     - session folder name
 * @param {number} qIndex     - 0-based question index
 * @param {string} question   - question text (for labeling)
 */
async function transcribeQuestion(uploadDir, folder, qIndex, question) {
  if (!process.env.OPENAI_API_KEY) {
    console.warn('[STT] OPENAI_API_KEY not set, skipping transcription.');
    return;
  }

  const videoPath = path.join(uploadDir, folder, `Q${qIndex + 1}.webm`);
  const txPath    = path.join(uploadDir, folder, 'transcript.txt');

  if (!fs.existsSync(videoPath)) {
    console.warn(`[STT] File not found: ${videoPath}`);
    return;
  }

  try {
    const client = getClient();
    const transcription = await client.audio.transcriptions.create({
      model: 'whisper-1',
      file:  fs.createReadStream(videoPath),
      response_format: 'text',
    });

    // Append labeled section to transcript.txt
    const section = [
      `\n---`,
      `## Question ${qIndex + 1}`,
      `> ${question}`,
      ``,
      transcription.trim(),
      ``
    ].join('\n');

    fs.appendFileSync(txPath, section, 'utf8');
    console.log(`[STT] Q${qIndex + 1} transcribed → transcript.txt`);
  } catch (err) {
    console.error(`[STT] Error on Q${qIndex + 1}: ${err.message}`);
    // Non-fatal: recording still saved, transcript section skipped
  }
}

module.exports = { transcribeQuestion };
