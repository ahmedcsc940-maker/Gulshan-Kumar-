import React, { useState } from 'react';
import { jsPDF } from 'jspdf';
import {
  CheckCircle2,
  Copy,
  Download,
  FilePenLine,
  FileSearch,
  FileText,
  Languages,
  Loader2,
  MessageSquare,
  Send,
  Sparkles,
  Stamp,
  Wand2,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { formatBytes } from '../lib/exportUtils';
import { sanitizeBaseName, type EditorAnnotation } from '../lib/pdfToolsEngine';
import { COMPANY_BRAND } from './CompanyBrand';
import {
  FileInputWithRemove,
  InlineAlert,
  inputCls,
  labelCls,
  primaryBtnCls,
  secondaryBtnCls,
} from './ui';

type AiEditorMode = 'analyze' | 'rewrite_document' | 'translate' | 'smart_annotations';

interface AnalyzedField {
  label: string;
  value: string;
}

interface ExtractedPage {
  page_number: number;
  heading: string;
  content: string;
}

interface SuggestedEdit {
  title: string;
  instruction: string;
  target_page: number;
}

interface PdfAnalysisResult {
  document_title: string;
  document_type: string;
  language?: string;
  summary: string;
  key_fields: AnalyzedField[];
  extracted_pages: ExtractedPage[];
  suggested_edits: SuggestedEdit[];
}

interface EditableSection {
  heading: string;
  body: string;
}

interface EditedDocumentDraft {
  document_title: string;
  subtitle: string;
  sections: EditableSection[];
  footer_note: string;
  change_summary: string;
}

interface AiVisualAnnotationItem {
  page_number: number;
  type: 'text' | 'stamp' | 'redact' | 'highlight';
  text: string;
  x_ratio: number;
  y_ratio: number;
  width_ratio: number;
  height_ratio: number;
  color: string;
  font_size: number;
  reason: string;
}

interface AiPdfEditorPanelProps {
  onError: (msg: string) => void;
  onSuccess: (msg: string) => void;
  onApplyAnnotationsToCanvas: (file: File, annotations: EditorAnnotation[]) => void;
}

const QUICK_EDIT_PRESETS: Array<{ label: string; instruction: string; mode: AiEditorMode }> = [
  {
    label: 'Formalize for IOCL / Client',
    instruction:
      'Fix all grammar, spelling, and formatting issues and rewrite into clear, formal industrial contracting language suitable for IOCL Guwahati Refinery submission. Keep all dates, amounts, and reference numbers exact.',
    mode: 'rewrite_document',
  },
  {
    label: 'Extract Clean Editable Text',
    instruction:
      'Extract all text cleanly page-by-page into organized editable sections, fixing broken OCR lines while preserving every number, table row, and Work Order detail.',
    mode: 'rewrite_document',
  },
  {
    label: 'Translate to Hindi',
    instruction: 'Translate this entire PDF accurately into clear Hindi while keeping numbers, dates, and Work Order codes intact.',
    mode: 'translate',
  },
  {
    label: 'Translate to English',
    instruction: 'Translate this entire PDF accurately into clear formal English while preserving all names, numbers, dates, and references.',
    mode: 'translate',
  },
  {
    label: 'Auto-Place Verification Stamps & Redactions',
    instruction:
      'Suggest where to place a VERIFIED stamp, highlight key dates/totals, and white-out mask any personal Aadhaar/mobile/bank digits if sensitive.',
    mode: 'smart_annotations',
  },
];

export function AiPdfEditorPanel({
  onError,
  onSuccess,
  onApplyAnnotationsToCanvas,
}: AiPdfEditorPanelProps) {
  const [file, setFile] = useState<File | null>(null);
  const [activeMode, setActiveMode] = useState<AiEditorMode>('rewrite_document');
  const [instruction, setInstruction] = useState('');
  const [targetLanguage, setTargetLanguage] = useState('Hindi');
  const [includeFirmHeader, setIncludeFirmHeader] = useState(true);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');

  // Results
  const [analysis, setAnalysis] = useState<PdfAnalysisResult | null>(null);
  const [editedDraft, setEditedDraft] = useState<EditedDocumentDraft | null>(null);
  const [aiAnnotations, setAiAnnotations] = useState<AiVisualAnnotationItem[]>([]);
  const [selectedAnnIndices, setSelectedAnnIndices] = useState<number[]>([]);
  const [annSummary, setAnnSummary] = useState('');

  // Document Q&A
  const [qaQuestion, setQaQuestion] = useState('');
  const [qaBusy, setQaBusy] = useState(false);
  const [qaHistory, setQaHistory] = useState<Array<{ q: string; a: string }>>([]);

  function handleSelectFile(selected: File | null) {
    setFile(selected);
    setAnalysis(null);
    setEditedDraft(null);
    setAiAnnotations([]);
    setSelectedAnnIndices([]);
    setAnnSummary('');
    setQaHistory([]);
    setLocalError('');
    onError('');
    onSuccess('');
  }

  function buildDraftPlainText(draft: EditedDocumentDraft): string {
    const parts: string[] = [];
    if (draft.document_title) parts.push(draft.document_title);
    if (draft.subtitle) parts.push(draft.subtitle);
    for (const sec of draft.sections) {
      if (sec.heading) parts.push(`\n## ${sec.heading}`);
      if (sec.body) parts.push(sec.body);
    }
    if (draft.footer_note) parts.push(`\n${draft.footer_note}`);
    return parts.join('\n').trim();
  }

  async function runAnalyze() {
    if (!file) {
      setLocalError('Upload a PDF file first.');
      return;
    }
    setBusy(true);
    setLocalError('');
    onError('');
    onSuccess('');
    try {
      const formData = new FormData();
      formData.append('pdf', file);
      if (instruction.trim()) {
        formData.append('focus', instruction.trim());
      }
      const res = await apiFetch<{ ok: boolean; analysis: PdfAnalysisResult }>('/api/pdf-ai/analyze', {
        method: 'POST',
        body: formData,
      });
      setAnalysis(res.analysis);
      // Pre-populate editable draft from extracted pages so user can immediately edit & export
      if (res.analysis.extracted_pages?.length > 0) {
        setEditedDraft({
          document_title: res.analysis.document_title || sanitizeBaseName(file.name),
          subtitle: res.analysis.document_type || '',
          sections: res.analysis.extracted_pages.map((p) => ({
            heading: p.heading || `Page ${p.page_number}`,
            body: p.content || '',
          })),
          footer_note: '',
          change_summary: 'Extracted structured content from uploaded PDF — ready to edit or export.',
        });
      }
      onSuccess(`AI analyzed "${file.name}" and extracted ${res.analysis.key_fields?.length || 0} key field(s).`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'AI PDF analysis failed';
      setLocalError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function runAiEdit(overrideMode?: AiEditorMode, overrideInstruction?: string) {
    if (!file) {
      setLocalError('Upload a PDF file first.');
      return;
    }
    const modeToUse = overrideMode || activeMode;
    if (modeToUse === 'analyze') {
      await runAnalyze();
      return;
    }
    const promptToUse = (overrideInstruction ?? instruction).trim();
    if (!promptToUse) {
      setLocalError('Describe the edit you want the AI PDF Editor to perform.');
      return;
    }

    setBusy(true);
    setLocalError('');
    onError('');
    onSuccess('');
    try {
      const formData = new FormData();
      formData.append('pdf', file);
      formData.append('mode', modeToUse);
      formData.append('instruction', promptToUse);
      if (modeToUse === 'translate') {
        formData.append('target_language', targetLanguage);
      }
      if (editedDraft && (modeToUse === 'rewrite_document' || modeToUse === 'translate')) {
        formData.append('current_text', buildDraftPlainText(editedDraft));
      }

      if (modeToUse === 'smart_annotations') {
        const res = await apiFetch<{
          ok: boolean;
          change_summary: string;
          annotations: AiVisualAnnotationItem[];
        }>('/api/pdf-ai/edit', {
          method: 'POST',
          body: formData,
        });
        const items = Array.isArray(res.annotations) ? res.annotations : [];
        setAiAnnotations(items);
        setSelectedAnnIndices(items.map((_, idx) => idx));
        setAnnSummary(res.change_summary || '');
        onSuccess(`AI prepared ${items.length} visual PDF annotation(s). Review and apply to your PDF canvas.`);
      } else {
        const res = await apiFetch<{
          ok: boolean;
          edited_document: EditedDocumentDraft;
        }>('/api/pdf-ai/edit', {
          method: 'POST',
          body: formData,
        });
        const doc = res.edited_document;
        setEditedDraft({
          document_title: doc.document_title || sanitizeBaseName(file.name),
          subtitle: doc.subtitle || '',
          sections: Array.isArray(doc.sections) && doc.sections.length > 0 ? doc.sections : [{ heading: 'Document Content', body: '' }],
          footer_note: doc.footer_note || '',
          change_summary: doc.change_summary || 'AI edit applied.',
        });
        onSuccess('AI finished editing your PDF content. You can refine any section below and export a clean PDF.');
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'AI PDF edit failed';
      setLocalError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function handleAskQuestion(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !qaQuestion.trim()) return;
    const q = qaQuestion.trim();
    setQaBusy(true);
    setLocalError('');
    try {
      const formData = new FormData();
      formData.append('pdf', file);
      formData.append('question', q);
      const res = await apiFetch<{ ok: boolean; answer: string }>('/api/pdf-ai/chat', {
        method: 'POST',
        body: formData,
      });
      setQaHistory((prev) => [...prev, { q, a: res.answer }]);
      setQaQuestion('');
    } catch (err: unknown) {
      setLocalError(err instanceof Error ? err.message : 'Could not answer question about this PDF');
    } finally {
      setQaBusy(false);
    }
  }

  function handleExportEditedPdf() {
    if (!editedDraft) return;
    const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
    const pageWidth = doc.internal.pageSize.getWidth();
    const pageHeight = doc.internal.pageSize.getHeight();
    const marginX = 16;
    const usableWidth = pageWidth - marginX * 2;
    let y = 16;

    const ensureSpace = (neededMm: number) => {
      if (y + neededMm > pageHeight - 16) {
        doc.addPage();
        y = 18;
      }
    };

    if (includeFirmHeader) {
      doc.setFillColor(11, 78, 162);
      doc.rect(0, 0, pageWidth, 14, 'F');
      doc.setTextColor(255, 255, 255);
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(11);
      doc.text(COMPANY_BRAND.companyName, marginX, 9.5);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8.5);
      doc.text(`Edited Document · ${new Date().toISOString().slice(0, 10)}`, pageWidth - marginX, 9.5, {
        align: 'right',
      });
      y = 22;
    }

    doc.setTextColor(15, 23, 42);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(15);
    const titleLines = doc.splitTextToSize(editedDraft.document_title || 'Edited Document', usableWidth);
    ensureSpace(titleLines.length * 7 + 4);
    doc.text(titleLines, marginX, y);
    y += titleLines.length * 6.5 + 2;

    if (editedDraft.subtitle.trim()) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(10);
      doc.setTextColor(71, 85, 105);
      const subLines = doc.splitTextToSize(editedDraft.subtitle.trim(), usableWidth);
      ensureSpace(subLines.length * 5 + 4);
      doc.text(subLines, marginX, y);
      y += subLines.length * 5 + 3;
    }

    doc.setDrawColor(203, 213, 225);
    doc.line(marginX, y, pageWidth - marginX, y);
    y += 6;

    for (const sec of editedDraft.sections) {
      if (sec.heading.trim()) {
        ensureSpace(12);
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(11.5);
        doc.setTextColor(11, 78, 162);
        const hLines = doc.splitTextToSize(sec.heading.trim(), usableWidth);
        doc.text(hLines, marginX, y);
        y += hLines.length * 5.5 + 2;
      }

      if (sec.body.trim()) {
        doc.setFont('helvetica', 'normal');
        doc.setFontSize(10);
        doc.setTextColor(30, 41, 59);
        const paragraphs = sec.body.split(/\n+/);
        for (const para of paragraphs) {
          const wrapped = doc.splitTextToSize(para, usableWidth);
          for (const line of wrapped) {
            ensureSpace(6);
            doc.text(line, marginX, y);
            y += 5.2;
          }
          y += 2;
        }
      }
      y += 2.5;
    }

    if (editedDraft.footer_note.trim()) {
      ensureSpace(14);
      doc.setDrawColor(226, 232, 240);
      doc.line(marginX, y, pageWidth - marginX, y);
      y += 6;
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(9.5);
      doc.setTextColor(71, 85, 105);
      const fLines = doc.splitTextToSize(editedDraft.footer_note.trim(), usableWidth);
      doc.text(fLines, marginX, y);
    }

    const totalPages = doc.getNumberOfPages();
    for (let i = 1; i <= totalPages; i += 1) {
      doc.setPage(i);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(8);
      doc.setTextColor(148, 163, 184);
      doc.text(`Page ${i} of ${totalPages}`, pageWidth - marginX, pageHeight - 8, { align: 'right' });
    }

    const outName = `${sanitizeBaseName(file?.name || editedDraft.document_title || 'document')}-ai-edited.pdf`;
    doc.save(outName);
    onSuccess(`Downloaded edited PDF: ${outName}`);
  }

  function handleApplySelectedVisualAnnotations() {
    if (!file || selectedAnnIndices.length === 0) return;
    const converted: EditorAnnotation[] = selectedAnnIndices
      .map((idx) => aiAnnotations[idx])
      .filter(Boolean)
      .map((item, idx): EditorAnnotation => {
        const id = `ai-ann-${Date.now()}-${idx}`;
        if (item.type === 'stamp') {
          return {
            id,
            type: 'stamp',
            pageNumber: item.page_number,
            xRatio: item.x_ratio,
            yRatio: item.y_ratio,
            text: (item.text || 'VERIFIED').toUpperCase(),
            color: item.color || '#B91C1C',
            opacity: 0.85,
          };
        }
        if (item.type === 'redact') {
          return {
            id,
            type: 'box',
            pageNumber: item.page_number,
            xRatio: item.x_ratio,
            yRatio: item.y_ratio,
            widthRatio: item.width_ratio || 0.25,
            heightRatio: item.height_ratio || 0.045,
            fillColor: '#FFFFFF',
            borderColor: '#FFFFFF',
            opacity: 1,
          };
        }
        if (item.type === 'highlight') {
          return {
            id,
            type: 'box',
            pageNumber: item.page_number,
            xRatio: item.x_ratio,
            yRatio: item.y_ratio,
            widthRatio: item.width_ratio || 0.28,
            heightRatio: item.height_ratio || 0.045,
            fillColor: item.color || '#FACC15',
            borderColor: '#EAB308',
            opacity: 0.35,
          };
        }
        return {
          id,
          type: 'text',
          pageNumber: item.page_number,
          xRatio: item.x_ratio,
          yRatio: item.y_ratio,
          text: item.text || 'Edited Note',
          fontSize: item.font_size || 13,
          color: item.color || '#0B4EA2',
          bold: true,
        };
      });

    onApplyAnnotationsToCanvas(file, converted);
  }

  function updateSection(idx: number, patch: Partial<EditableSection>) {
    setEditedDraft((prev) => {
      if (!prev) return prev;
      const next = [...prev.sections];
      next[idx] = { ...next[idx], ...patch };
      return { ...prev, sections: next };
    });
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-start justify-between gap-3 pb-4 border-b border-slate-200">
        <div>
          <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-[#0B4EA2]" />
            AI PDF Editor
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Upload any PDF to analyze key fields, rewrite or polish text with AI, translate Hindi/English, auto-place stamps &amp; redactions onto the visual PDF canvas, or export a clean rebuilt PDF.
          </p>
        </div>
        {file && (
          <span className="text-xs font-mono text-slate-600 bg-slate-100 border border-slate-200 px-2.5 py-1 rounded">
            {file.name} ({formatBytes(file.size)})
          </span>
        )}
      </div>

      {localError && <InlineAlert type="error" message={localError} onDismiss={() => setLocalError('')} />}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Left Control Column */}
        <div className="lg:col-span-5 space-y-4">
          <div>
            <label className={labelCls}>1. Upload PDF Document (max 20 MB)</label>
            <FileInputWithRemove
              accept="application/pdf,.pdf"
              file={file}
              onChange={handleSelectFile}
            />
            <p className="text-[11px] text-slate-500 mt-1">
              Works with IOCL work orders, RA bills, contractor letters, gate pass forms, and scanned PDFs.
            </p>
          </div>

          {/* AI Operation Mode Selector */}
          <div className="space-y-2">
            <label className={labelCls}>2. Choose AI Edit Mode</label>
            <div className="grid grid-cols-2 gap-2">
              {(
                [
                  { id: 'rewrite_document', label: 'AI Rewrite / Edit', icon: <Wand2 className="w-3.5 h-3.5" /> },
                  { id: 'analyze', label: 'Analyze & Extract', icon: <FileSearch className="w-3.5 h-3.5" /> },
                  { id: 'translate', label: 'Translate PDF', icon: <Languages className="w-3.5 h-3.5" /> },
                  { id: 'smart_annotations', label: 'Smart Overlays', icon: <Stamp className="w-3.5 h-3.5" /> },
                ] as Array<{ id: AiEditorMode; label: string; icon: React.ReactNode }>
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setActiveMode(m.id)}
                  className={`flex items-center gap-2 px-3 py-2 rounded-md border text-xs font-semibold transition-colors ${
                    activeMode === m.id
                      ? 'bg-[#0B4EA2] text-white border-[#0B4EA2]'
                      : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {m.icon}
                  <span className="truncate">{m.label}</span>
                </button>
              ))}
            </div>
          </div>

          {activeMode === 'translate' && (
            <div>
              <label className={labelCls}>Target Language</label>
              <select
                value={targetLanguage}
                onChange={(e) => setTargetLanguage(e.target.value)}
                className={inputCls}
              >
                <option value="Hindi">Hindi (हिन्दी)</option>
                <option value="English">English</option>
                <option value="Assamese">Assamese (অসমীয়া)</option>
                <option value="Bengali">Bengali (বাংলা)</option>
                <option value="Punjabi">Punjabi (ਪੰਜਾਬੀ)</option>
              </select>
            </div>
          )}

          {/* Prompt / Instruction Input */}
          <div>
            <label className={labelCls}>
              3.{' '}
              {activeMode === 'analyze'
                ? 'Optional Extraction Focus'
                : activeMode === 'smart_annotations'
                ? 'Describe Stamps, Redactions, or Text Overlays'
                : 'AI Editing Instruction'}
            </label>
            <textarea
              rows={4}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder={
                activeMode === 'analyze'
                  ? 'Optional: e.g. Extract Work Order number, total payable amount, contractor PAN, and validity dates...'
                  : activeMode === 'smart_annotations'
                  ? 'e.g. Add VERIFIED BY ADMIN stamp at top right of page 1, highlight total amount, and white-out mask personal mobile numbers.'
                  : 'e.g. Update the letter date to today, correct grammar, make tone formal for IOCL Guwahati Refinery, and format neatly.'
              }
              className={inputCls}
            />
          </div>

          {/* Quick One-Click Presets */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
              Quick Presets
            </div>
            <div className="flex flex-wrap gap-1.5">
              {QUICK_EDIT_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => {
                    setActiveMode(preset.mode);
                    setInstruction(preset.instruction);
                    if (preset.label.includes('Hindi')) setTargetLanguage('Hindi');
                    if (preset.label.includes('English')) setTargetLanguage('English');
                  }}
                  className="text-[11px] px-2.5 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700 font-medium transition-colors"
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            disabled={!file || busy}
            onClick={() => void runAiEdit()}
            className={`${primaryBtnCls} w-full py-2.5 justify-center`}
          >
            {busy ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                Processing PDF with AI...
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                {activeMode === 'analyze'
                  ? 'Analyze & Extract PDF'
                  : activeMode === 'translate'
                  ? `Translate PDF to ${targetLanguage}`
                  : activeMode === 'smart_annotations'
                  ? 'Generate AI Visual Overlays'
                  : 'Run AI PDF Edit'}
              </>
            )}
          </button>

          {/* Ask AI Q&A Box */}
          {file && (
            <div className="pt-4 border-t border-slate-200 space-y-2.5">
              <div className="text-xs font-semibold text-slate-800 flex items-center gap-1.5">
                <MessageSquare className="w-3.5 h-3.5 text-[#0B4EA2]" />
                Ask AI About This PDF
              </div>
              <form onSubmit={handleAskQuestion} className="flex gap-2">
                <input
                  type="text"
                  value={qaQuestion}
                  onChange={(e) => setQaQuestion(e.target.value)}
                  placeholder="Ask about amounts, dates, clauses, workers..."
                  className={`${inputCls} text-xs`}
                />
                <button
                  type="submit"
                  disabled={qaBusy || !qaQuestion.trim()}
                  className={`${secondaryBtnCls} shrink-0 px-3`}
                  aria-label="Ask AI"
                >
                  {qaBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Send className="w-3.5 h-3.5" />}
                </button>
              </form>
              {qaHistory.length > 0 && (
                <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                  {qaHistory.map((item, idx) => (
                    <div key={idx} className="p-2.5 rounded-md bg-slate-50 border border-slate-200 text-xs space-y-1">
                      <div className="font-semibold text-slate-900">Q: {item.q}</div>
                      <div className="text-slate-700 whitespace-pre-wrap leading-relaxed">{item.a}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Output / Live Editable Document Canvas */}
        <div className="lg:col-span-7 space-y-4">
          {/* Smart Annotations Review Panel */}
          {aiAnnotations.length > 0 && (
            <div className="border border-blue-200 bg-blue-50/40 rounded-lg p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    <Stamp className="w-4 h-4 text-[#0B4EA2]" />
                    AI Suggested Visual Overlays ({selectedAnnIndices.length}/{aiAnnotations.length} selected)
                  </h4>
                  {annSummary && <p className="text-xs text-slate-600 mt-0.5">{annSummary}</p>}
                </div>
                <button
                  type="button"
                  disabled={selectedAnnIndices.length === 0}
                  onClick={handleApplySelectedVisualAnnotations}
                  className={primaryBtnCls}
                >
                  <FilePenLine className="w-4 h-4" />
                  Apply to Visual PDF Editor
                </button>
              </div>
              <div className="space-y-2 max-h-64 overflow-y-auto">
                {aiAnnotations.map((ann, idx) => {
                  const checked = selectedAnnIndices.includes(idx);
                  return (
                    <label
                      key={idx}
                      className="flex items-start gap-2.5 p-2.5 bg-white border border-slate-200 rounded-md text-xs cursor-pointer hover:border-[#0B4EA2]"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={(e) => {
                          setSelectedAnnIndices((prev) =>
                            e.target.checked ? [...prev, idx] : prev.filter((i) => i !== idx)
                          );
                        }}
                        className="mt-0.5 rounded border-slate-300"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 font-semibold text-slate-900">
                          <span className="uppercase text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200">
                            {ann.type}
                          </span>
                          <span>Page {ann.page_number}</span>
                          {ann.text && <span className="text-[#0B4EA2] truncate">"{ann.text}"</span>}
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5">{ann.reason}</p>
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {/* Analysis Summary & Extracted Key Fields */}
          {analysis && (
            <div className="border border-slate-200 rounded-lg p-4 space-y-3 bg-slate-50/50">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="text-sm font-bold text-slate-900">{analysis.document_title}</h4>
                  <p className="text-xs text-slate-500">
                    Type: <strong className="text-slate-700">{analysis.document_type}</strong>
                    {analysis.language ? ` · Language: ${analysis.language}` : ''}
                  </p>
                </div>
              </div>
              <p className="text-xs text-slate-700 leading-relaxed">{analysis.summary}</p>

              {analysis.key_fields?.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {analysis.key_fields.map((f, i) => (
                    <div key={i} className="bg-white border border-slate-200 rounded px-3 py-2 text-xs">
                      <div className="text-[10px] font-semibold uppercase text-slate-500">{f.label}</div>
                      <div className="font-medium text-slate-900 mt-0.5 break-words">{f.value}</div>
                    </div>
                  ))}
                </div>
              )}

              {analysis.suggested_edits?.length > 0 && (
                <div className="space-y-1.5 pt-1">
                  <div className="text-[11px] font-semibold uppercase text-slate-500">
                    Suggested AI Edits (Click to Run)
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {analysis.suggested_edits.map((s, idx) => (
                      <button
                        key={idx}
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setActiveMode('rewrite_document');
                          setInstruction(s.instruction);
                          void runAiEdit('rewrite_document', s.instruction);
                        }}
                        className="text-xs px-2.5 py-1.5 rounded bg-white border border-slate-200 hover:border-[#0B4EA2] text-slate-800 font-medium transition-colors"
                      >
                        P.{s.target_page}: {s.title}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Live Editable Rebuilt Document Canvas */}
          {editedDraft ? (
            <div className="border border-slate-200 rounded-lg p-4 space-y-4 bg-white">
              <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-200">
                <div>
                  <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                    Editable AI Document Draft
                  </h4>
                  {editedDraft.change_summary && (
                    <p className="text-xs text-slate-600 mt-0.5">{editedDraft.change_summary}</p>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      void navigator.clipboard?.writeText(buildDraftPlainText(editedDraft));
                      onSuccess('Edited PDF text copied to clipboard.');
                    }}
                    className={`${secondaryBtnCls} text-xs py-1.5`}
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copy Text
                  </button>
                  <button
                    type="button"
                    onClick={handleExportEditedPdf}
                    className={`${primaryBtnCls} text-xs py-1.5`}
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Edited PDF
                  </button>
                </div>
              </div>

              <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={includeFirmHeader}
                  onChange={(e) => setIncludeFirmHeader(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Include {COMPANY_BRAND.companyName} official top banner on exported PDF
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Document Title</label>
                  <input
                    type="text"
                    value={editedDraft.document_title}
                    onChange={(e) => setEditedDraft({ ...editedDraft, document_title: e.target.value })}
                    className={inputCls}
                  />
                </div>
                <div>
                  <label className={labelCls}>Subtitle / Reference / Date Line</label>
                  <input
                    type="text"
                    value={editedDraft.subtitle}
                    onChange={(e) => setEditedDraft({ ...editedDraft, subtitle: e.target.value })}
                    className={inputCls}
                  />
                </div>
              </div>

              <div className="space-y-3">
                {editedDraft.sections.map((sec, idx) => (
                  <div key={idx} className="p-3 border border-slate-200 rounded-md bg-slate-50/40 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <input
                        type="text"
                        value={sec.heading}
                        onChange={(e) => updateSection(idx, { heading: e.target.value })}
                        placeholder={`Section ${idx + 1} Heading`}
                        className={`${inputCls} font-semibold text-xs py-1.5`}
                      />
                      {editedDraft.sections.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setEditedDraft({
                              ...editedDraft,
                              sections: editedDraft.sections.filter((_, i) => i !== idx),
                            })
                          }
                          className="text-xs text-red-700 hover:underline shrink-0 px-2"
                        >
                          Remove
                        </button>
                      )}
                    </div>
                    <textarea
                      rows={5}
                      value={sec.body}
                      onChange={(e) => updateSection(idx, { body: e.target.value })}
                      className={`${inputCls} text-xs leading-relaxed font-sans`}
                    />
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setEditedDraft({
                      ...editedDraft,
                      sections: [...editedDraft.sections, { heading: 'New Section', body: '' }],
                    })
                  }
                  className={`${secondaryBtnCls} text-xs py-1.5`}
                >
                  + Add Section
                </button>
              </div>

              <div>
                <label className={labelCls}>Footer / Signatory Note</label>
                <input
                  type="text"
                  value={editedDraft.footer_note}
                  onChange={(e) => setEditedDraft({ ...editedDraft, footer_note: e.target.value })}
                  placeholder="Optional closing / signatory line..."
                  className={inputCls}
                />
              </div>
            </div>
          ) : (
            aiAnnotations.length === 0 &&
            !analysis && (
              <div className="border-2 border-dashed border-slate-200 rounded-lg p-10 text-center space-y-2.5 bg-slate-50/40">
                <FileText className="w-8 h-8 text-slate-400 mx-auto" />
                <div className="text-sm font-semibold text-slate-800">
                  AI PDF Editor Workspace Ready
                </div>
                <p className="text-xs text-slate-500 max-w-md mx-auto">
                  Upload any PDF on the left, choose an AI Edit mode or quick preset, and inspect or fine-tune the edited document here before downloading your updated PDF.
                </p>
              </div>
            )
          )}
        </div>
      </div>
    </div>
  );
}
