import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage, type PDFEmbeddedPage } from '@cantoo/pdf-lib';
import { convertQuantityToWords } from '../shared/quantityToWords.ts';

// Exact A4 Portrait dimensions in PDF points (1 mm = 2.83464567 pt)
const MM_TO_PT = 72 / 25.4;
export const A4_WIDTH_PT = 210 * MM_TO_PT; // 595.2756 pt
export const A4_HEIGHT_PT = 297 * MM_TO_PT; // 841.8898 pt

export interface MaterialApplicationItemPdfInput {
  sl_no: number;
  description: string;
  quantity_raw: string;
  unit: string;
  quantity_in_words?: string;
}

export interface MaterialApplicationPdfInput {
  application_code?: string;
  application_date: string;
  recipient_name: string;
  recipient_address: string;
  reference_number: string;
  work_order_number: string;
  work_order_date: string;
  name_of_work: string;
  subject: string;
  application_body: string;
  material_category: string;
  pass_type: 'RETURNABLE' | 'NON-RETURNABLE';
  movement_type: 'MATERIAL IN' | 'MATERIAL OUT';
  vehicle_number: string;
  driver_name: string;
  driver_mobile: string;
  driver_gate_pass_no: string;
  destination_location: string;
  expected_return_date?: string;
  remarks: string;
  signatory_name: string;
  signatory_designation: string;
  top_margin_mm: number;
  bottom_margin_mm: number;
  left_margin_mm: number;
  right_margin_mm: number;
  apply_letterhead_all_pages: boolean;
  items: MaterialApplicationItemPdfInput[];
}

export interface LetterheadAssetInput {
  buffer: Buffer;
  fileType: 'pdf' | 'jpg' | 'png';
}

function sanitizePdfText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2022/g, '*')
    .replace(/\u00A0/g, ' ')
    .replace(/\u20B9/g, 'Rs. ')
    .replace(/[^\x0A\x20-\x7E\xA0-\xFF]/g, ' ');
}

function formatDisplayDate(isoOrRaw: string): string {
  const s = String(isoOrRaw || '').trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) return `${m[3]}-${m[2]}-${m[1]}`;
  return s;
}

function wrapTextToLines(text: string, font: PDFFont, fontSize: number, maxWidth: number): string[] {
  const safe = sanitizePdfText(text);
  const paragraphs = safe.split('\n');
  const out: string[] = [];

  for (const para of paragraphs) {
    const trimmedRight = para.replace(/\s+$/g, '');
    if (!trimmedRight) {
      out.push('');
      continue;
    }
    const words = trimmedRight.split(/\s+/);
    let current = '';

    for (const word of words) {
      if (!word) continue;
      const candidate = current ? `${current} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        current = candidate;
      } else {
        if (current) {
          out.push(current);
          current = '';
        }
        // If a single token exceeds maxWidth, break it safely by characters so nothing ever clips
        if (font.widthOfTextAtSize(word, fontSize) > maxWidth) {
          let chunk = '';
          for (const ch of word) {
            if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
              chunk += ch;
            } else {
              if (chunk) out.push(chunk);
              chunk = ch;
            }
          }
          current = chunk;
        } else {
          current = word;
        }
      }
    }
    if (current) out.push(current);
  }

  return out;
}

function clamp(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return min;
  return Math.max(min, Math.min(max, val));
}

export async function generateMaterialApplicationPdfBuffer(
  data: MaterialApplicationPdfInput,
  letterhead?: LetterheadAssetInput | null
): Promise<{ buffer: Buffer; pageCount: number }> {
  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(sanitizePdfText(data.subject || `Material Application ${data.reference_number || ''}`));
  pdfDoc.setAuthor('M/s Gulshan Kumar Contract Management System (GK CMS)');
  pdfDoc.setCreator('GK CMS A4 Material Application Generator');

  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  // Prepare letterhead background resource once (zero stretching, preserves exact original design)
  let embeddedPdfPage: PDFEmbeddedPage | null = null;
  let embeddedImage: PDFImage | null = null;

  if (letterhead && letterhead.buffer && letterhead.buffer.length > 0) {
    if (letterhead.fileType === 'pdf') {
      const srcDoc = await PDFDocument.load(letterhead.buffer, { ignoreEncryption: true });
      const pages = srcDoc.getPages();
      if (pages.length > 0) {
        embeddedPdfPage = await pdfDoc.embedPage(pages[0]);
      }
    } else if (letterhead.fileType === 'jpg') {
      embeddedImage = await pdfDoc.embedJpg(letterhead.buffer);
    } else if (letterhead.fileType === 'png') {
      embeddedImage = await pdfDoc.embedPng(letterhead.buffer);
    }
  }

  const topMarginPt = clamp(Number(data.top_margin_mm ?? 48), 10, 120) * MM_TO_PT;
  const bottomMarginPt = clamp(Number(data.bottom_margin_mm ?? 26), 10, 80) * MM_TO_PT;
  const leftMarginPt = clamp(Number(data.left_margin_mm ?? 15), 8, 40) * MM_TO_PT;
  const rightMarginPt = clamp(Number(data.right_margin_mm ?? 15), 8, 40) * MM_TO_PT;

  const contentX = leftMarginPt;
  const contentW = A4_WIDTH_PT - leftMarginPt - rightMarginPt;
  const topY = A4_HEIGHT_PT - topMarginPt;
  const minY = bottomMarginPt + 14; // Reserve 14pt above footer edge for page number

  const colorText = rgb(0.08, 0.1, 0.14);
  const colorMuted = rgb(0.32, 0.36, 0.43);
  const colorBorder = rgb(0.28, 0.33, 0.4);
  const colorLightBorder = rgb(0.75, 0.78, 0.83);
  const colorTableHeadBg = rgb(0.93, 0.95, 0.98);
  const colorBannerBlue = rgb(0.043, 0.306, 0.635); // #0B4EA2
  const colorBannerAmber = rgb(0.72, 0.36, 0.02);

  const pages: PDFPage[] = [];
  let y = topY;

  function drawLetterheadOnPage(targetPage: PDFPage, isFirstPage: boolean) {
    if (!isFirstPage && !data.apply_letterhead_all_pages) return;

    if (embeddedPdfPage) {
      const srcW = embeddedPdfPage.width || A4_WIDTH_PT;
      const srcH = embeddedPdfPage.height || A4_HEIGHT_PT;
      // Preserve exact proportions inside A4 without stretching
      const scale = Math.min(A4_WIDTH_PT / srcW, A4_HEIGHT_PT / srcH);
      const drawW = srcW * scale;
      const drawH = srcH * scale;
      const drawX = (A4_WIDTH_PT - drawW) / 2;
      const drawY = A4_HEIGHT_PT - drawH;
      targetPage.drawPage(embeddedPdfPage, { x: drawX, y: drawY, width: drawW, height: drawH });
    } else if (embeddedImage) {
      const dims = embeddedImage.scale(1);
      const imgW = dims.width || A4_WIDTH_PT;
      const imgH = dims.height || A4_HEIGHT_PT;
      const scale = Math.min(A4_WIDTH_PT / imgW, A4_HEIGHT_PT / imgH);
      const drawW = imgW * scale;
      const drawH = imgH * scale;
      const drawX = (A4_WIDTH_PT - drawW) / 2;
      // Anchor at top of A4 so header-only strips sit at the top and full-page letterheads fill A4 cleanly
      const drawY = A4_HEIGHT_PT - drawH;
      targetPage.drawImage(embeddedImage, { x: drawX, y: drawY, width: drawW, height: drawH });
    }
  }

  let page: PDFPage = pdfDoc.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);
  drawLetterheadOnPage(page, true);
  pages.push(page);

  function addNewPage(): PDFPage {
    const p = pdfDoc.addPage([A4_WIDTH_PT, A4_HEIGHT_PT]);
    drawLetterheadOnPage(p, pages.length === 0);
    pages.push(p);
    page = p;
    y = topY;
    return p;
  }

  function ensureSpace(requiredHeight: number) {
    if (y - requiredHeight < minY) {
      addNewPage();
    }
  }

  // ---- 1. Top Reference & Date Row ----
  const refText = sanitizePdfText(data.reference_number ? `Ref. No.: ${data.reference_number}` : '');
  const dateText = sanitizePdfText(`Date: ${formatDisplayDate(data.application_date)}`);

  if (refText) {
    page.drawText(refText, { x: contentX, y: y - 10, size: 9.5, font: fontBold, color: colorText });
  }
  const dateWidth = fontBold.widthOfTextAtSize(dateText, 9.5);
  page.drawText(dateText, {
    x: contentX + contentW - dateWidth,
    y: y - 10,
    size: 9.5,
    font: fontBold,
    color: colorText,
  });
  y -= 18;

  // ---- 2. Clear Pass Classification Banner (RETURNABLE / NON-RETURNABLE + MATERIAL IN / OUT) ----
  const passTypeLabel = data.pass_type === 'RETURNABLE' ? 'RETURNABLE' : 'NON-RETURNABLE';
  const moveTypeLabel = data.movement_type === 'MATERIAL OUT' ? 'MATERIAL OUT' : 'MATERIAL IN';
  const categoryLabel = sanitizePdfText(data.material_category || 'OTHER MATERIALS').toUpperCase();
  const bannerText = `${passTypeLabel}  |  ${moveTypeLabel}  |  ${categoryLabel}`;
  const bannerH = 20;
  const bannerColor = data.pass_type === 'RETURNABLE' ? colorBannerAmber : colorBannerBlue;

  page.drawRectangle({
    x: contentX,
    y: y - bannerH,
    width: contentW,
    height: bannerH,
    color: rgb(0.97, 0.98, 1),
    borderColor: bannerColor,
    borderWidth: 1,
  });
  const bannerTextW = fontBold.widthOfTextAtSize(bannerText, 9.5);
  page.drawText(bannerText, {
    x: contentX + Math.max(6, (contentW - bannerTextW) / 2),
    y: y - 13.5,
    size: 9.5,
    font: fontBold,
    color: bannerColor,
  });
  y -= bannerH + 10;

  // ---- 3. Recipient Block ----
  if (data.recipient_name.trim() || data.recipient_address.trim()) {
    page.drawText('To,', { x: contentX, y: y - 10, size: 9.5, font: fontBold, color: colorText });
    y -= 13;

    if (data.recipient_name.trim()) {
      const nameLines = wrapTextToLines(data.recipient_name, fontBold, 9.5, contentW);
      for (const ln of nameLines) {
        ensureSpace(13);
        page.drawText(ln, { x: contentX, y: y - 9.5, size: 9.5, font: fontBold, color: colorText });
        y -= 12.5;
      }
    }

    if (data.recipient_address.trim()) {
      const addrLines = wrapTextToLines(data.recipient_address, fontRegular, 9.2, contentW * 0.85);
      for (const ln of addrLines) {
        ensureSpace(12.5);
        if (ln) {
          page.drawText(ln, { x: contentX, y: y - 9, size: 9.2, font: fontRegular, color: colorText });
        }
        y -= 12;
      }
    }
    y -= 6;
  }

  // ---- 4. Work Order & Name of Work Metadata ----
  const metaPairs: Array<[string, string]> = [];
  if (data.work_order_number.trim() || data.work_order_date.trim()) {
    const woText = [
      data.work_order_number.trim(),
      data.work_order_date.trim() ? `Dated: ${formatDisplayDate(data.work_order_date)}` : '',
    ]
      .filter(Boolean)
      .join('   |   ');
    metaPairs.push(['Work Order No.:', woText]);
  }
  if (data.name_of_work.trim()) {
    metaPairs.push(['Name of Work:', data.name_of_work.trim()]);
  }

  const labelColW = 92;
  const valColW = contentW - labelColW;
  for (const [k, v] of metaPairs) {
    const valLines = wrapTextToLines(v, fontRegular, 9.2, valColW);
    const blockH = Math.max(1, valLines.length) * 12.5 + 2;
    ensureSpace(blockH);
    page.drawText(sanitizePdfText(k), { x: contentX, y: y - 9.5, size: 9.2, font: fontBold, color: colorText });
    let ly = y;
    for (const ln of valLines) {
      page.drawText(ln, { x: contentX + labelColW, y: ly - 9.5, size: 9.2, font: fontRegular, color: colorText });
      ly -= 12.5;
    }
    y -= blockH;
  }
  if (metaPairs.length > 0) y -= 4;

  // ---- 5. Subject Line ----
  if (data.subject.trim()) {
    const subPrefix = 'Subject: ';
    const subPrefixW = fontBold.widthOfTextAtSize(subPrefix, 9.8);
    const subLines = wrapTextToLines(data.subject.trim(), fontBold, 9.8, contentW - subPrefixW);
    const blockH = Math.max(1, subLines.length) * 13.5 + 4;
    ensureSpace(blockH);
    page.drawText(subPrefix, { x: contentX, y: y - 10, size: 9.8, font: fontBold, color: colorText });
    let sy = y;
    for (let i = 0; i < subLines.length; i++) {
      page.drawText(subLines[i], {
        x: contentX + subPrefixW,
        y: sy - 10,
        size: 9.8,
        font: fontBold,
        color: colorText,
      });
      sy -= 13.5;
    }
    y -= blockH + 3;
  }

  // ---- 6. Application Body ----
  if (data.application_body.trim()) {
    const bodyLines = wrapTextToLines(data.application_body.trim(), fontRegular, 9.5, contentW);
    for (const ln of bodyLines) {
      ensureSpace(13.5);
      if (ln) {
        page.drawText(ln, { x: contentX, y: y - 9.5, size: 9.5, font: fontRegular, color: colorText });
      }
      y -= ln ? 13 : 8;
    }
    y -= 6;
  }

  // ---- 7. Dynamic 3-Column Material Table: SL. NO. | DESCRIPTION | QTY. ----
  const colSlW = 40;
  const colQtyW = Math.round(contentW * 0.36); // Generous width for exact qty + CAPITAL LETTERS words
  const colDescW = contentW - colSlW - colQtyW;
  const tableHeaderH = 22;
  const cellPadX = 6;
  const cellPadY = 5;
  const tableFontSize = 8.8;
  const tableLineH = 11.8;

  function drawTableHeader() {
    ensureSpace(tableHeaderH + 26); // Keep header attached to at least one row
    const topEdge = y;
    const botEdge = y - tableHeaderH;

    page.drawRectangle({
      x: contentX,
      y: botEdge,
      width: contentW,
      height: tableHeaderH,
      color: colorTableHeadBg,
      borderColor: colorBorder,
      borderWidth: 0.85,
    });

    // Vertical column dividers
    page.drawLine({
      start: { x: contentX + colSlW, y: topEdge },
      end: { x: contentX + colSlW, y: botEdge },
      thickness: 0.85,
      color: colorBorder,
    });
    page.drawLine({
      start: { x: contentX + colSlW + colDescW, y: topEdge },
      end: { x: contentX + colSlW + colDescW, y: botEdge },
      thickness: 0.85,
      color: colorBorder,
    });

    const h1 = 'SL. NO.';
    const h2 = 'DESCRIPTION';
    const h3 = 'QTY.';
    const h1W = fontBold.widthOfTextAtSize(h1, 8.8);
    page.drawText(h1, {
      x: contentX + (colSlW - h1W) / 2,
      y: botEdge + 7,
      size: 8.8,
      font: fontBold,
      color: colorText,
    });
    page.drawText(h2, {
      x: contentX + colSlW + cellPadX,
      y: botEdge + 7,
      size: 8.8,
      font: fontBold,
      color: colorText,
    });
    page.drawText(h3, {
      x: contentX + colSlW + colDescW + cellPadX,
      y: botEdge + 7,
      size: 8.8,
      font: fontBold,
      color: colorText,
    });

    y = botEdge;
  }

  const normalizedItems = (data.items || []).filter(
    (it) => String(it.description || '').trim() || String(it.quantity_raw || '').trim()
  );

  if (normalizedItems.length > 0) {
    drawTableHeader();

    for (let idx = 0; idx < normalizedItems.length; idx++) {
      const row = normalizedItems[idx];
      const slLabel = String(idx + 1);
      const parsed = convertQuantityToWords(row.quantity_raw, row.unit);

      // Quantity cell displays original numeric quantity + unit on bold top line and (WORDS IN CAPS) neatly wrapped below
      const qtyPrimary = row.quantity_raw.trim()
        ? sanitizePdfText(row.unit.trim() ? `${row.quantity_raw.trim()} ${row.unit.trim()}` : row.quantity_raw.trim())
        : '-';
      const wordsText = parsed.valid
        ? `(${parsed.wordsOnly})`
        : row.quantity_in_words && row.quantity_in_words.trim()
        ? `(${sanitizePdfText(row.quantity_in_words.trim()).toUpperCase()})`
        : '';

      const descLinesAll = wrapTextToLines(row.description || '-', fontRegular, tableFontSize, colDescW - cellPadX * 2);
      const qtyPrimaryLines = wrapTextToLines(qtyPrimary, fontBold, tableFontSize, colQtyW - cellPadX * 2);
      const qtyWordsLines = wordsText
        ? wrapTextToLines(wordsText, fontRegular, 7.9, colQtyW - cellPadX * 2)
        : [];

      // Split extraordinarily long descriptions across pages safely if needed, while normal rows move cleanly as a unit
      let descCursor = 0;
      let firstSlice = true;

      while (descCursor < Math.max(1, descLinesAll.length) || firstSlice) {
        const remainingDesc = descLinesAll.slice(descCursor);
        const qtyLinesHeight = firstSlice
          ? qtyPrimaryLines.length * tableLineH + (qtyWordsLines.length > 0 ? qtyWordsLines.length * 10.5 + 2 : 0)
          : 0;
        const fullDescHeight = Math.max(1, remainingDesc.length) * tableLineH;
        const idealRowH = Math.max(22, Math.max(fullDescHeight, qtyLinesHeight) + cellPadY * 2);

        const availH = y - minY;
        if (idealRowH > availH) {
          // If moving to a fresh page lets the whole row fit, move to next page and repeat header
          const maxPageBodyH = topY - minY - tableHeaderH - 4;
          if (idealRowH <= maxPageBodyH) {
            addNewPage();
            drawTableHeader();
          } else if (availH < 48) {
            addNewPage();
            drawTableHeader();
          }
        }

        const currentAvailH = Math.max(24, y - minY);
        const maxLinesHere = Math.max(1, Math.floor((currentAvailH - cellPadY * 2) / tableLineH));
        const sliceDesc = remainingDesc.slice(0, maxLinesHere);
        const sliceDescH = Math.max(1, sliceDesc.length) * tableLineH;
        const sliceRowH = Math.max(22, Math.max(sliceDescH, firstSlice ? qtyLinesHeight : 0) + cellPadY * 2);

        const rowTop = y;
        const rowBot = y - sliceRowH;

        // Draw row outline & dividers
        page.drawRectangle({
          x: contentX,
          y: rowBot,
          width: contentW,
          height: sliceRowH,
          borderColor: colorBorder,
          borderWidth: 0.75,
        });
        page.drawLine({
          start: { x: contentX + colSlW, y: rowTop },
          end: { x: contentX + colSlW, y: rowBot },
          thickness: 0.75,
          color: colorBorder,
        });
        page.drawLine({
          start: { x: contentX + colSlW + colDescW, y: rowTop },
          end: { x: contentX + colSlW + colDescW, y: rowBot },
          thickness: 0.75,
          color: colorBorder,
        });

        // SL. NO. (centered on first slice)
        if (firstSlice) {
          const slW = fontBold.widthOfTextAtSize(slLabel, tableFontSize);
          page.drawText(slLabel, {
            x: contentX + (colSlW - slW) / 2,
            y: rowTop - cellPadY - 8.8,
            size: tableFontSize,
            font: fontBold,
            color: colorText,
          });
        }

        // DESCRIPTION lines
        let dy = rowTop - cellPadY - 8.8;
        for (const dLine of sliceDesc) {
          if (dLine) {
            page.drawText(dLine, {
              x: contentX + colSlW + cellPadX,
              y: dy,
              size: tableFontSize,
              font: fontRegular,
              color: colorText,
            });
          }
          dy -= tableLineH;
        }

        // QTY. lines (numeric + CAPITAL LETTERS words) on first slice
        if (firstSlice) {
          let qy = rowTop - cellPadY - 8.8;
          for (const qLine of qtyPrimaryLines) {
            page.drawText(qLine, {
              x: contentX + colSlW + colDescW + cellPadX,
              y: qy,
              size: tableFontSize,
              font: fontBold,
              color: colorText,
            });
            qy -= tableLineH;
          }
          if (qtyWordsLines.length > 0) {
            qy -= 1;
            for (const wLine of qtyWordsLines) {
              page.drawText(wLine, {
                x: contentX + colSlW + colDescW + cellPadX,
                y: qy,
                size: 7.9,
                font: fontRegular,
                color: colorMuted,
              });
              qy -= 10.5;
            }
          }
        }

        y = rowBot;
        descCursor += sliceDesc.length;
        firstSlice = false;
        if (descCursor >= descLinesAll.length) break;
      }
    }

    y -= 10;
  }

  // ---- 8. Transport, Vehicle, Driver & Pass Details Box ----
  const transportRows: Array<[string, string]> = [];
  if (data.vehicle_number.trim()) transportRows.push(['Vehicle Registration No.', data.vehicle_number.trim().toUpperCase()]);
  if (data.driver_name.trim() || data.driver_mobile.trim()) {
    const drv = [data.driver_name.trim(), data.driver_mobile.trim() ? `Mob: ${data.driver_mobile.trim()}` : '']
      .filter(Boolean)
      .join('  |  ');
    transportRows.push(['Driver Name & Mobile', drv]);
  }
  if (data.driver_gate_pass_no.trim()) transportRows.push(['Driver Gate Pass No.', data.driver_gate_pass_no.trim()]);
  if (data.destination_location.trim()) transportRows.push(['Unloading / Destination', data.destination_location.trim()]);
  transportRows.push(['Pass Classification', `${passTypeLabel} (${moveTypeLabel})`]);
  if (data.pass_type === 'RETURNABLE' && data.expected_return_date && data.expected_return_date.trim()) {
    transportRows.push(['Expected Return Date', formatDisplayDate(data.expected_return_date)]);
  }
  if (data.remarks.trim()) transportRows.push(['Remarks', data.remarks.trim()]);

  if (transportRows.length > 0) {
    const tLabelW = 135;
    const tValW = contentW - tLabelW - 14;
    const preparedRows = transportRows.map(([k, v]) => {
      const lines = wrapTextToLines(v, fontRegular, 8.8, tValW);
      const h = Math.max(16, lines.length * 11.5 + 6);
      return { k, lines, h };
    });
    const totalBoxH = 18 + preparedRows.reduce((s, r) => s + r.h, 0);

    ensureSpace(totalBoxH + 6);

    // Header strip
    page.drawRectangle({
      x: contentX,
      y: y - 18,
      width: contentW,
      height: 18,
      color: colorTableHeadBg,
      borderColor: colorLightBorder,
      borderWidth: 0.7,
    });
    page.drawText('VEHICLE, DRIVER & GATE PASS DETAILS', {
      x: contentX + 6,
      y: y - 12.5,
      size: 8.5,
      font: fontBold,
      color: colorText,
    });
    y -= 18;

    for (const r of preparedRows) {
      if (y - r.h < minY) addNewPage();
      const rowBot = y - r.h;
      page.drawRectangle({
        x: contentX,
        y: rowBot,
        width: contentW,
        height: r.h,
        borderColor: colorLightBorder,
        borderWidth: 0.6,
      });
      page.drawLine({
        start: { x: contentX + tLabelW, y },
        end: { x: contentX + tLabelW, y: rowBot },
        thickness: 0.6,
        color: colorLightBorder,
      });
      page.drawText(sanitizePdfText(r.k), {
        x: contentX + 6,
        y: y - 11.5,
        size: 8.6,
        font: fontBold,
        color: colorMuted,
      });
      let vy = y - 11.5;
      for (const vl of r.lines) {
        page.drawText(vl, {
          x: contentX + tLabelW + 6,
          y: vy,
          size: 8.8,
          font: fontRegular,
          color: colorText,
        });
        vy -= 11.5;
      }
      y = rowBot;
    }
    y -= 14;
  }

  // ---- 9. Closing & Authorized Signatory Block ----
  const sigBlockH = 88;
  ensureSpace(sigBlockH);

  page.drawText('Thanking you,', { x: contentX, y: y - 10, size: 9.5, font: fontRegular, color: colorText });
  y -= 16;

  const rightColX = contentX + contentW - 210;
  page.drawText('Yours faithfully,', { x: contentX, y: y - 10, size: 9.5, font: fontBold, color: colorText });

  // Right side: Gate / Store Verification space
  page.drawText('CISF / Security / Receiver Verification', {
    x: rightColX,
    y: y - 10,
    size: 8.5,
    font: fontBold,
    color: colorMuted,
  });

  y -= 44; // Space for physical wet signature & company stamp

  page.drawLine({
    start: { x: contentX, y },
    end: { x: contentX + 185, y },
    thickness: 0.75,
    color: colorBorder,
  });
  page.drawLine({
    start: { x: rightColX, y },
    end: { x: rightColX + 195, y },
    thickness: 0.75,
    color: colorLightBorder,
  });

  y -= 12;
  const sigName = sanitizePdfText(data.signatory_name.trim() || 'Authorized Signatory');
  const sigDesig = sanitizePdfText(data.signatory_designation.trim() || 'M/s Gulshan Kumar');

  page.drawText(sigName, { x: contentX, y, size: 9.5, font: fontBold, color: colorText });
  page.drawText('Signature, Name & Date with Stamp', {
    x: rightColX,
    y,
    size: 8,
    font: fontRegular,
    color: colorMuted,
  });

  y -= 12;
  page.drawText(sigDesig, { x: contentX, y, size: 8.8, font: fontRegular, color: colorMuted });

  // ---- 10. Subtle Page X of Y numbering inside safe bottom area ----
  const totalPages = pages.length;
  for (let pIdx = 0; pIdx < totalPages; pIdx++) {
    const p = pages[pIdx];
    const footerTxt = `Page ${pIdx + 1} of ${totalPages}${data.application_code ? `  |  ${sanitizePdfText(data.application_code)}` : ''}`;
    const fw = fontRegular.widthOfTextAtSize(footerTxt, 7.5);
    p.drawText(footerTxt, {
      x: contentX + contentW - fw,
      y: Math.max(8, bottomMarginPt + 2),
      size: 7.5,
      font: fontRegular,
      color: colorMuted,
    });
  }

  const pdfBytes = await pdfDoc.save();
  return {
    buffer: Buffer.from(pdfBytes),
    pageCount: totalPages,
  };
}
