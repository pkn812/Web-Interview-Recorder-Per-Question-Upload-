# Web Interview Recorder & Review Platform

A complete platform for conducting asynchronous video interviews and reviewing candidates. Candidates can record video responses and upload files, while recruiters can review videos, read auto-generated transcripts, add notes, and shortlist candidates.

## Features

* **Candidate Recording Interface (`/`)**
  * Record video answers to predefined questions
  * File upload support for resumes/portfolios
  * Live speech-to-text captions during recording (Chrome/Edge)
  * Real-time video transcoding to MP4 for cross-browser compatibility

* **Recruiter Review Interface (`/review`)**
  * Hirevire-style dashboard to review submitted interviews
  * Watch candidate videos and download uploaded files
  * View transcripts (auto-captured during recording or generated via AI)
  * Emoji reactions and timeline of candidate actions
  * Add private notes and mark candidates as Shortlisted/Rejected

## Prerequisites

* **Node.js** (v18 or higher recommended)
* **Webcam & Microphone** (required for candidates recording interviews)
* Chrome or Edge browser (recommended for Live Speech-to-Text)

## Installation & Setup

1. **Install dependencies:**
   Open a terminal in the project folder and run:
   ```bash
   npm install
   ```

2. **Start the server:**
   ```bash
   npm start
   ```
   *Alternatively, you can use `npm run dev` to start with nodemon (auto-restarts on code changes).*

3. **Access the application:**
   * Candidate Interface: http://localhost:3000
   * Recruiter Review: http://localhost:3000/review

## Configuration

### 1. Questions Config (`questions.json`)
Edit this file to change the interview questions.
* **`text`**: The question text.
* **`type`**: `"video"` (default) for webcam recording, or `"file_upload"` for file submissions.
* **`timerSec`**: Time limit for the answer in seconds.

### 2. Valid Tokens (`server.js`)
By default, candidates need an invitation token to access the interview.
You can configure valid tokens in `server.js` inside the `VALID_TOKENS` array.
* Current default tokens: `invite-xyz`, `token-123`
* To access with a token: `http://localhost:3000/?token=invite-xyz`
* *(Note: During testing, any name input works even without a token if validation is bypassed)*

### 3. AI Transcriptions (Optional)
To enable server-side, highly accurate video transcriptions using OpenAI Whisper:
1. Get an OpenAI API Key.
2. Start the server with the key as an environment variable:
   * **Windows (PowerShell):** `$env:OPENAI_API_KEY="sk-your-key"; npm start`
   * **Mac/Linux:** `OPENAI_API_KEY="sk-your-key" npm start`
3. In the `/review` page, click "📝 Generate All Transcripts (AI)" to transcribe the videos.

## Folder Structure

* `server.js` - Main Express backend server
* `app.js` / `index.html` / `style.css` - Frontend for Candidate Recording
* `review.js` / `review.html` / `review.css` - Frontend for Recruiter Review
* `questions.json` - Configuration for interview questions
* `uploads/` - Automatically created folder where all candidate videos, files, and metadata are stored

## Troubleshooting

* **Camera/Microphone not found:** Ensure no other applications (like Zoom or Teams) are using the camera. Click the padlock icon in the browser's address bar to ensure camera and microphone permissions are allowed for `localhost`.
* **No audio in recordings:** Ensure your microphone is properly selected in Windows Privacy Settings and the browser has permission. The app will block recording if it cannot detect a microphone.
