import multer from 'multer';
import { Type } from '@google/genai';
import { Router, type Response } from 'express';
import { logActivity, rateLimitMiddleware, requireAuth, type AuthedRequest } from '../auth.ts';
import { DEFAULT_GEMINI_MODEL, extractGeminiErrorDetails, getGeminiClient } from '../geminiClient.ts';

export const aiPdfEditorRouter = Router();

const pdfAiRateLimit = rateLimitMiddleware('pdf_ai', 25, 5 * 60 * 1000);

const pdfUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 20 * 1024 * 1024, // 20 MB max PDF
    files: 1,
  },
});

function validateUploadedPdf(file: Express.Multer.File | undefined, res: Response): Buffer | null {
  if (!file || !file.buffer || file.buffer.length < 5) {
    res.status(400).json({ error: 'Please upload a valid PDF document.' });
    return null;
  }
  const header = file.buffer.subarray(0, 5).toString('ascii');
  if (header !== '%PDF-') {
    res.status(400).json({ error: 'Invalid file format. Only genuine PDF files (%PDF-) are accepted.' });
    return null;
  }
  return file.buffer;
}

function safeJsonParse<T>(rawText: string | undefined): T {
  const cleaned = String(rawText || '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned) as T;
}

function clampRatio(n: unknown, min = 0.02, max = 0.96): number {
  const val = Number(n);
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

// 1. AI Analyze & Extract Structured Data + Page Text from any PDF
aiPdfEditorRouter.post(
  '/pdf-ai/analyze',
  requireAuth,
  pdfAiRateLimit,
  pdfUpload.single('pdf'),
  async (req: AuthedRequest, res: Response) => {
    const buffer = validateUploadedPdf(req.file, res);
    if (!buffer) return;

    const focusPrompt = String(req.body?.focus || '').trim().slice(0, 600);

    try {
      const ai = getGeminiClient();
      const base64Pdf = buffer.toString('base64');

      const instructionText = [
        'Analyze this uploaded PDF document for M/s Gulshan Kumar Contract Management System (GK CMS).',
        'Extract the document title, document type (e.g., Work Order, RA Bill, Letter, Gate Pass, Salary Sheet, Invoice, Legal Notice, General Document), concise executive summary, key structured fields (work order numbers, dates, amounts, names, party names, reference numbers), page-by-page clean editable text, and up to 5 practical editing suggestions.',
        focusPrompt ? `Additional user focus: ${focusPrompt}` : '',
        'Return accurate information strictly from the PDF content without inventing facts.',
      ]
        .filter(Boolean)
        .join('\n');

      const response = await ai.models.generateContent({
        model: DEFAULT_GEMINI_MODEL,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: base64Pdf,
                },
              },
              { text: instructionText },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              document_title: { type: Type.STRING },
              document_type: { type: Type.STRING },
              language: { type: Type.STRING },
              summary: { type: Type.STRING },
              key_fields: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    label: { type: Type.STRING },
                    value: { type: Type.STRING },
                  },
                  required: ['label', 'value'],
                },
              },
              extracted_pages: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    page_number: { type: Type.INTEGER },
                    heading: { type: Type.STRING },
                    content: { type: Type.STRING },
                  },
                  required: ['page_number', 'heading', 'content'],
                },
              },
              suggested_edits: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    title: { type: Type.STRING },
                    instruction: { type: Type.STRING },
                    target_page: { type: Type.INTEGER },
                  },
                  required: ['title', 'instruction', 'target_page'],
                },
              },
            },
            required: [
              'document_title',
              'document_type',
              'summary',
              'key_fields',
              'extracted_pages',
              'suggested_edits',
            ],
          },
        },
      });

      const parsed = safeJsonParse<Record<string, unknown>>(response.text);
      logActivity(
        req.user,
        'AI_PDF_ANALYZE',
        'AI PDF Editor',
        req.file?.originalname || 'document.pdf',
        `Analyzed PDF (${Math.round(buffer.length / 1024)} KB)`
      );

      res.json({
        ok: true,
        model: DEFAULT_GEMINI_MODEL,
        filename: req.file?.originalname || 'document.pdf',
        analysis: parsed,
      });
    } catch (err: unknown) {
      const { status, message } = extractGeminiErrorDetails(err);
      res.status(status).json({ error: message });
    }
  }
);

// 2. AI Smart Edit: Rewrite / Translate / Polish / Clean Rebuild OR Generate Visual Canvas Annotations
aiPdfEditorRouter.post(
  '/pdf-ai/edit',
  requireAuth,
  pdfAiRateLimit,
  pdfUpload.single('pdf'),
  async (req: AuthedRequest, res: Response) => {
    const buffer = validateUploadedPdf(req.file, res);
    if (!buffer) return;

    const instruction = String(req.body?.instruction || '').trim().slice(0, 2000);
    const modeRaw = String(req.body?.mode || 'rewrite_document').trim();
    const mode = ['rewrite_document', 'smart_annotations', 'translate', 'extract_clean'].includes(modeRaw)
      ? modeRaw
      : 'rewrite_document';
    const targetLanguage = String(req.body?.target_language || 'English').trim().slice(0, 40);
    const currentEditedText = String(req.body?.current_text || '').trim().slice(0, 25000);

    if (!instruction && mode !== 'extract_clean') {
      res.status(400).json({ error: 'Please enter an editing instruction for the AI PDF Editor.' });
      return;
    }

    try {
      const ai = getGeminiClient();
      const base64Pdf = buffer.toString('base64');

      if (mode === 'smart_annotations') {
        const promptText = [
          'Inspect this uploaded PDF and produce visual overlay annotations according to the user instruction.',
          `User instruction: ${instruction}`,
          'Each annotation must include:',
          '- page_number (1-based integer)',
          '- type: one of "text" (text overlay), "stamp" (official rubber stamp like APPROVED / VERIFIED / CONFIDENTIAL / REVISED), "redact" (solid white/black mask over sensitive text), or "highlight" (translucent highlight box)',
          '- text: text content for "text" or "stamp" (empty string for "redact" or "highlight")',
          '- x_ratio and y_ratio: normalized coordinates from 0.05 to 0.90 (0,0 is top-left of page)',
          '- width_ratio and height_ratio: normalized box dimensions (0.08 to 0.65 for redact/highlight)',
          '- color: hex color like "#1E293B", "#0B4EA2", "#D32F2F", "#15803D", "#FFFFFF", or "#FACC15"',
          '- font_size: integer between 10 and 24 for text annotations',
          '- reason: short explanation of why this annotation is placed here.',
          'Place annotations carefully so they do not overlap unreadably. Return up to 15 high-value annotations.',
        ].join('\n');

        const response = await ai.models.generateContent({
          model: DEFAULT_GEMINI_MODEL,
          contents: [
            {
              role: 'user',
              parts: [
                {
                  inlineData: {
                    mimeType: 'application/pdf',
                    data: base64Pdf,
                  },
                },
                { text: promptText },
              ],
            },
          ],
          config: {
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                change_summary: { type: Type.STRING },
                annotations: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      page_number: { type: Type.INTEGER },
                      type: { type: Type.STRING },
                      text: { type: Type.STRING },
                      x_ratio: { type: Type.NUMBER },
                      y_ratio: { type: Type.NUMBER },
                      width_ratio: { type: Type.NUMBER },
                      height_ratio: { type: Type.NUMBER },
                      color: { type: Type.STRING },
                      font_size: { type: Type.INTEGER },
                      reason: { type: Type.STRING },
                    },
                    required: ['page_number', 'type', 'text', 'x_ratio', 'y_ratio', 'reason'],
                  },
                },
              },
              required: ['change_summary', 'annotations'],
            },
          },
        });

        const parsed = safeJsonParse<{
          change_summary?: string;
          annotations?: Array<Record<string, unknown>>;
        }>(response.text);

        const sanitizedAnnotations = (Array.isArray(parsed.annotations) ? parsed.annotations : [])
          .slice(0, 20)
          .map((item) => {
            const rawType = String(item.type || 'text').toLowerCase();
            const safeType = ['text', 'stamp', 'redact', 'highlight'].includes(rawType) ? rawType : 'text';
            const rawColor = String(item.color || '');
            const safeColor = /^#[0-9a-fA-F]{6}$/.test(rawColor)
              ? rawColor
              : safeType === 'stamp'
              ? '#D32F2F'
              : safeType === 'redact'
              ? '#FFFFFF'
              : safeType === 'highlight'
              ? '#FACC15'
              : '#0F172A';
            return {
              page_number: Math.max(1, Math.round(Number(item.page_number) || 1)),
              type: safeType,
              text: String(item.text || '').slice(0, 300),
              x_ratio: clampRatio(item.x_ratio, 0.04, 0.88),
              y_ratio: clampRatio(item.y_ratio, 0.04, 0.90),
              width_ratio: clampRatio(item.width_ratio ?? 0.25, 0.06, 0.85),
              height_ratio: clampRatio(item.height_ratio ?? 0.045, 0.02, 0.45),
              color: safeColor,
              font_size: Math.max(9, Math.min(28, Math.round(Number(item.font_size) || 13))),
              reason: String(item.reason || '').slice(0, 240),
            };
          });

        logActivity(
          req.user,
          'AI_PDF_SMART_ANNOTATE',
          'AI PDF Editor',
          req.file?.originalname || 'document.pdf',
          `Generated ${sanitizedAnnotations.length} AI visual overlay annotation(s)`
        );

        res.json({
          ok: true,
          mode,
          model: DEFAULT_GEMINI_MODEL,
          change_summary: String(parsed.change_summary || 'Generated AI annotations ready to apply.'),
          annotations: sanitizedAnnotations,
        });
        return;
      }

      // Rewrite / Translate / Extract Clean Document mode -> returns structured editable document ready for PDF rebuild
      const modeDirective =
        mode === 'translate'
          ? `Translate the entire document faithfully into ${targetLanguage}, preserving all numbers, dates, work order references, and official formatting. User note: ${instruction}`
          : mode === 'extract_clean'
          ? `Extract and clean the entire PDF text into well-organized editable sections, fixing OCR spacing issues while keeping all original facts, figures, tables, and references intact. ${instruction ? `Extra note: ${instruction}` : ''}`
          : `Edit and rewrite the PDF document strictly following this user instruction: ${instruction}`;

      const promptParts = [
        modeDirective,
        currentEditedText
          ? `Here is the user's current working draft text (apply the requested changes onto this draft while referring to the original PDF for accuracy):\n${currentEditedText}`
          : '',
        'Return a clean, professional document structure with document_title, subtitle (e.g., Ref No / Date / Work Order line if applicable), sections (each with heading and body text using plain text paragraphs and bullet lines), footer_note (optional signatory/closing line), and change_summary explaining every edit made.',
      ]
        .filter(Boolean)
        .join('\n\n');

      const response = await ai.models.generateContent({
        model: DEFAULT_GEMINI_MODEL,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: base64Pdf,
                },
              },
              { text: promptParts },
            ],
          },
        ],
        config: {
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              document_title: { type: Type.STRING },
              subtitle: { type: Type.STRING },
              sections: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    heading: { type: Type.STRING },
                    body: { type: Type.STRING },
                  },
                  required: ['heading', 'body'],
                },
              },
              footer_note: { type: Type.STRING },
              change_summary: { type: Type.STRING },
            },
            required: ['document_title', 'subtitle', 'sections', 'footer_note', 'change_summary'],
          },
        },
      });

      const parsed = safeJsonParse<Record<string, unknown>>(response.text);
      logActivity(
        req.user,
        'AI_PDF_EDIT',
        'AI PDF Editor',
        req.file?.originalname || 'document.pdf',
        `AI ${mode} completed`
      );

      res.json({
        ok: true,
        mode,
        model: DEFAULT_GEMINI_MODEL,
        edited_document: parsed,
      });
    } catch (err: unknown) {
      const { status, message } = extractGeminiErrorDetails(err);
      res.status(status).json({ error: message });
    }
  }
);

// 3. AI Document Q&A / Interactive Assistant on uploaded PDF
aiPdfEditorRouter.post(
  '/pdf-ai/chat',
  requireAuth,
  pdfAiRateLimit,
  pdfUpload.single('pdf'),
  async (req: AuthedRequest, res: Response) => {
    const buffer = validateUploadedPdf(req.file, res);
    if (!buffer) return;

    const question = String(req.body?.question || '').trim().slice(0, 1500);
    if (!question) {
      res.status(400).json({ error: 'Please enter a question about the PDF document.' });
      return;
    }

    try {
      const ai = getGeminiClient();
      const base64Pdf = buffer.toString('base64');

      const response = await ai.models.generateContent({
        model: DEFAULT_GEMINI_MODEL,
        contents: [
          {
            role: 'user',
            parts: [
              {
                inlineData: {
                  mimeType: 'application/pdf',
                  data: base64Pdf,
                },
              },
              {
                text: `Answer the user's question strictly based on the uploaded PDF document. Be concise, clear, and cite page numbers or exact figures whenever visible.\n\nUser question: ${question}`,
              },
            ],
          },
        ],
      });

      res.json({
        ok: true,
        model: DEFAULT_GEMINI_MODEL,
        answer: String(response.text || '').trim(),
      });
    } catch (err: unknown) {
      const { status, message } = extractGeminiErrorDetails(err);
      res.status(status).json({ error: message });
    }
  }
);
