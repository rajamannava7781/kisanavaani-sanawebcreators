# Deploying KisanVaani to Netlify

## Why Image Recognition Fails on Static-Only Netlify Drop
Dragging and dropping `dist/` (or a static folder) onto **app.netlify.com/drop** only hosts static HTML/JS/CSS — **Netlify Drop does NOT deploy `netlify/functions/`**, so `/api/analyze` (photo recognition) and `/api/tts` will return the SPA HTML page instead of AI results.

## How to Deploy With Full Image Recognition & Regional Voice

1. Unzip `kisanvaani-netlify.zip` into a folder on your computer.
2. Deploy using **Netlify CLI** or **Git import** (so Netlify builds and deploys `netlify/functions/`):
   ```bash
   npm install
   npx netlify-cli login
   npx netlify-cli init
   npx netlify-cli deploy --build --prod
   ```
   *(Or push the unzipped folder to GitHub/GitLab and import the repository in Netlify.)*
3. In Netlify Dashboard -> **Site configuration -> Environment variables**, add:
   - **Key**: `GEMINI_API_KEY`
   - **Value**: Your Gemini API key from Google AI Studio
4. Trigger a redeploy (**Deploys -> Trigger deploy -> Deploy site**) after saving `GEMINI_API_KEY` so the serverless functions pick up the key.

> Note: Serverless Netlify Functions support `/api/analyze` (image & question recognition), `/api/tts` (regional audio narration), and `/api/health`, along with the Tank Calculator and 7-Day Spray Diary. Live streaming WebSocket voice chat (`/api/live`) requires a persistent Node server (`npm start`).
