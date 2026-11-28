import process from 'node:process';
import { GoogleGenAI, Type } from '@google/genai';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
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

const OFFICER_NOTES: Record<string, string> = {
  te: 'దయచేసి మీ స్థానిక వ్యవసాయ అధికారితో నిర్ధారించుకోండి.',
  hi: 'कृपया अपने स्थानीय कृषि अधिकारी से पुष्टि जरूर करें।',
  ta: 'தயவுசெய்து உங்கள் உள்ளூர் வேளாண் அதிகாரியிடம் உறுதிப்படுத்தவும்.',
  en: 'Please confirm with your local agriculture officer.',
};

interface AnalyzeBody {
  imageBase64?: string;
  mimeType?: string;
  question?: string;
  language?: string;
  followUpContext?: string;
}

const responseSchema = {
  type: Type.OBJECT,
  properties: {
    category: {
      type: Type.STRING,
      description:
        'Classify input as "packet" (pesticide/fertilizer bottle/bag/label), "plant" (sick leaf, stem, pest, or crop issue), or "general" (voice/text question without packet/plant photo).',
    },
    title: {
      type: Type.STRING,
      description: 'Short clear title (2 to 5 words) in the requested farmer language.',
    },
    severity: {
      type: Type.STRING,
      description:
        'Traffic-light urgency: "green" (Safe/Healthy or organic), "amber" (Watch / standard chemical gear needed), or "red" (Act Now / severe disease / banned or highly toxic chemical).',
    },
    spokenSummary: {
      type: Type.STRING,
      description:
        'Simple, warm spoken answer in the requested language. Maximum 3 short sentences suitable for reading aloud to a farmer with limited literacy.',
    },
    packetDetails: {
      type: Type.OBJECT,
      description: 'Required when category is "packet".',
      properties: {
        whatItIsFor: {
          type: Type.STRING,
          description: 'What pest, disease, or crop nutrient this packet is for, in simple words.',
        },
        dosagePerLitre: {
          type: Type.STRING,
          description: 'Exact dosage per 1 litre of water (e.g., "2 ml per 1 Litre").',
        },
        dosagePerAcre: {
          type: Type.STRING,
          description: 'Exact dosage per 1 acre (e.g., "400 ml per 1 Acre").',
        },
        numericDosagePerLitre: {
          type: Type.NUMBER,
          description: 'Numeric ml or grams per 1 litre of water for tank calculator (e.g., 2.0). Use 0 if not specified.',
        },
        dosageUnit: {
          type: Type.STRING,
          description: '"ml" for liquids or "g" for powders/granules.',
        },
        whenToSprayAndSafety: {
          type: Type.STRING,
          description: 'Best time to spray (morning/evening) and required safety gear (mask, gloves, wash hands).',
        },
        waitingPeriodBeforeHarvest: {
          type: Type.STRING,
          description: 'Safe waiting days before harvest (PHI) in simple words.',
        },
        isBannedOrUnsafe: {
          type: Type.BOOLEAN,
          description:
            'True if banned/restricted in India (e.g. Monocrotophos on vegetables, Endosulfan, Phorate, Carbofuran restrictions) or unsafe to mix.',
        },
        banOrMixWarning: {
          type: Type.STRING,
          description: 'Clear red warning if banned/restricted or unsafe to mix, or a short safe-mixing reminder.',
        },
      },
    },
    plantDetails: {
      type: Type.OBJECT,
      description: 'Required when category is "plant" or "general" crop advisory.',
      properties: {
        likelyCause: {
          type: Type.STRING,
          description: 'Likely disease, pest, or nutrient issue in simple everyday language.',
        },
        followUpQuestions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description:
            'Exactly 2 very short simple follow-up questions like "When did spots start?" and "Did it rain recently?" in the requested language.',
        },
        tier1Organic: {
          type: Type.STRING,
          description: 'Organic remedy first. STRICTLY MAX 5 WORDS in requested language.',
        },
        tier2Cultural: {
          type: Type.STRING,
          description: 'Cultural / farm care fix second. STRICTLY MAX 5 WORDS in requested language.',
        },
        tier3Chemical: {
          type: Type.STRING,
          description: 'Chemical option last. STRICTLY MAX 5 WORDS in requested language.',
        },
      },
    },
    officerNote: {
      type: Type.STRING,
      description: 'Mandatory officer confirmation sentence in the requested language whenever severity is amber or red.',
    },
  },
  required: ['category', 'title', 'severity', 'spokenSummary'],
};

export default async function handler(req: Request): Promise<Response> {
  if (req.method !== 'POST') {
    return Response.json({ error: 'Method not allowed' }, { status: 405 });
  }

  let body: AnalyzeBody = {};
  try {
    body = ((await req.json()) || {}) as AnalyzeBody;
  } catch {
    body = {};
  }

  const langCode = body.language && LANGUAGE_MAP[body.language] ? body.language : 'en';
  const targetLanguage = LANGUAGE_MAP[langCode];
  const question = typeof body.question === 'string' ? body.question.trim() : '';
  const followUpContext = typeof body.followUpContext === 'string' ? body.followUpContext.trim() : '';
  const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64.trim() : '';
  const mimeType =
    typeof body.mimeType === 'string' && body.mimeType.startsWith('image/')
      ? body.mimeType
      : 'image/jpeg';

  if (!imageBase64 && !question) {
    return Response.json({ error: 'Please provide a photo or a question.' }, { status: 400 });
  }

  if (!process.env.GEMINI_API_KEY) {
    return Response.json({ error: 'Gemini API key is not configured on the server.' }, { status: 500 });
  }

  try {
    const systemInstruction = [
      'You are KisanVaani, a helpful, trustworthy agricultural assistant for small and marginal farmers in India (ages 30-60, limited literacy).',
      `Always respond strictly in ${targetLanguage}.`,
      'Use warm, simple, everyday village-level words. Never use complex scientific jargon.',
      'Keep spokenSummary to at most 3 short, clear sentences so it sounds natural when read aloud.',
      'If the image shows a PESTICIDE, FUNGICIDE, HERBICIDE, or FERTILIZER PACKET/BOTTLE:',
      '  - Set category to "packet".',
      '  - Fill packetDetails with: 1) whatItIsFor, 2) dosagePerLitre and dosagePerAcre (plus numericDosagePerLitre and dosageUnit), 3) whenToSprayAndSafety (evening/morning + mask/gloves), 4) waitingPeriodBeforeHarvest, 5) isBannedOrUnsafe & banOrMixWarning (flag if banned/restricted in India or unsafe to mix with alkaline/other chemicals).',
      '  - If banned or red-triangle highly hazardous, set severity to "red". Otherwise "amber" for standard chemicals or "green" for safe organic inputs.',
      'If the image shows a SICK LEAF, STEM, PEST, or CROP, or the farmer asks about a crop problem:',
      '  - Set category to "plant" (or "general" for non-crop questions).',
      '  - Set traffic-light severity: "green" (healthy/safe), "amber" (watch closely), "red" (act now / spreading fast).',
      '  - Fill plantDetails: likelyCause, 2 very short followUpQuestions (like "When did spots start?" and "Did it rain recently?"), and strictly 3 tiered solutions:',
      '    * tier1Organic: Organic remedy first — STRICTLY 5 WORDS OR LESS.',
      '    * tier2Cultural: Cultural farm fix second — STRICTLY 5 WORDS OR LESS.',
      '    * tier3Chemical: Chemical option last — STRICTLY 5 WORDS OR LESS.',
      `Whenever severity is "amber" or "red", set officerNote to exact sentence: "${OFFICER_NOTES[langCode]}"`,
    ].join('\n');

    const promptLines: string[] = [];
    if (imageBase64 && question) {
      promptLines.push(`Farmer photo attached. Farmer asks: "${question}"`);
    } else if (imageBase64) {
      promptLines.push(
        'Analyze this photo for the farmer. Identify whether it is an agrochemical/fertilizer packet or a plant/crop leaf/stem.'
      );
    } else {
      promptLines.push(`Farmer asks: "${question}"`);
    }

    if (followUpContext) {
      promptLines.push(`Additional farmer answers to follow-up questions: ${followUpContext}`);
    }

    const parts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
    if (imageBase64) {
      const cleanBase64 = imageBase64.includes(',') ? imageBase64.split(',')[1] : imageBase64;
      parts.push({
        inlineData: {
          mimeType,
          data: cleanBase64,
        },
      });
    }
    parts.push({ text: promptLines.join('\n') });

    const candidateModels = ['gemini-4-hydrogen', 'gemini-3.8-flash', 'gemini-3.1-flash-lite'];
    let responseText: string | undefined;

    for (let attempt = 0; attempt < candidateModels.length; attempt++) {
      const modelName = candidateModels[attempt];
      try {
        const response = await ai.models.generateContent({
          model: modelName,
          contents: [{ role: 'user', parts }],
          config: {
            systemInstruction,
            responseMimeType: 'application/json',
            responseSchema,
          },
        });
        responseText = response.text;
        break;
      } catch (err) {
        const errMsg = err instanceof Error ? err.message : String(err);
        const canFallback =
          errMsg.includes('404') ||
          errMsg.includes('NOT_FOUND') ||
          errMsg.includes('503') ||
          errMsg.includes('UNAVAILABLE') ||
          errMsg.includes('429') ||
          errMsg.includes('RESOURCE_EXHAUSTED') ||
          errMsg.toLowerCase().includes('high demand');

        if (!canFallback || attempt === candidateModels.length - 1) {
          throw err;
        }
      }
    }

    const rawText = (responseText ?? '{}').trim();
    const parsed = JSON.parse(rawText);

    if ((parsed.severity === 'amber' || parsed.severity === 'red') && !parsed.officerNote) {
      parsed.officerNote = OFFICER_NOTES[langCode];
    }

    return Response.json(parsed);
  } catch (error) {
    const rawMessage = error instanceof Error ? error.message : 'Failed to analyze request';
    const busyMessages: Record<string, string> = {
      te: 'ప్రస్తుతం సర్వర్ చాలా బిజీగా ఉంది. దయచేసి కొన్ని క్షణాల తర్వాత మళ్లీ ప్రయత్నించండి.',
      hi: 'अभी सेवा पर अधिक लोड है। कृपया कुछ सेकंड बाद फिर कोशिश करें।',
      ta: 'தற்போது சேவை மிகவும் பிஸியாக உள்ளது. தயவுசெய்து சில வினாடிகளுக்குப் பிறகு மீண்டும் முயற்சிக்கவும்.',
      en: 'The service is experiencing temporary high demand. Please tap Try Again in a few seconds.',
    };

    const isTemporaryBusy =
      rawMessage.includes('503') ||
      rawMessage.includes('UNAVAILABLE') ||
      rawMessage.toLowerCase().includes('high demand');

    return Response.json(
      { error: isTemporaryBusy ? busyMessages[langCode] : rawMessage },
      { status: isTemporaryBusy ? 503 : 500 }
    );
  }
}
