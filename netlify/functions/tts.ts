import { Buffer } from 'node:buffer';
import process from 'node:process';
import { GoogleGenAI, Modality } from '@google/genai';
import type { LiveServerMessage } from '@google/genai';

const ttsAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const LANGUAGE_MAP: Record<string, string> = {
  te: 'Telugu (simple, everyday rural spoken Telugu script)',
  hi: 'Hindi (simple, everyday rural spoken Hindi Devanagari script)',
  ta: 'Tamil (simple, everyday rural spoken Tamil script)',
  en: 'Simple Indian English (very short, plain words)',
};

const ttsCache = new Map<string, string>();
let ttsQuotaCooldownUntil = 0;

function pcm24kToWavBase64(pcmChunks: Buffer[]): string {
  const pcmData = Buffer.concat(pcmChunks);
  const header = Buffer.alloc(44);
  const sampleRate = 24000;
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmData.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(numChannels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmData.length, 40);

  return Buffer.concat([header, pcmData]).toString('base64');
}

async function synthesizeSpeechViaLive(text: string, langCode: string): Promise<string | null> {
  if (!process.env.GEMINI_API_KEY) return null;
  const targetLanguage = LANGUAGE_MAP[langCode] || LANGUAGE_MAP.en;

  return new Promise((resolve) => {
    const pcmChunks: Buffer[] = [];
    let finished = false;
    let sessionRef: { close: () => void; sendRealtimeInput: (input: { text: string }) => void } | null = null;

    const finish = (result: string | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      if (sessionRef) {
        try {
          sessionRef.close();
        } catch {
          // Ignore close errors
        }
      }
      resolve(result);
    };

    const timeout = setTimeout(() => {
      finish(pcmChunks.length > 0 ? pcm24kToWavBase64(pcmChunks) : null);
    }, 22000);

    ttsAi.live
      .connect({
        model: 'gemini-3.8-live',
        config: {
          responseModalities: [Modality.AUDIO],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: { voiceName: 'Kore' },
            },
          },
          systemInstruction: `You are a clear voice narrator for Indian farmers. Read the exact message given to you aloud verbatim in ${targetLanguage}, slowly and warmly, without adding extra words.`,
        },
        callbacks: {
          onmessage: (message: LiveServerMessage) => {
            const content = message.serverContent;
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                pcmChunks.push(Buffer.from(part.inlineData.data, 'base64'));
              }
            }
            if (content?.turnComplete) {
              finish(pcmChunks.length > 0 ? pcm24kToWavBase64(pcmChunks) : null);
            }
          },
          onerror: () => finish(null),
          onclose: () => finish(pcmChunks.length > 0 ? pcm24kToWavBase64(pcmChunks) : null),
        },
      })
      .then((session) => {
        if (finished) {
          try {
            session.close();
          } catch {
            // Ignore
          }
          return;
        }
        sessionRef = session;
        session.sendRealtimeInput({ text });
      })
      .catch(() => finish(null));
  });
}

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  try {
    const body = ((await req.json()) || {}) as { text?: string; language?: string };
    const text = typeof body.text === 'string' ? body.text.trim() : '';
    const langCode = body.language && LANGUAGE_MAP[body.language] ? body.language : 'en';

    if (!text) {
      return Response.json({ error: 'Text is required for speech generation.' }, { status: 400 });
    }

    const cacheKey = `${langCode}|${text}`;
    const cached = ttsCache.get(cacheKey);
    if (cached) {
      return Response.json({ audioBase64: cached, mimeType: 'audio/wav' });
    }

    if (!process.env.GEMINI_API_KEY) {
      return Response.json({ audioBase64: null, useBrowserFallback: true, reason: 'missing_key' });
    }

    let base64Audio: string | null = null;

    if (Date.now() >= ttsQuotaCooldownUntil) {
      try {
        const styleByLang: Record<string, string> = {
          te: 'Warm, clear, respectful rural Telugu agricultural advisor speaking slowly and naturally in Telugu',
          hi: 'Warm, clear, respectful rural Hindi agricultural advisor speaking slowly and naturally in Hindi',
          ta: 'Warm, clear, respectful rural Tamil agricultural advisor speaking slowly and naturally in Tamil',
          en: 'Warm, clear, respectful Indian agricultural advisor speaking slowly and simply in Indian English',
        };

        const response = await ttsAi.models.generateContent({
          model: 'gemini-3.8-flash-lite-tts',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text,
                  speechMetadata: {
                    style: styleByLang[langCode] || styleByLang.en,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: 'Kore' },
              },
            },
          },
        });

        base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data ?? null;
      } catch (ttsErr) {
        const msg = ttsErr instanceof Error ? ttsErr.message : String(ttsErr);
        if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) {
          ttsQuotaCooldownUntil = Date.now() + 10 * 60 * 1000;
        }
      }
    }

    if (!base64Audio) {
      base64Audio = await synthesizeSpeechViaLive(text, langCode);
    }

    if (!base64Audio) {
      return Response.json({ audioBase64: null, useBrowserFallback: true, reason: 'tts_unavailable' });
    }

    if (ttsCache.size >= 60) {
      const firstKey = ttsCache.keys().next().value;
      if (firstKey) ttsCache.delete(firstKey);
    }
    ttsCache.set(cacheKey, base64Audio);

    return Response.json({ audioBase64: base64Audio, mimeType: 'audio/wav' });
  } catch {
    return Response.json({ audioBase64: null, useBrowserFallback: true, reason: 'tts_unavailable' });
  }
}
