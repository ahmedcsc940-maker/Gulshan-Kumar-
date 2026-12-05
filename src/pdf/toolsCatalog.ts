export type PdfToolCategory = 'Edit' | 'Convert' | 'Organize' | 'Optimize' | 'Security';

export type PdfToolSlug =
  | 'pdf-editor'
  | 'pdf-to-jpg'
  | 'jpg-to-pdf'
  | 'pdf-resize'
  | 'pdf-compress'
  | 'merge-pdf'
  | 'split-pdf'
  | 'rotate-pdf'
  | 'protect-pdf'
  | 'unlock-pdf';

export interface PdfToolFaq {
  question: string;
  answer: string;
}

export interface PdfToolDefinition {
  slug: PdfToolSlug;
  name: string;
  shortLabel: string;
  category: PdfToolCategory;
  summary: string;
  description: string;
  seoTitle: string;
  seoDescription: string;
  accept: string;
  acceptLabel: string;
  multiple: boolean;
  maxFiles: number;
  keywords: string[];
  steps: string[];
  faqs: PdfToolFaq[];
}

export const PDF_TOOLS: PdfToolDefinition[] = [
  {
    slug: 'pdf-editor',
    name: 'PDF Editor',
    shortLabel: 'Edit PDF',
    category: 'Edit',
    summary: 'Add text, highlights, drawn signatures, watermarks, page numbers, or reorder pages directly on live PDF previews.',
    description:
      'Annotate PDF documents with precision text overlays, translucent highlights, hand-drawn signatures, diagonal watermarks, page numbers, and page reordering—rendered and saved cleanly on the server.',
    seoTitle: 'Online PDF Editor — Add Text, Signatures & Highlights | BluePDF',
    seoDescription:
      'Edit PDF files online for free. Place custom text, highlight sections, draw signatures, add watermarks or page numbers, and download instantly.',
    accept: 'application/pdf,.pdf',
    acceptLabel: 'Single PDF up to 50 MB',
    multiple: false,
    maxFiles: 1,
    keywords: ['edit', 'annotate', 'text', 'sign', 'signature', 'highlight', 'watermark', 'page numbers'],
    steps: [
      'Upload your PDF to generate crisp interactive page previews.',
      'Click anywhere on a page to place text, highlights, or your drawn signature.',
      'Apply optional watermarks or page numbering, then export and download the edited PDF.',
    ],
    faqs: [
      {
        question: 'Are edits permanently embedded into the PDF?',
        answer: 'Yes. Every text note, highlight, signature, watermark, and page number is written directly into the PDF structure using pdf-lib so it renders identically in every viewer.',
      },
      {
        question: 'How long are my uploaded files stored?',
        answer: 'Uploaded source files are deleted immediately after processing, and downloadable output files are automatically erased after 10 minutes—or immediately when you click Delete Now.',
      },
    ],
  },
  {
    slug: 'pdf-to-jpg',
    name: 'PDF to JPG',
    shortLabel: 'PDF to JPG',
    category: 'Convert',
    summary: 'Convert PDF pages into crisp high-resolution JPG images with customizable DPI and page ranges.',
    description:
      'Render every page or a custom page range of your PDF into high-clarity JPEG images at 100, 150, or 200 DPI. Single pages download directly as JPG; multi-page sets download as an organized ZIP archive.',
    seoTitle: 'PDF to JPG Converter — High-Resolution Page Export | BluePDF',
    seoDescription:
      'Convert PDF pages to high-quality JPG images online. Choose 100–200 DPI resolution, extract specific page ranges, and download as JPG or ZIP.',
    accept: 'application/pdf,.pdf',
    acceptLabel: 'Single PDF up to 50 MB',
    multiple: false,
    maxFiles: 1,
    keywords: ['convert', 'image', 'jpg', 'jpeg', 'export', 'render', 'picture', 'rasterize'],
    steps: [
      'Drop your PDF file into the upload area.',
      'Select output DPI (100, 150, or 200), JPEG quality, and optional page range.',
      'Convert on the server, inspect thumbnails, and download your JPG or ZIP archive.',
    ],
    faqs: [
      {
        question: 'What DPI should I choose for PDF to JPG?',
        answer: '100 DPI is ideal for fast web sharing, 150 DPI balances crisp readability with compact file size, and 200 DPI delivers sharp print-ready images.',
      },
      {
        question: 'How are multi-page conversions packaged?',
        answer: 'A 1-page conversion downloads directly as a .jpg image. Multi-page conversions are bundled into a single .zip file with sequentially numbered JPG files.',
      },
    ],
  },
  {
    slug: 'jpg-to-pdf',
    name: 'JPG to PDF',
    shortLabel: 'JPG to PDF',
    category: 'Convert',
    summary: 'Combine one or multiple JPG, PNG, or WebP images into a clean, print-ready PDF document.',
    description:
      'Turn photos, scans, or graphic slides into a single multi-page PDF. Reorder images in any sequence, choose A4, Letter, or Fit-to-Image sizing, and customize margins and page orientation.',
    seoTitle: 'JPG to PDF Converter — Combine Images into PDF | BluePDF',
    seoDescription:
      'Convert JPG, PNG, and WebP images to a clean multi-page PDF online. Reorder pages, set A4 or Letter size, adjust margins, and download fast.',
    accept: 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp',
    acceptLabel: 'Up to 25 JPG, PNG, or WebP images (50 MB each)',
    multiple: true,
    maxFiles: 25,
    keywords: ['image to pdf', 'png to pdf', 'photo', 'scan', 'pictures', 'webp', 'convert'],
    steps: [
      'Upload up to 25 JPG, PNG, or WebP images at once.',
      'Arrange images in exact page order and pick page size, orientation, and margins.',
      'Generate your combined PDF and download immediately.',
    ],
    faqs: [
      {
        question: 'Are rotated smartphone photos corrected automatically?',
        answer: 'Yes. The server reads camera EXIF orientation metadata via Sharp so portrait and landscape photos appear right-side-up automatically.',
      },
      {
        question: 'Can I mix JPG, PNG, and WebP files in one PDF?',
        answer: 'Yes. All supported image formats can be combined together in any sequence into a single PDF document.',
      },
    ],
  },
  {
    slug: 'pdf-resize',
    name: 'PDF Resize',
    shortLabel: 'Resize PDF',
    category: 'Optimize',
    summary: 'Change PDF page dimensions to A4, A3, A5, Letter, Legal, or custom millimeter measurements.',
    description:
      'Standardize mismatched page sizes across scanned documents and reports. Scale content proportionally to fit, fill, or center onto A4, A3, A5, Letter, Legal, or custom millimeter dimensions.',
    seoTitle: 'Resize PDF Pages — Convert to A4, Letter or Custom Size | BluePDF',
    seoDescription:
      'Resize PDF page dimensions online to A4, A3, A5, Letter, Legal, or custom millimeter sizes with accurate aspect-ratio scaling.',
    accept: 'application/pdf,.pdf',
    acceptLabel: 'Single PDF up to 50 MB',
    multiple: false,
    maxFiles: 1,
    keywords: ['scale', 'a4', 'letter', 'legal', 'dimensions', 'page size', 'custom size', 'paper'],
    steps: [
      'Upload the PDF you want to standardize or rescale.',
      'Pick a standard paper format (A4, Letter, A3, A5, Legal) or enter custom mm dimensions.',
      'Choose orientation and fit mode, then download your newly sized PDF.',
    ],
    faqs: [
      {
        question: 'Will resizing distort text or graphics?',
        answer: 'No. In Fit mode, every page preserves its exact aspect ratio and centers cleanly inside the target paper dimensions without stretching.',
      },
    ],
  },
  {
    slug: 'pdf-compress',
    name: 'PDF Compress',
    shortLabel: 'Compress PDF',
    category: 'Optimize',
    summary: 'Shrink large PDF file sizes for email and web uploads with three calibrated compression presets.',
    description:
      'Reduce PDF file size using Ghostscript font subsetting, duplicate image deduplication, and calibrated DPI downsampling. Compare exact before-and-after byte savings immediately.',
    seoTitle: 'Compress PDF Online — Reduce PDF File Size Fast | BluePDF',
    seoDescription:
      'Compress large PDF files online with Extreme, Recommended, or High Quality settings. View exact KB/MB savings and download immediately.',
    accept: 'application/pdf,.pdf',
    acceptLabel: 'Single PDF up to 50 MB',
    multiple: false,
    maxFiles: 1,
    keywords: ['shrink', 'reduce size', 'optimize', 'smaller', 'email', 'lightweight', 'mb to kb'],
    steps: [
      'Drop your large PDF document onto the compressor.',
      'Choose Extreme (smallest file), Recommended (balanced 150 DPI), or High Quality (300 DPI).',
      'Review the exact size reduction and download your optimized PDF.',
    ],
    faqs: [
      {
        question: 'Which compression preset works best for most documents?',
        answer: 'Recommended (150 DPI) delivers substantial size reduction while keeping charts, text, and scanned pages sharp for screen reading and standard office printing.',
      },
    ],
  },
  {
    slug: 'merge-pdf',
    name: 'Merge PDF',
    shortLabel: 'Merge PDF',
    category: 'Organize',
    summary: 'Combine multiple PDF documents into one unified file in your exact custom sequence.',
    description:
      'Upload up to 25 PDF documents, reorder them cleanly with up/down controls, and join every page losslessly into one consolidated PDF file without degrading text or vector quality.',
    seoTitle: 'Merge PDF Online — Combine Multiple PDF Files Free | BluePDF',
    seoDescription:
      'Combine up to 25 PDF documents into a single PDF file online. Arrange files in any order with lossless server-side merging.',
    accept: 'application/pdf,.pdf',
    acceptLabel: '2 to 25 PDF files (50 MB each)',
    multiple: true,
    maxFiles: 25,
    keywords: ['combine', 'join', 'append', 'concatenate', 'unite', 'multiple pdf'],
    steps: [
      'Select or drag 2 to 25 PDF files into the queue.',
      'Reorder files top-to-bottom in the exact sequence you want them merged.',
      'Click Merge PDF and download the combined document.',
    ],
    faqs: [
      {
        question: 'Does merging reduce PDF clarity or text searchability?',
        answer: 'No. Merging copies original page objects losslessly via pdf-lib, preserving selectable text, vector graphics, and layout fidelity.',
      },
    ],
  },
  {
    slug: 'split-pdf',
    name: 'Split PDF',
    shortLabel: 'Split PDF',
    category: 'Organize',
    summary: 'Extract specific pages, split every N pages, or divide a PDF into multiple separate files.',
    description:
      'Break a large PDF into focused documents. Extract selected page ranges into one clean PDF, split automatically every N pages, or define multiple comma-separated parts packaged in a ZIP.',
    seoTitle: 'Split PDF Online — Extract Pages or Divide PDF Files | BluePDF',
    seoDescription:
      'Split PDF files online by page range, fixed page intervals, or custom groups. Lossless extraction with instant PDF or ZIP download.',
    accept: 'application/pdf,.pdf',
    acceptLabel: 'Single PDF up to 50 MB',
    multiple: false,
    maxFiles: 1,
    keywords: ['extract', 'separate', 'cut', 'pages', 'range', 'divide', 'burst'],
    steps: [
      'Upload your PDF to automatically detect its total page count.',
      'Choose Extract Range (single PDF), Split Every N Pages (ZIP), or Custom Ranges (ZIP).',
      'Process and download your extracted document or ZIP archive.',
    ],
    faqs: [
      {
        question: 'How do I enter custom page ranges?',
        answer: 'Use commas and hyphens such as "1-3, 5, 8-10". In Extract mode those pages combine into one PDF; in Custom Ranges mode each comma group becomes a separate PDF inside a ZIP.',
      },
    ],
  },
  {
    slug: 'rotate-pdf',
    name: 'Rotate PDF',
    shortLabel: 'Rotate PDF',
    category: 'Organize',
    summary: 'Fix sideways or upside-down PDF pages permanently across all, odd, even, or custom pages.',
    description:
      'Rotate misaligned scanned pages by 90° clockwise, 180°, or 90° counter-clockwise. Target the entire document, only odd or even pages, or specific page ranges losslessly.',
    seoTitle: 'Rotate PDF Pages Online — Permanently Fix Orientation | BluePDF',
    seoDescription:
      'Rotate PDF pages 90, 180, or 270 degrees online. Fix all pages, odd/even pages, or custom page ranges permanently and losslessly.',
    accept: 'application/pdf,.pdf',
    acceptLabel: 'Single PDF up to 50 MB',
    multiple: false,
    maxFiles: 1,
    keywords: ['turn', 'orientation', 'landscape', 'portrait', 'clockwise', 'upside down', '90 degrees'],
    steps: [
      'Upload your PDF document.',
      'Select rotation angle (90° CW, 180°, or 90° CCW) and which pages to rotate.',
      'Apply rotation and download your corrected PDF.',
    ],
    faqs: [
      {
        question: 'Is the rotation saved permanently?',
        answer: 'Yes. The page rotation metadata is updated directly inside the PDF file so it opens right-side-up across every browser, phone, and desktop reader.',
      },
    ],
  },
  {
    slug: 'protect-pdf',
    name: 'Protect PDF',
    shortLabel: 'Protect PDF',
    category: 'Security',
    summary: 'Lock sensitive PDF files with 128-bit password encryption and printing/copying permissions.',
    description:
      'Encrypt confidential contracts, payslips, and reports with strong 128-bit PDF encryption. Set an open password, optional owner password, and control printing or text-copy permissions.',
    seoTitle: 'Protect PDF with Password — 128-Bit PDF Encryption | BluePDF',
    seoDescription:
      'Password-protect PDF files online with 128-bit encryption. Restrict printing and copying permissions with automatic temp file cleanup.',
    accept: 'application/pdf,.pdf',
    acceptLabel: 'Single PDF up to 50 MB',
    multiple: false,
    maxFiles: 1,
    keywords: ['encrypt', 'lock', 'password', 'security', 'restrict', 'confidential', 'permissions'],
    steps: [
      'Upload the PDF document you want to encrypt.',
      'Enter an open password (4+ characters) and configure printing or copy permissions.',
      'Encrypt on the server and download your password-locked PDF.',
    ],
    faqs: [
      {
        question: 'Do you store my PDF password?',
        answer: 'Never. Your password is used strictly in memory during Ghostscript encryption and is never written to logs or any database.',
      },
    ],
  },
  {
    slug: 'unlock-pdf',
    name: 'Unlock PDF',
    shortLabel: 'Unlock PDF',
    category: 'Security',
    summary: 'Remove password protection from your own authorized PDF documents using the valid password.',
    description:
      'Create an unlocked copy of a password-protected PDF you own or have explicit legal authorization to access. Requires the valid document password—no brute-force cracking.',
    seoTitle: 'Unlock Authorized PDF — Remove Known PDF Password | BluePDF',
    seoDescription:
      'Remove password protection from authorized PDF files you own by providing the valid password. Fast, secure server-side decryption.',
    accept: 'application/pdf,.pdf',
    acceptLabel: 'Single password-protected PDF up to 50 MB',
    multiple: false,
    maxFiles: 1,
    keywords: ['decrypt', 'remove password', 'unprotect', 'authorized', 'open', 'unlock'],
    steps: [
      'Upload your password-protected PDF file.',
      'Confirm document ownership or authorization and enter the valid password.',
      'Decrypt on the server and download your unlocked PDF copy.',
    ],
    faqs: [
      {
        question: 'Can this tool unlock a PDF if I do not know the password?',
        answer: 'No. For security and legal compliance, Unlock PDF strictly supports authorized decryption when you supply the valid document password.',
      },
    ],
  },
];

export const PDF_TOOL_BY_SLUG: Record<PdfToolSlug, PdfToolDefinition> = PDF_TOOLS.reduce(
  (acc, tool) => {
    acc[tool.slug] = tool;
    return acc;
  },
  {} as Record<PdfToolSlug, PdfToolDefinition>
);

export const PDF_CATEGORIES: Array<'All' | PdfToolCategory> = [
  'All',
  'Edit',
  'Convert',
  'Organize',
  'Optimize',
  'Security',
];

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}
