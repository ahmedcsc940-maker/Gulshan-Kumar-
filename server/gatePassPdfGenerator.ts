import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from '@cantoo/pdf-lib';

export interface ResidenceHistoryEntry {
  from_date: string;
  to_date: string;
  address: string;
  police_station_district: string;
}

export interface ReferencePerson {
  name: string;
  address: string;
  mobile: string;
}

export interface GatePassSensitivePii {
  aadhaar_number: string;
  pan_number: string;
  bank_account_number: string;
  bank_ifsc: string;
  contractor_pan: string;
  contractor_aadhaar: string;
}

export interface GatePassFormData {
  // Application metadata
  refinery_unit: string;
  category_type: 'General' | 'TT Crew' | 'Security Guard';
  application_date: string;
  location_name: string;
  work_order_number: string;

  // Particulars 1-6: Worker Personal Particulars
  full_name: string;
  father_name: string;
  date_of_birth: string;
  age: string;
  blood_group: string;
  identification_mark: string;

  // Particular 7(A): Present Address (Period of Stay)
  present_address: string;
  present_period_of_stay: string;
  village_town: string;
  post_office: string;
  police_station: string;
  district: string;
  pin_code: string;
  state: string;
  mobile_number: string;

  // Particular 7(B): Past Address (Period)
  past_address: string;
  past_period_of_stay: string;
  past_village_town: string;
  past_post_office: string;
  past_police_station: string;
  past_district: string;
  past_pin_code: string;
  past_state: string;
  past_mobile_number: string;

  // Particular 8-9: Government ID & PAN (sensitive Aadhaar/PAN in GatePassSensitivePii)
  id_proof_type: string;
  other_govt_id_number: string;

  // Particular 10: Permanent Address & Place of Birth
  permanent_address: string;
  perm_village_town: string;
  perm_post_office: string;
  perm_police_station: string;
  perm_district_pin: string;
  perm_state: string;
  place_of_birth: string;

  // Particular 11: Previous Employment as Contract Workman
  previous_contract_employment: string;

  // Particular 12: Places Resided During Last Five Years
  residence_history: ResidenceHistoryEntry[];

  // Particular 13: Arrest / Prosecution / Detention / Conviction Declaration
  arrest_prosecution_flag: 'No' | 'Yes' | '';
  arrest_prosecution_details: string;

  // Particular 14: Two References
  references: [ReferencePerson, ReferencePerson];

  // Particulars 15-18: UAN, Previous PF, Bank, Previous Pass
  uan_number: string;
  previous_pf_number: string;
  bank_name: string;
  bank_branch: string;
  previous_pass_reference: string;

  // Particular 19: For TT Crew
  tt_driving_licence_no: string;
  tt_dl_validity: string;
  tt_issuing_authority: string;
  tt_vehicle_reg_no: string;

  // Particular 20: For Security Guards
  sg_esm_status: '' | 'ESM' | 'Non-ESM';
  sg_service_book_ref: string;
  sg_rank_unit: string;

  // Particular 21: Worker Declaration
  declaration_place: string;
  declaration_date: string;

  // Particular 22: Details of Contractor Engaging the Above Person
  contractor_name: string;
  contractor_father_name: string;
  contractor_mobile: string;
  contractor_address: string;
  work_order_date: string;
  name_of_work: string;
  work_order_completion_date: string;
  contractor_pf_code: string;
  contractor_esi_code: string;
}

export interface GatePassFullPayload extends GatePassFormData, GatePassSensitivePii {}

export interface MissingFieldItem {
  key: string;
  label: string;
  section: string;
}

export function createEmptyGatePassData(): GatePassFullPayload {
  return {
    refinery_unit: 'IOCL, Guwahati Refinery',
    category_type: 'General',
    application_date: new Date().toISOString().slice(0, 10),
    location_name: '',
    work_order_number: '',

    full_name: '',
    father_name: '',
    date_of_birth: '',
    age: '',
    blood_group: '',
    identification_mark: '',

    present_address: '',
    present_period_of_stay: '',
    village_town: '',
    post_office: '',
    police_station: '',
    district: '',
    pin_code: '',
    state: '',
    mobile_number: '',

    past_address: '',
    past_period_of_stay: '',
    past_village_town: '',
    past_post_office: '',
    past_police_station: '',
    past_district: '',
    past_pin_code: '',
    past_state: '',
    past_mobile_number: '',

    id_proof_type: 'Aadhaar Card',
    other_govt_id_number: '',
    aadhaar_number: '',
    pan_number: '',

    permanent_address: '',
    perm_village_town: '',
    perm_post_office: '',
    perm_police_station: '',
    perm_district_pin: '',
    perm_state: '',
    place_of_birth: '',

    previous_contract_employment: '',

    residence_history: [
      { from_date: '', to_date: '', address: '', police_station_district: '' },
      { from_date: '', to_date: '', address: '', police_station_district: '' },
      { from_date: '', to_date: '', address: '', police_station_district: '' },
    ],

    arrest_prosecution_flag: '',
    arrest_prosecution_details: '',

    references: [
      { name: '', address: '', mobile: '' },
      { name: '', address: '', mobile: '' },
    ],

    uan_number: '',
    previous_pf_number: '',
    bank_name: '',
    bank_branch: '',
    bank_account_number: '',
    bank_ifsc: '',
    previous_pass_reference: '',

    tt_driving_licence_no: '',
    tt_dl_validity: '',
    tt_issuing_authority: '',
    tt_vehicle_reg_no: '',

    sg_esm_status: '',
    sg_service_book_ref: '',
    sg_rank_unit: '',

    declaration_place: 'Guwahati',
    declaration_date: new Date().toISOString().slice(0, 10),

    contractor_name: 'M/s Gulshan Kumar',
    contractor_father_name: '',
    contractor_mobile: '',
    contractor_address: '',
    contractor_pan: '',
    contractor_aadhaar: '',
    work_order_date: '',
    name_of_work: '',
    work_order_completion_date: '',
    contractor_pf_code: '',
    contractor_esi_code: '',
  };
}

export function calculateAgeFromDob(dob: string): string {
  const clean = String(dob || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) return '';
  const birth = new Date(`${clean}T00:00:00Z`);
  if (Number.isNaN(birth.getTime())) return '';
  const now = new Date();
  let age = now.getUTCFullYear() - birth.getUTCFullYear();
  const m = now.getUTCMonth() - birth.getUTCMonth();
  if (m < 0 || (m === 0 && now.getUTCDate() < birth.getUTCDate())) {
    age--;
  }
  return age >= 14 && age <= 100 ? String(age) : '';
}

export function computeMissingRequiredFields(
  data: GatePassFullPayload,
  hasPhoto: boolean
): MissingFieldItem[] {
  const missing: MissingFieldItem[] = [];
  const req = (val: string | undefined | null, key: string, label: string, section: string) => {
    if (!String(val || '').trim()) {
      missing.push({ key, label, section });
    }
  };

  req(data.full_name, 'full_name', '1. Name in Full', 'Particulars 1–6');
  req(data.father_name, 'father_name', "2. Father's Name", 'Particulars 1–6');
  req(data.date_of_birth, 'date_of_birth', '3. DOB (dd/mm/yy)', 'Particulars 1–6');
  req(data.blood_group, 'blood_group', '5. Blood Group', 'Particulars 1–6');
  req(data.identification_mark, 'identification_mark', '6. Identification Mark', 'Particulars 1–6');

  req(data.present_period_of_stay, 'present_period_of_stay', '7(A). Period of Stay', 'Present Address');
  if (!String(data.village_town || '').trim() && !String(data.present_address || '').trim()) {
    missing.push({ key: 'village_town', label: '7(A). Village/Town (Present)', section: 'Present Address' });
  }
  req(data.police_station, 'police_station', '7(A). Police Station', 'Present Address');
  req(data.district, 'district', '7(A). District', 'Present Address');
  req(data.pin_code, 'pin_code', '7(A). Pin Code', 'Present Address');
  req(data.state, 'state', '7(A). State', 'Present Address');
  req(data.mobile_number, 'mobile_number', '7(A). Mobile No.', 'Present Address');

  if (!String(data.aadhaar_number || '').trim() && !String(data.other_govt_id_number || '').trim()) {
    missing.push({ key: 'aadhaar_number', label: '8. Aadhar No. or Govt.-approved ID', section: 'ID & PAN' });
  }

  if (!String(data.perm_village_town || '').trim() && !String(data.permanent_address || '').trim()) {
    missing.push({ key: 'perm_village_town', label: '10. Permanent Address (Village/Town)', section: 'Permanent Address' });
  }
  req(data.place_of_birth, 'place_of_birth', '10. Place of Birth', 'Permanent Address');

  req(data.arrest_prosecution_flag, 'arrest_prosecution_flag', '13. Arrest / Prosecution Declaration', 'Antecedents');
  if (data.arrest_prosecution_flag === 'Yes') {
    req(data.arrest_prosecution_details, 'arrest_prosecution_details', '13. Arrest / Prosecution Details', 'Antecedents');
  }
  req(data.references?.[0]?.name, 'ref_1_name', '14. Reference 1 Name', 'References');
  req(data.references?.[0]?.mobile, 'ref_1_mobile', '14. Reference 1 Mobile', 'References');
  req(data.references?.[1]?.name, 'ref_2_name', '14. Reference 2 Name', 'References');
  req(data.references?.[1]?.mobile, 'ref_2_mobile', '14. Reference 2 Mobile', 'References');

  if (data.category_type === 'TT Crew') {
    req(data.tt_driving_licence_no, 'tt_driving_licence_no', '19(a). Driving License No.', 'TT Crew');
    req(data.tt_dl_validity, 'tt_dl_validity', '19(a). DL Validity', 'TT Crew');
    req(data.tt_issuing_authority, 'tt_issuing_authority', '19(b). Issuing Authority', 'TT Crew');
    req(data.tt_vehicle_reg_no, 'tt_vehicle_reg_no', '19(c). Vehicle Reg. No.', 'TT Crew');
  }
  if (data.category_type === 'Security Guard') {
    req(data.sg_esm_status, 'sg_esm_status', '20. ESM / Non-ESM Status', 'Security Guard');
    if (data.sg_esm_status === 'ESM') {
      req(data.sg_service_book_ref, 'sg_service_book_ref', '20. Discharge Book Reference No.', 'Security Guard');
    }
  }

  req(data.contractor_name, 'contractor_name', '22(a). Name of Contractor', 'Contractor Details');
  req(data.contractor_mobile, 'contractor_mobile', '22(c). Contractor Mobile No.', 'Contractor Details');
  req(data.contractor_address, 'contractor_address', '22(d). Full Address of Contractor', 'Contractor Details');
  req(data.work_order_number, 'work_order_number', '22(g). Work Order No.', 'Contractor Details');
  req(data.name_of_work, 'name_of_work', '22(h). Name of Work', 'Contractor Details');
  req(data.work_order_completion_date, 'work_order_completion_date', '22(i). Date of Completion of Work Order', 'Contractor Details');

  if (!hasPhoto) {
    missing.push({ key: 'photo_file_id', label: 'Recent Coloured Passport-Size Photograph', section: 'Photograph' });
  }

  return missing;
}

/**
 * Sanitize text for WinAnsi PDF fonts so special unicode characters never throw.
 */
function pdfSafe(input: unknown): string {
  return String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u20B9/g, 'Rs.')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatDdMmYy(iso: string): string {
  const s = pdfSafe(iso);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-');
    return `${d}/${m}/${y.slice(-2)}`;
  }
  return s;
}

function formatDdMmYyyy(iso: string): string {
  const s = pdfSafe(iso);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-');
    return `${d}/${m}/${y}`;
  }
  return s;
}

function wrapLines(text: string, font: PDFFont, size: number, maxW: number, maxLines: number): string[] {
  const clean = pdfSafe(text);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let cur = '';

  const splitLong = (w: string) => {
    let chunk = '';
    for (const ch of w) {
      if (font.widthOfTextAtSize(chunk + ch, size) <= maxW) {
        chunk += ch;
      } else {
        if (chunk) lines.push(chunk);
        chunk = ch;
        if (lines.length >= maxLines) return '';
      }
    }
    return chunk;
  };

  for (const w of words) {
    if (lines.length >= maxLines) break;
    const cand = cur ? `${cur} ${w}` : w;
    if (font.widthOfTextAtSize(cand, size) <= maxW) {
      cur = cand;
    } else if (!cur) {
      cur = splitLong(w);
    } else {
      lines.push(cur);
      if (lines.length >= maxLines) {
        cur = '';
        break;
      }
      if (font.widthOfTextAtSize(w, size) <= maxW) {
        cur = w;
      } else {
        cur = splitLong(w);
      }
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines) {
    let last = lines[maxLines - 1];
    while (last.length > 3 && font.widthOfTextAtSize(last, size) > maxW) {
      last = last.slice(0, -1);
    }
    lines[maxLines - 1] = last;
  }
  return lines;
}

// Traditional ISO A4 Portrait (210mm x 297mm) in points — official black-and-white printed form styling
const A4_W = 595.28;
const A4_H = 841.89;
const M = 22;
const CW = A4_W - M * 2; // 551.28 pt
const INK = rgb(0.05, 0.05, 0.05);
const SUB_INK = rgb(0.22, 0.22, 0.22);
const LINE_CLR = rgb(0.1, 0.1, 0.1);
const LIGHT_GRAY = rgb(0.95, 0.95, 0.95);
const WHITE = rgb(1, 1, 1);

interface Ctx {
  page: PDFPage;
  reg: PDFFont;
  bold: PDFFont;
  ital: PDFFont;
}

function drawCell(
  ctx: Ctx,
  x: number,
  topY: number,
  w: number,
  h: number,
  opts: {
    fill?: ReturnType<typeof rgb>;
    borderWidth?: number;
    text?: string;
    boldText?: boolean;
    italicText?: boolean;
    size?: number;
    align?: 'left' | 'center' | 'right';
    padX?: number;
    padTop?: number;
    lineGap?: number;
    color?: ReturnType<typeof rgb>;
  } = {}
) {
  const {
    fill,
    borderWidth = 0.65,
    text = '',
    boldText = false,
    italicText = false,
    size = 8.0,
    align = 'left',
    padX = 3.5,
    padTop = 3,
    lineGap = 1.8,
    color = INK,
  } = opts;

  const botY = topY - h;
  ctx.page.drawRectangle({
    x,
    y: botY,
    width: w,
    height: h,
    color: fill,
    borderColor: LINE_CLR,
    borderWidth,
  });

  if (!text) return;
  const font = boldText ? ctx.bold : italicText ? ctx.ital : ctx.reg;
  const availW = Math.max(8, w - padX * 2);
  const step = size + lineGap;
  const maxLines = Math.max(1, Math.floor((h - padTop - 1.5) / step));
  const lines = wrapLines(text, font, size, availW, maxLines);

  lines.forEach((ln, idx) => {
    const ty = topY - padTop - size - idx * step + 1;
    if (ty < botY + 1) return;
    let tx = x + padX;
    if (align === 'center') {
      tx = x + Math.max(padX, (w - font.widthOfTextAtSize(ln, size)) / 2);
    } else if (align === 'right') {
      tx = x + Math.max(padX, w - padX - font.widthOfTextAtSize(ln, size));
    }
    ctx.page.drawText(ln, { x: tx, y: ty, size, font, color });
  });
}

function drawLabeledCell(
  ctx: Ctx,
  x: number,
  topY: number,
  w: number,
  h: number,
  label: string,
  value: string,
  opts: {
    labelSize?: number;
    valueSize?: number;
    valueBold?: boolean;
    inline?: boolean;
    fill?: ReturnType<typeof rgb>;
    padX?: number;
  } = {}
) {
  const {
    labelSize = 7.4,
    valueSize = 8.1,
    valueBold = false,
    inline = false,
    fill,
    padX = 3.5,
  } = opts;

  const botY = topY - h;
  ctx.page.drawRectangle({
    x,
    y: botY,
    width: w,
    height: h,
    color: fill,
    borderColor: LINE_CLR,
    borderWidth: 0.65,
  });

  const innerW = Math.max(10, w - padX * 2);
  const lbl = pdfSafe(label);
  const val = pdfSafe(value);
  const vFont = valueBold ? ctx.bold : ctx.reg;

  if (inline) {
    const lblText = `${lbl}: `;
    const lw = ctx.bold.widthOfTextAtSize(lblText, labelSize);
    const firstY = topY - 3 - Math.max(labelSize, valueSize) + 1;
    ctx.page.drawText(lblText, { x: x + padX, y: firstY, size: labelSize, font: ctx.bold, color: INK });
    if (val) {
      const remW = Math.max(20, innerW - lw);
      const step = valueSize + 1.8;
      const maxL = Math.max(1, Math.floor((h - 4) / step));
      const lines = wrapLines(val, vFont, valueSize, remW, maxL);
      lines.forEach((ln, i) => {
        const ty = firstY - i * step;
        if (ty < botY + 1) return;
        ctx.page.drawText(ln, {
          x: i === 0 ? x + padX + lw : x + padX,
          y: ty,
          size: valueSize,
          font: vFont,
          color: INK,
        });
      });
    }
    return;
  }

  let cy = topY - 1.8;
  const lblLines = wrapLines(lbl, ctx.bold, labelSize, innerW, 2);
  for (const ln of lblLines) {
    cy -= labelSize + 0.8;
    if (cy < botY + 1) break;
    ctx.page.drawText(ln, { x: x + padX, y: cy, size: labelSize, font: ctx.bold, color: SUB_INK });
  }
  cy -= 0.8;
  if (val) {
    const step = valueSize + 1.3;
    const maxL = Math.max(1, Math.floor((cy - botY - 0.8) / step));
    const vLines = wrapLines(val, vFont, valueSize, innerW, maxL);
    for (const ln of vLines) {
      cy -= step;
      if (cy < botY + 1.0) break;
      ctx.page.drawText(ln, { x: x + padX, y: cy, size: valueSize, font: vFont, color: INK });
    }
  }
}

function drawParticularRow(
  ctx: Ctx,
  x: number,
  topY: number,
  w: number,
  h: number,
  slNo: string,
  label: string,
  value: string,
  opts: {
    slW?: number;
    labelW?: number;
    labelSize?: number;
    valueSize?: number;
    valueBold?: boolean;
    subNote?: string;
  } = {}
) {
  const slW = opts.slW ?? 22;
  const labelW = opts.labelW ?? 186;
  const valW = w - slW - labelW;

  drawCell(ctx, x, topY, slW, h, { text: slNo, boldText: true, size: 8.0, align: 'center', padTop: 4 });

  // Label (+ optional italic sub-note)
  const botY = topY - h;
  ctx.page.drawRectangle({
    x: x + slW,
    y: botY,
    width: labelW,
    height: h,
    borderColor: LINE_CLR,
    borderWidth: 0.65,
  });
  const lSize = opts.labelSize ?? 7.8;
  const lLines = wrapLines(label, ctx.bold, lSize, labelW - 7, 3);
  let ly = topY - 3;
  for (const ln of lLines) {
    ly -= lSize + 1.4;
    if (ly < botY + 1.5) break;
    ctx.page.drawText(ln, { x: x + slW + 3.5, y: ly, size: lSize, font: ctx.bold, color: INK });
  }
  if (opts.subNote) {
    const nLines = wrapLines(opts.subNote, ctx.ital, 6.4, labelW - 7, 2);
    for (const ln of nLines) {
      ly -= 7.4;
      if (ly < botY + 1.2) break;
      ctx.page.drawText(ln, { x: x + slW + 3.5, y: ly, size: 6.4, font: ctx.ital, color: SUB_INK });
    }
  }

  drawCell(ctx, x + slW + labelW, topY, valW, h, {
    text: value,
    boldText: Boolean(opts.valueBold),
    size: opts.valueSize ?? 8.2,
    padTop: 4,
  });
}

export async function generateIoclGatePassPdfBuffer(params: {
  data: GatePassFullPayload;
  applicationCode: string;
  versionNumber: number;
  workerStaffCode: string;
  photoBuffer?: Buffer | null;
  photoMimeType?: string | null;
}): Promise<Buffer> {
  const { data, applicationCode, versionNumber, workerStaffCode, photoBuffer, photoMimeType } = params;

  const pdfDoc = await PDFDocument.create();
  pdfDoc.setTitle(`IOCL Guwahati Refinery Character & Antecedent Verification Form - ${pdfSafe(data.full_name || workerStaffCode)}`);
  pdfDoc.setSubject('Particulars for Verification of Character and Antecedent - IOCL Guwahati Refinery');
  pdfDoc.setCreator('M/s Gulshan Kumar Contract Management System (GK CMS)');

  const reg = await pdfDoc.embedFont(StandardFonts.TimesRoman);
  const bold = await pdfDoc.embedFont(StandardFonts.TimesRomanBold);
  const ital = await pdfDoc.embedFont(StandardFonts.TimesRomanItalic);

  // =========================================================================
  // PAGE 1 — OFFICIAL IOCL GUWAHATI REFINERY FORM (PARTICULARS 1 TO 19)
  // =========================================================================
  const page1 = pdfDoc.addPage([A4_W, A4_H]);
  const c1: Ctx = { page: page1, reg, bold, ital };

  // Outer official form border
  page1.drawRectangle({
    x: M - 4,
    y: M - 4,
    width: CW + 8,
    height: A4_H - (M - 4) * 2,
    borderColor: INK,
    borderWidth: 1.0,
  });

  let y = A4_H - M;
  const photoW = 84;
  const photoH = 102;
  const hdrW = CW - photoW - 6;

  // Header left block (no modern styling — exact formal black-and-white header)
  page1.drawRectangle({
    x: M,
    y: y - photoH,
    width: hdrW,
    height: photoH,
    borderColor: LINE_CLR,
    borderWidth: 0.75,
  });

  const centerHdr = (txt: string, dy: number, sz: number, font: PDFFont, underline = false) => {
    const s = pdfSafe(txt);
    const tw = font.widthOfTextAtSize(s, sz);
    const tx = M + Math.max(4, (hdrW - tw) / 2);
    const ty = y - dy;
    page1.drawText(s, { x: tx, y: ty, size: sz, font, color: INK });
    if (underline) {
      page1.drawLine({ start: { x: tx, y: ty - 1.5 }, end: { x: tx + tw, y: ty - 1.5 }, thickness: 0.65, color: INK });
    }
  };

  centerHdr('PARTICULARS FOR VERIFICATION OF CHARACTER AND ANTECEDENT', 14, 9.6, bold, true);
  centerHdr('IN RESPECT OF CONTRACTOR / CONTRACTUAL WORKER', 26, 9.6, bold, true);
  centerHdr('(For the purpose of temporary gate pass to enter as Contract Worker / Driver in IOCL, Guwahati Refinery)', 39, 7.6, bold, false);

  // Forwarding note
  const fwdNote =
    'Note: This form duly filled in all respects along with recent coloured passport-size photographs and copy of valid Govt. ID shall be forwarded to the concerned Police Authorities by the IOCL Engineer In Charge / HR Official / CISF, as applicable, for verification of Character and Antecedents.';
  const fwdLines = wrapLines(fwdNote, ital, 7.0, hdrW - 12, 4);
  fwdLines.forEach((ln, idx) => {
    page1.drawText(ln, { x: M + 6, y: y - 53 - idx * 8.6, size: 7.0, font: ital, color: SUB_INK });
  });

  page1.drawLine({ start: { x: M, y: y - 87 }, end: { x: M + hdrW, y: y - 87 }, thickness: 0.5, color: LINE_CLR });
  page1.drawText(
    pdfSafe(`Ref: ${applicationCode} (v${versionNumber})  |  Worker ID: ${workerStaffCode || ''}  |  Date: ${formatDdMmYyyy(data.application_date)}`),
    { x: M + 6, y: y - 97, size: 7.2, font: reg, color: SUB_INK }
  );

  // Top-right Passport Photograph Box
  const px = M + hdrW + 6;
  const pyBot = y - photoH;
  page1.drawRectangle({
    x: px,
    y: pyBot,
    width: photoW,
    height: photoH,
    color: WHITE,
    borderColor: INK,
    borderWidth: 0.9,
  });

  let embeddedPhoto = false;
  if (photoBuffer && photoBuffer.length > 0) {
    try {
      const isPng =
        (photoMimeType || '').includes('png') ||
        (photoBuffer.length >= 8 && photoBuffer[0] === 0x89 && photoBuffer[1] === 0x50);
      const isJpg =
        (photoMimeType || '').includes('jpeg') ||
        (photoMimeType || '').includes('jpg') ||
        (photoBuffer.length >= 3 && photoBuffer[0] === 0xff && photoBuffer[1] === 0xd8);
      if (isPng || isJpg) {
        const img = isPng ? await pdfDoc.embedPng(photoBuffer) : await pdfDoc.embedJpg(photoBuffer);
        const pad = 2.5;
        const scale = Math.min((photoW - pad * 2) / img.width, (photoH - pad * 2) / img.height);
        const dw = img.width * scale;
        const dh = img.height * scale;
        page1.drawImage(img, {
          x: px + (photoW - dw) / 2,
          y: pyBot + (photoH - dh) / 2,
          width: dw,
          height: dh,
        });
        embeddedPhoto = true;
      }
    } catch {
      embeddedPhoto = false;
    }
  }
  if (!embeddedPhoto) {
    const pLines = ['Affix recent', 'coloured', 'passport-size', 'photograph', '(duly attested', 'by Contractor)'];
    pLines.forEach((ln, idx) => {
      const tw = bold.widthOfTextAtSize(ln, 6.8);
      page1.drawText(ln, { x: px + (photoW - tw) / 2, y: y - 22 - idx * 10.5, size: 6.8, font: bold, color: SUB_INK });
    });
  }

  y -= photoH + 5;

  // Section Banner: DETAILS OF CONTRACTOR / CONTRACT WORKER / DRIVERS
  drawCell(c1, M, y, CW, 16, {
    fill: LIGHT_GRAY,
    text: 'DETAILS OF CONTRACTOR / CONTRACT WORKER / DRIVERS',
    boldText: true,
    size: 8.5,
    align: 'center',
    padTop: 3.5,
  });
  y -= 16;

  // Particular 1: Name in Full
  drawParticularRow(c1, M, y, CW, 19, '1.', 'Name in Full (in BLOCK LETTERS)', (data.full_name || '').toUpperCase(), {
    valueBold: true,
    valueSize: 8.6,
  });
  y -= 19;

  // Particular 2: Father's Name
  drawParticularRow(c1, M, y, CW, 19, '2.', "Father's Name", (data.father_name || '').toUpperCase(), {
    valueSize: 8.4,
  });
  y -= 19;

  // Particulars 3, 4, 5 on one structured row (exact numbering 3., 4., 5.)
  const r345H = 22;
  const w3 = Math.floor(CW * 0.38);
  const w4 = Math.floor(CW * 0.24);
  const w5 = CW - w3 - w4;
  const derivedAge = pdfSafe(data.age) || calculateAgeFromDob(data.date_of_birth);
  drawLabeledCell(c1, M, y, w3, r345H, '3. DOB (dd/mm/yy)', formatDdMmYy(data.date_of_birth), { inline: true, valueBold: true });
  drawLabeledCell(c1, M + w3, y, w4, r345H, '4. Age', derivedAge ? `${derivedAge} Years` : '', { inline: true });
  drawLabeledCell(c1, M + w3 + w4, y, w5, r345H, '5. Blood Group', data.blood_group, { inline: true, valueBold: true });
  y -= r345H;

  // Particular 6: Identification Mark
  drawParticularRow(c1, M, y, CW, 19, '6.', 'Identification Mark', data.identification_mark);
  y -= 19;

  // Particular 7: Present Address (A) & Past Address (B) side-by-side with ALL 7 original fields each
  const slW = 22;
  const addrSubW = CW - slW;
  const colA = Math.floor(addrSubW / 2);
  const colB = addrSubW - colA;
  const p7HdrH = 30;
  const p7RowH = 16;
  const p7Rows: Array<{ label: string; aVal: string; bVal: string }> = [
    {
      label: 'Village/Town',
      aVal: data.village_town || data.present_address,
      bVal: data.past_village_town || data.past_address,
    },
    { label: 'Post Office', aVal: data.post_office, bVal: data.past_post_office },
    { label: 'Police Station', aVal: data.police_station, bVal: data.past_police_station },
    { label: 'District', aVal: data.district, bVal: data.past_district },
    { label: 'Pin Code', aVal: data.pin_code, bVal: data.past_pin_code },
    { label: 'State', aVal: data.state, bVal: data.past_state },
    { label: 'Mobile No.', aVal: data.mobile_number, bVal: data.past_mobile_number },
  ];
  const p7TotalH = p7HdrH + p7RowH * p7Rows.length;

  drawCell(c1, M, y, slW, p7TotalH, { text: '7.', boldText: true, size: 8.0, align: 'center', padTop: 5 });

  // 7(A) header cell with <5 years stay instruction
  page1.drawRectangle({ x: M + slW, y: y - p7HdrH, width: colA, height: p7HdrH, color: LIGHT_GRAY, borderColor: LINE_CLR, borderWidth: 0.65 });
  page1.drawText(
    pdfSafe(`(A) Present Address  |  Period of Stay: ${data.present_period_of_stay || '____________'}`),
    { x: M + slW + 3.5, y: y - 10, size: 7.4, font: bold, color: INK }
  );
  const p7NoteLines = wrapLines(
    '(If period of stay at present address is less than 5 years, give previous address(es) in (B) & Particular 12)',
    ital,
    6.3,
    colA - 7,
    2
  );
  p7NoteLines.forEach((ln, i) => {
    page1.drawText(ln, { x: M + slW + 3.5, y: y - 19 - i * 7.2, size: 6.3, font: ital, color: SUB_INK });
  });

  // 7(B) header cell
  page1.drawRectangle({ x: M + slW + colA, y: y - p7HdrH, width: colB, height: p7HdrH, color: LIGHT_GRAY, borderColor: LINE_CLR, borderWidth: 0.65 });
  page1.drawText(
    pdfSafe(`(B) Past Address  |  Period: ${data.past_period_of_stay || '________________'}`),
    { x: M + slW + colA + 3.5, y: y - 11, size: 7.4, font: bold, color: INK }
  );
  if (data.past_address && data.past_village_town) {
    const addrPreview = wrapLines(`Past House/Street: ${data.past_address}`, reg, 6.4, colB - 7, 2);
    addrPreview.forEach((ln, i) => {
      page1.drawText(ln, { x: M + slW + colA + 3.5, y: y - 19.5 - i * 7.2, size: 6.4, font: reg, color: SUB_INK });
    });
  }

  let r7y = y - p7HdrH;
  const lblSubW = 72;
  for (const r of p7Rows) {
    drawCell(c1, M + slW, r7y, lblSubW, p7RowH, { text: r.label, boldText: true, size: 7.3, padTop: 3.5 });
    drawCell(c1, M + slW + lblSubW, r7y, colA - lblSubW, p7RowH, {
      text: r.aVal,
      boldText: r.label === 'Mobile No.',
      size: 7.8,
      padTop: 3.5,
    });
    drawCell(c1, M + slW + colA, r7y, lblSubW, p7RowH, { text: r.label, boldText: true, size: 7.3, padTop: 3.5 });
    drawCell(c1, M + slW + colA + lblSubW, r7y, colB - lblSubW, p7RowH, {
      text: r.bVal,
      size: 7.8,
      padTop: 3.5,
    });
    r7y -= p7RowH;
  }
  y -= p7TotalH;

  // Particular 8: Aadhar No. or Govt.-approved ID (with original note if Aadhaar unavailable)
  const idDisplay = data.aadhaar_number
    ? `Aadhaar: ${data.aadhaar_number}${data.other_govt_id_number ? `  |  ${data.id_proof_type || 'Govt ID'}: ${data.other_govt_id_number}` : ''}`
    : data.other_govt_id_number
    ? `${data.id_proof_type || 'Govt ID'}: ${data.other_govt_id_number}`
    : '';
  drawParticularRow(
    c1,
    M,
    y,
    CW,
    27,
    '8.',
    'Aadhar No. or any Government-approved ID',
    idDisplay,
    {
      valueBold: true,
      subNote: '(If Aadhar is not available, attach copy of Voter ID / Driving Licence / Passport / Govt. ID)',
    }
  );
  y -= 27;

  // Particular 9: PAN No.
  drawParticularRow(c1, M, y, CW, 18, '9.', 'PAN No.', (data.pan_number || '').toUpperCase(), { valueBold: true });
  y -= 18;

  // Particular 10: Permanent Address (exact fields: Village/Town, Post Office, Police Station, District & Pin Code, State, Place of Birth)
  const p10H1 = 14;
  const p10RowH = 24;
  const p10Total = p10H1 + p10RowH * 2;
  drawCell(c1, M, y, slW, p10Total, { text: '10.', boldText: true, size: 8.0, align: 'center', padTop: 4 });
  drawCell(c1, M + slW, y, addrSubW, p10H1, {
    fill: LIGHT_GRAY,
    text: 'Permanent Address & Place of Birth',
    boldText: true,
    size: 7.5,
    padTop: 2.5,
  });
  const p10c1 = Math.floor(addrSubW / 3);
  const p10c2 = Math.floor(addrSubW / 3);
  const p10c3 = addrSubW - p10c1 - p10c2;
  const py1 = y - p10H1;
  drawLabeledCell(c1, M + slW, py1, p10c1, p10RowH, 'Village/Town', data.perm_village_town || data.permanent_address);
  drawLabeledCell(c1, M + slW + p10c1, py1, p10c2, p10RowH, 'Post Office', data.perm_post_office);
  drawLabeledCell(c1, M + slW + p10c1 + p10c2, py1, p10c3, p10RowH, 'Police Station', data.perm_police_station);
  const py2 = py1 - p10RowH;
  drawLabeledCell(c1, M + slW, py2, p10c1, p10RowH, 'District and Pin Code', data.perm_district_pin);
  drawLabeledCell(c1, M + slW + p10c1, py2, p10c2, p10RowH, 'State', data.perm_state);
  drawLabeledCell(c1, M + slW + p10c1 + p10c2, py2, p10c3, p10RowH, 'Place of Birth', data.place_of_birth);
  y -= p10Total;

  // Particular 11: Previous employment as contract workman
  drawParticularRow(
    c1,
    M,
    y,
    CW,
    24,
    '11.',
    'Previous employment as contract workman (Contractor / Establishment & Duration)',
    data.previous_contract_employment,
    { labelSize: 7.3, valueSize: 7.8 }
  );
  y -= 24;

  // Particular 12: Places where the worker resided during the last five years
  const p12Hdr = 14;
  const p12Sub = 13;
  const p12Row = 15.5;
  const resList: ResidenceHistoryEntry[] = [
    data.residence_history?.[0] || { from_date: '', to_date: '', address: '', police_station_district: '' },
    data.residence_history?.[1] || { from_date: '', to_date: '', address: '', police_station_district: '' },
    data.residence_history?.[2] || { from_date: '', to_date: '', address: '', police_station_district: '' },
  ];
  const p12Total = p12Hdr + p12Sub + p12Row * 3;
  drawCell(c1, M, y, slW, p12Total, { text: '12.', boldText: true, size: 8.0, align: 'center', padTop: 4 });
  drawCell(c1, M + slW, y, addrSubW, p12Hdr, {
    fill: LIGHT_GRAY,
    text: 'Places where the worker resided during the last five (5) years',
    boldText: true,
    size: 7.4,
    padTop: 2.5,
  });
  const cFrom = 62;
  const cTo = 62;
  const cAddr = 250;
  const cPs = addrSubW - cFrom - cTo - cAddr;
  let r12y = y - p12Hdr;
  drawCell(c1, M + slW, r12y, cFrom, p12Sub, { fill: LIGHT_GRAY, text: 'From', boldText: true, size: 7.0, align: 'center', padTop: 2.5 });
  drawCell(c1, M + slW + cFrom, r12y, cTo, p12Sub, { fill: LIGHT_GRAY, text: 'To', boldText: true, size: 7.0, align: 'center', padTop: 2.5 });
  drawCell(c1, M + slW + cFrom + cTo, r12y, cAddr, p12Sub, { fill: LIGHT_GRAY, text: 'Residential Address', boldText: true, size: 7.0, padTop: 2.5 });
  drawCell(c1, M + slW + cFrom + cTo + cAddr, r12y, cPs, p12Sub, { fill: LIGHT_GRAY, text: 'Police Station & District', boldText: true, size: 7.0, padTop: 2.5 });
  r12y -= p12Sub;
  for (const row of resList) {
    drawCell(c1, M + slW, r12y, cFrom, p12Row, { text: formatDdMmYyyy(row.from_date), size: 7.3, align: 'center', padTop: 3 });
    drawCell(c1, M + slW + cFrom, r12y, cTo, p12Row, { text: formatDdMmYyyy(row.to_date), size: 7.3, align: 'center', padTop: 3 });
    drawCell(c1, M + slW + cFrom + cTo, r12y, cAddr, p12Row, { text: row.address, size: 7.3, padTop: 3 });
    drawCell(c1, M + slW + cFrom + cTo + cAddr, r12y, cPs, p12Row, { text: row.police_station_district, size: 7.3, padTop: 3 });
    r12y -= p12Row;
  }
  y -= p12Total;

  // Particular 13: Whether ever arrested, prosecuted, detained, fined or convicted
  const p13Val =
    data.arrest_prosecution_flag === 'Yes'
      ? `YES - Details: ${data.arrest_prosecution_details || '(Specify details)'}`
      : data.arrest_prosecution_flag === 'No'
      ? 'NO'
      : '';
  drawParticularRow(
    c1,
    M,
    y,
    CW,
    30,
    '13.',
    'Whether ever arrested, prosecuted, kept under detention, fined by a court of law or convicted by any court (provide details where applicable)',
    p13Val,
    { labelW: 270, labelSize: 7.1, valueBold: data.arrest_prosecution_flag === 'Yes', valueSize: 7.9 }
  );
  y -= 30;

  // Particular 14: Two References (side-by-side Reference 1 & Reference 2)
  const p14Hdr = 14;
  const p14Body = 38;
  const p14Total = p14Hdr + p14Body;
  drawCell(c1, M, y, slW, p14Total, { text: '14.', boldText: true, size: 8.0, align: 'center', padTop: 4 });
  drawCell(c1, M + slW, y, colA, p14Hdr, {
    fill: LIGHT_GRAY,
    text: 'Reference 1 (Name, Address & Contact / Mobile No.)',
    boldText: true,
    size: 7.2,
    padTop: 2.5,
  });
  drawCell(c1, M + slW + colA, y, colB, p14Hdr, {
    fill: LIGHT_GRAY,
    text: 'Reference 2 (Name, Address & Contact / Mobile No.)',
    boldText: true,
    size: 7.2,
    padTop: 2.5,
  });
  const ref0 = data.references?.[0] || { name: '', address: '', mobile: '' };
  const ref1 = data.references?.[1] || { name: '', address: '', mobile: '' };
  const refText = (r: ReferencePerson) =>
    [r.name ? `Name: ${r.name}` : '', r.address ? `Addr: ${r.address}` : '', r.mobile ? `Mob: ${r.mobile}` : '']
      .filter(Boolean)
      .join(' | ');
  drawCell(c1, M + slW, y - p14Hdr, colA, p14Body, { text: refText(ref0), size: 7.5, padTop: 3 });
  drawCell(c1, M + slW + colA, y - p14Hdr, colB, p14Body, { text: refText(ref1), size: 7.5, padTop: 3 });
  y -= p14Total;

  // Particulars 15 & 16 (side-by-side crisp numbered cells)
  const r1516H = 22;
  const halfCW = Math.floor(CW / 2);
  drawLabeledCell(c1, M, y, halfCW, r1516H, '15. Universal Account Number (UAN No.)', data.uan_number, {
    inline: true,
    valueBold: true,
  });
  drawLabeledCell(c1, M + halfCW, y, CW - halfCW, r1516H, '16. PF No. of last employment', data.previous_pf_number, {
    inline: true,
  });
  y -= r1516H;

  // Particular 17: Details of Bank and A/C No.
  const bankFull = [
    data.bank_name ? `Bank: ${data.bank_name}` : '',
    data.bank_branch ? `Branch: ${data.bank_branch}` : '',
    data.bank_account_number ? `A/C No.: ${data.bank_account_number}` : '',
    data.bank_ifsc ? `IFSC: ${data.bank_ifsc.toUpperCase()}` : '',
  ]
    .filter(Boolean)
    .join(' | ');
  drawParticularRow(c1, M, y, CW, 24, '17.', 'Details of Bank and A/C No.', bankFull, { valueSize: 7.8 });
  y -= 24;

  // Particular 18: Previous pass reference, if any
  drawParticularRow(c1, M, y, CW, 19, '18.', 'Previous pass reference, if any', data.previous_pass_reference);
  y -= 19;

  // Particular 19: For TT Crew — a), b), c)
  const p19Hdr = 14;
  const p19Row = 24;
  const p19Total = p19Hdr + p19Row;
  drawCell(c1, M, y, slW, p19Total, { text: '19.', boldText: true, size: 8.0, align: 'center', padTop: 4 });
  drawCell(c1, M + slW, y, addrSubW, p19Hdr, {
    fill: LIGHT_GRAY,
    text: 'For TT Crew (if applicable)',
    boldText: true,
    size: 7.5,
    padTop: 2.5,
  });
  const ttA = Math.floor(addrSubW * 0.38);
  const ttB = Math.floor(addrSubW * 0.34);
  const ttC = addrSubW - ttA - ttB;
  const dlCombined = [
    data.tt_driving_licence_no,
    data.tt_dl_validity ? `(Valid upto: ${formatDdMmYyyy(data.tt_dl_validity)})` : '',
  ]
    .filter(Boolean)
    .join(' ');
  drawLabeledCell(c1, M + slW, y - p19Hdr, ttA, p19Row, 'a) Driving License No. & Validity', dlCombined);
  drawLabeledCell(c1, M + slW + ttA, y - p19Hdr, ttB, p19Row, 'b) Issuing Authority', data.tt_issuing_authority);
  drawLabeledCell(c1, M + slW + ttA + ttB, y - p19Hdr, ttC, p19Row, 'c) Operating Vehicle Registration No.', (data.tt_vehicle_reg_no || '').toUpperCase());
  y -= p19Total;

  // Page 1 Footer
  page1.drawText(
    pdfSafe(`Page 1 of 2  |  IOCL, Guwahati Refinery — Character & Antecedent Verification Form  |  Ref: ${applicationCode} (v${versionNumber})`),
    { x: M + 2, y: M + 2, size: 6.9, font: ital, color: SUB_INK }
  );

  // =========================================================================
  // PAGE 2 — PARTICULARS 20–22, SPECIAL SECURITY GUIDANCE & 7 SIGNATURE BLOCKS
  // =========================================================================
  const page2 = pdfDoc.addPage([A4_W, A4_H]);
  const c2: Ctx = { page: page2, reg, bold, ital };

  page2.drawRectangle({
    x: M - 4,
    y: M - 4,
    width: CW + 8,
    height: A4_H - (M - 4) * 2,
    borderColor: INK,
    borderWidth: 1.0,
  });

  let y2 = A4_H - M;

  // Particular 20: For Security Guards
  const p20Hdr = 15;
  const p20Row = 25;
  const p20Total = p20Hdr + p20Row;
  drawCell(c2, M, y2, slW, p20Total, { text: '20.', boldText: true, size: 8.0, align: 'center', padTop: 4 });
  drawCell(c2, M + slW, y2, addrSubW, p20Hdr, {
    fill: LIGHT_GRAY,
    text: 'For Security Guards (if applicable)',
    boldText: true,
    size: 7.7,
    padTop: 3,
  });
  const sgW1 = Math.floor(addrSubW * 0.38);
  const sgW2 = addrSubW - sgW1;
  drawLabeledCell(c2, M + slW, y2 - p20Hdr, sgW1, p20Row, 'ESM (Ex-Service Men) / Non-ESM', data.sg_esm_status, {
    valueBold: true,
  });
  drawLabeledCell(
    c2,
    M + slW + sgW1,
    y2 - p20Hdr,
    sgW2,
    p20Row,
    'Security Guards Conduct & Discharge Book Reference No. (in case of ESM)',
    [data.sg_service_book_ref, data.sg_rank_unit ? `(${data.sg_rank_unit})` : ''].filter(Boolean).join(' ')
  );
  y2 -= p20Total + 4;

  // Particular 21: Declaration & Signature of the worker with date
  const p21H = 82;
  drawCell(c2, M, y2, slW, p21H, { text: '21.', boldText: true, size: 8.0, align: 'center', padTop: 4 });
  page2.drawRectangle({ x: M + slW, y: y2 - p21H, width: addrSubW, height: p21H, borderColor: LINE_CLR, borderWidth: 0.65 });
  page2.drawText('Declaration:', { x: M + slW + 4, y: y2 - 11, size: 8.2, font: bold, color: INK });

  const workerDecl =
    'I hereby declare that the particulars furnished above by me are true and correct to the best of my knowledge and belief and nothing material has been concealed therefrom. I undertake full responsibility for my good conduct, discipline, and compliance with all safety and security rules inside IOCL, Guwahati Refinery work/site premises. In the event of any information being found false or incorrect, my Gate Pass shall be liable to immediate cancellation and appropriate legal/disciplinary action.';
  const wdLines = wrapLines(workerDecl, reg, 7.6, addrSubW - 10, 5);
  wdLines.forEach((ln, i) => {
    page2.drawText(ln, { x: M + slW + 4, y: y2 - 21.5 - i * 9.3, size: 7.6, font: reg, color: INK });
  });

  const wSigY = y2 - p21H + 9;
  page2.drawText(
    pdfSafe(`Place: ${data.declaration_place || '______________'}   |   Date: ${formatDdMmYyyy(data.declaration_date) || '______________'}`),
    { x: M + slW + 6, y: wSigY, size: 7.8, font: bold, color: INK }
  );
  const wSigLineX = M + CW - 195;
  page2.drawLine({ start: { x: wSigLineX, y: wSigY + 11 }, end: { x: M + CW - 8, y: wSigY + 11 }, thickness: 0.6, color: INK });
  page2.drawText('Signature of the worker with date', { x: wSigLineX + 18, y: wSigY, size: 7.6, font: bold, color: INK });
  y2 -= p21H + 4;

  // Particular 22: Details of Contractor Engaging the Above Person as Contract Worker (a to k)
  const p22Hdr = 16;
  drawCell(c2, M, y2, slW, p22Hdr, { fill: LIGHT_GRAY, text: '22.', boldText: true, size: 8.0, align: 'center', padTop: 3.5 });
  drawCell(c2, M + slW, y2, addrSubW, p22Hdr, {
    fill: LIGHT_GRAY,
    text: 'Details of Contractor Engaging the Above Person as Contract Worker',
    boldText: true,
    size: 8.0,
    padTop: 3.5,
  });
  y2 -= p22Hdr;

  const half22 = Math.floor(CW / 2);
  // a) Name of Contractor | b) Father's Name
  drawLabeledCell(c2, M, y2, half22, 21, 'a) Name of Contractor', data.contractor_name, { inline: true, valueBold: true });
  drawLabeledCell(c2, M + half22, y2, CW - half22, 21, "b) Father's Name", data.contractor_father_name, { inline: true });
  y2 -= 21;

  // c) Mobile No. | d) Full address of the contractor
  const cMobW = Math.floor(CW * 0.33);
  drawLabeledCell(c2, M, y2, cMobW, 28, 'c) Mobile No.', data.contractor_mobile, { valueBold: true });
  drawLabeledCell(c2, M + cMobW, y2, CW - cMobW, 28, 'd) Full address of the contractor', data.contractor_address);
  y2 -= 28;

  // e) PAN No. | f) Aadhar No.
  drawLabeledCell(c2, M, y2, half22, 19, 'e) PAN No.', (data.contractor_pan || '').toUpperCase(), { inline: true, valueBold: true });
  drawLabeledCell(c2, M + half22, y2, CW - half22, 19, 'f) Aadhar No.', data.contractor_aadhaar, { inline: true, valueBold: true });
  y2 -= 19;

  // g) Work order no. & Date | i) Date of completion of work order -> keep strict g), h), i), j), k) order!
  const woAndDate = [data.work_order_number, data.work_order_date ? `Dt. ${formatDdMmYyyy(data.work_order_date)}` : '']
    .filter(Boolean)
    .join('  ');
  drawLabeledCell(c2, M, y2, CW, 19, 'g) Work order no. & Date', woAndDate, { inline: true, valueBold: true });
  y2 -= 19;

  // h) Name of work
  const workWithLoc = [data.name_of_work, data.location_name ? `(Location: ${data.location_name})` : '']
    .filter(Boolean)
    .join(' ');
  drawLabeledCell(c2, M, y2, CW, 24, 'h) Name of work', workWithLoc, { inline: true });
  y2 -= 24;

  // i) Date of completion of work order | j) P.F. Code | k) ESI Code
  const wi = Math.floor(CW * 0.36);
  const wj = Math.floor(CW * 0.32);
  const wk = CW - wi - wj;
  drawLabeledCell(c2, M, y2, wi, 24, 'i) Date of completion of work order', formatDdMmYyyy(data.work_order_completion_date), { valueBold: true });
  drawLabeledCell(c2, M + wi, y2, wj, 24, 'j) P.F. Code', data.contractor_pf_code, { valueBold: true });
  drawLabeledCell(c2, M + wi + wj, y2, wk, 24, 'k) ESI Code', data.contractor_esi_code, { valueBold: true });
  y2 -= 24 + 4;

  // Contractor Certification Paragraph (below Particular 22)
  const certH = 42;
  page2.drawRectangle({ x: M, y: y2 - certH, width: CW, height: certH, borderColor: LINE_CLR, borderWidth: 0.65 });
  const certText =
    'Contractor Certification: Certified that the above-named person is engaged by me/our firm as a contract worker/driver against the above Work Order and that the particulars furnished above and the affixed photograph have been verified from original documents. I/We take full responsibility for his/her good conduct, character, statutory compliance, and strict observance of all safety & security rules inside IOCL, Guwahati Refinery premises.';
  const certLines = wrapLines(certText, reg, 7.4, CW - 10, 4);
  certLines.forEach((ln, i) => {
    page2.drawText(ln, { x: M + 5, y: y2 - 10.5 - i * 9.0, size: 7.4, font: reg, color: INK });
  });
  y2 -= certH + 4;

  // Note: Special Security Guidance section with all bullet points
  const guideH = 112;
  page2.drawRectangle({ x: M, y: y2 - guideH, width: CW, height: guideH, borderColor: LINE_CLR, borderWidth: 0.7 });
  page2.drawRectangle({ x: M, y: y2 - 14, width: CW, height: 14, color: LIGHT_GRAY, borderColor: LINE_CLR, borderWidth: 0.65 });
  page2.drawText('Note: Special Security Guidance', { x: M + 5, y: y2 - 10.5, size: 7.9, font: bold, color: INK });

  const guidanceBullets = [
    '1. Temporary Gate Pass is strictly non-transferable and valid only for the authorized Work Order, site area, and shift timings.',
    '2. The Gate Pass must be prominently displayed on the person at all times while inside IOCL, Guwahati Refinery premises and produced on demand by CISF / IOCL Security.',
    '3. Carrying of matchboxes, lighters, mobile phones/cameras (without permission), arms, explosives, or intoxicants inside refinery battery areas is strictly prohibited.',
    '4. Entry is subject to mandatory Safety Briefing Card verification, physical frisking at gates, and satisfactory Character & Antecedent / Police verification.',
    '5. The Contractor must immediately surrender the Gate Pass to CISF Pass Section upon completion of work, expiry of validity, or termination/exit of the worker.',
    '6. Loss of Gate Pass must be reported immediately to Police, EIC/SIC, HR (Security), and CISF Pass Section; contractor shall be held accountable for any misuse.',
  ];
  let gy = y2 - 22;
  for (const b of guidanceBullets) {
    const bLines = wrapLines(b, reg, 6.8, CW - 12, 2);
    for (const ln of bLines) {
      if (gy < y2 - guideH + 3) break;
      page2.drawText(ln, { x: M + 6, y: gy, size: 6.8, font: reg, color: INK });
      gy -= 8.1;
    }
  }
  y2 -= guideH + 4;

  // Final Declaration / Undertaking Paragraph
  const undH = 44;
  page2.drawRectangle({ x: M, y: y2 - undH, width: CW, height: undH, borderColor: LINE_CLR, borderWidth: 0.65 });
  const finalUnd =
    'Undertaking: I/We hereby undertake that the temporary gate pass issued on the basis of this form shall be used strictly for bonafide contract work, subject to physical verification of the worker, counter-signature by EIC/SIC & HOD/Principal Employer, compliance with IOCL safety/security & CISF regulations, and timely surrender of the pass upon completion or disengagement.';
  const fuLines = wrapLines(finalUnd, reg, 7.3, CW - 10, 4);
  fuLines.forEach((ln, i) => {
    page2.drawText(ln, { x: M + 5, y: y2 - 10.5 - i * 8.9, size: 7.3, font: reg, color: INK });
  });
  y2 -= undH + 4;

  // Bottom Signature & Verification Layout (EXACT 7 Designated Sections)
  const availSigH = Math.max(210, y2 - (M + 14));
  const rowAH = Math.floor(availSigH * 0.30);
  const rowBH = Math.floor(availSigH * 0.35);
  const rowCH = availSigH - rowAH - rowBH;

  // Row A: 1. Signature of Contractor with Seal & Date | 2. PAN Number | 3. Aadhar Number
  const wSig1 = Math.floor(CW * 0.48);
  const wPan2 = Math.floor(CW * 0.25);
  const wAad3 = CW - wSig1 - wPan2;

  page2.drawRectangle({ x: M, y: y2 - rowAH, width: wSig1, height: rowAH, borderColor: LINE_CLR, borderWidth: 0.7 });
  page2.drawText('1. Signature of the contractor with Seal & Date', { x: M + 4, y: y2 - 11, size: 7.5, font: bold, color: INK });
  page2.drawText(pdfSafe(`Date: ${formatDdMmYyyy(data.application_date) || '____________'}`), {
    x: M + 4,
    y: y2 - rowAH + 6,
    size: 7.3,
    font: reg,
    color: SUB_INK,
  });
  page2.drawText('(Contractor Seal & Signature)', {
    x: M + wSig1 - 105,
    y: y2 - rowAH + 6,
    size: 7.0,
    font: ital,
    color: SUB_INK,
  });

  drawLabeledCell(c2, M + wSig1, y2, wPan2, rowAH, '2. PAN Number', (data.contractor_pan || '').toUpperCase(), {
    valueBold: true,
    valueSize: 8.5,
  });
  drawLabeledCell(c2, M + wSig1 + wPan2, y2, wAad3, rowAH, '3. Aadhar Number', data.contractor_aadhaar, {
    valueBold: true,
    valueSize: 8.5,
  });
  y2 -= rowAH;

  // Row B: 4. Signature with Stamp & Date of EIC/SIC | 5. Signature with Stamp & Date of HOD/Principal Employer
  const drawOfficialBox = (x: number, topY: number, w: number, h: number, title: string, midNote: string, foot: string) => {
    const botY = topY - h;
    page2.drawRectangle({ x, y: botY, width: w, height: h, borderColor: LINE_CLR, borderWidth: 0.7 });
    page2.drawRectangle({ x, y: topY - 15, width: w, height: 15, color: LIGHT_GRAY, borderColor: LINE_CLR, borderWidth: 0.65 });
    const tLines = wrapLines(title, bold, 7.3, w - 8, 1);
    if (tLines[0]) {
      page2.drawText(tLines[0], { x: x + 4, y: topY - 11, size: 7.3, font: bold, color: INK });
    }
    const mLines = wrapLines(midNote, reg, 6.9, w - 8, 2);
    mLines.forEach((ln, i) => {
      page2.drawText(ln, { x: x + 4, y: topY - 25 - i * 8.5, size: 6.9, font: reg, color: SUB_INK });
    });
    page2.drawLine({ start: { x: x + 8, y: botY + 15 }, end: { x: x + w - 8, y: botY + 15 }, thickness: 0.5, color: LINE_CLR });
    page2.drawText(pdfSafe(foot), { x: x + 8, y: botY + 5, size: 6.7, font: bold, color: SUB_INK });
  };

  drawOfficialBox(
    M,
    y2,
    halfCW,
    rowBH,
    '4. Signature with Stamp & Date of EIC/SIC',
    'Recommended for issuance of Temporary Gate Pass for the specified Work Order & validity.',
    'Signature, Name, Designation, Stamp & Date'
  );
  drawOfficialBox(
    M + halfCW,
    y2,
    CW - halfCW,
    rowBH,
    '5. Signature with Stamp & Date of HOD/Principal Employer',
    'Forwarded / Approved for HR Security & CISF Pass Section processing.',
    'Signature, Name, Designation, Stamp & Date'
  );
  y2 -= rowBH;

  // Row C: 6. HR Dept. (Security) | 7. Safety Briefing Card Verification / CISF (Pass Section)
  drawOfficialBox(
    M,
    y2,
    halfCW,
    rowCH,
    '6. Gate Pass as recommended by EIC/SIC may be issued',
    'HR Dept. (Security) (Stamp) — Statutory compliance & antecedent record checked.',
    'HR Dept. (Security) Signature, Stamp & Date'
  );
  drawOfficialBox(
    M + halfCW,
    y2,
    CW - halfCW,
    rowCH,
    '7. Safety Briefing Card Verification / CISF (Pass Section)',
    'Safety Card No.: ____________  Pass No.: ____________  Valid Upto: __________',
    'CISF (Pass Section) Signature, Official Stamp & Date'
  );

  // Page 2 Footer
  page2.drawText(
    pdfSafe(
      `Page 2 of 2  |  Ref: ${applicationCode} (v${versionNumber})  |  Application form only — NOT officially approved or police-verified until signed & stamped by competent authorities.`
    ),
    { x: M + 2, y: M + 2, size: 6.6, font: ital, color: SUB_INK }
  );

  const bytes = await pdfDoc.save();
  return Buffer.from(bytes);
}
