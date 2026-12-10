import { GoogleGenAI } from '@google/genai';

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

export function getGeminiClient(): GoogleGenAI {
  const apiKey = String(process.env.GEMINI_API_KEY || '').trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY is not configured on the server. Add GEMINI_API_KEY in Settings -> Secrets to enable AI document auto-detection.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

export function extractGeminiErrorDetails(err: unknown): { status: number; message: string } {
  const raw = err instanceof Error ? err.message : String(err || 'AI service error');
  if (/GEMINI_API_KEY is not configured/i.test(raw)) {
    return { status: 503, message: raw };
  }
  if (/429|quota|rate limit|RESOURCE_EXHAUSTED/i.test(raw)) {
    return { status: 429, message: 'AI service rate limit or quota reached. Please wait a moment and try again.' };
  }
  if (/401|403|API_KEY_INVALID|PERMISSION_DENIED/i.test(raw)) {
    return { status: 502, message: 'Gemini API authentication failed. Please verify the server GEMINI_API_KEY.' };
  }
  if (/400|INVALID_ARGUMENT/i.test(raw)) {
    return { status: 400, message: `AI request could not process this PDF: ${raw.slice(0, 260)}` };
  }
  return { status: 502, message: `AI processing error: ${raw.slice(0, 260)}` };
}
