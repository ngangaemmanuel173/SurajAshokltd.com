import * as XLSX from 'xlsx';

/* ------------------------------------------------------------------ */
/* Export a cost-report table as Excel or PDF.                         */
/* Both files carry the company name and logo-free header rows (Excel) */
/* or the Suraj Ashok Limited name + logo (PDF).                       */
/* ------------------------------------------------------------------ */

export const COMPANY_NAME = 'Suraj Ashok Limited';

export interface ExportTable {
  /** file name without extension */
  fileName: string;
  /** e.g. "Truck Profit Summary" */
  title: string;
  /** lines under the title, e.g. ["CSL", "Nov 2026"] */
  subtitleLines: string[];
  headers: string[];
  /** rows: text for the first columns, numbers for money columns */
  body: (string | number)[][];
  total?: (string | number)[];
  /** index of the first money column (everything from here is a number) */
  firstNumCol: number;
  /** index of the profit column (negative values are shown in red in the PDF) */
  profitCol?: number;
  /** extra lines printed under the table */
  notes?: string[];
  /** columns that need decimals (e.g. tons): column index -> number of decimals. Others show whole numbers. */
  decimalCols?: Record<number, number>;
}

const generatedOn = () => new Date().toLocaleString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const fmt = (n: number, decimals = 0) => (decimals > 0 ? n.toLocaleString('en-KE', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) : Math.round(n).toLocaleString('en-KE'));

/* ------------------------------ Excel ------------------------------ */
export function exportExcel(t: ExportTable): void {
  const aoa: (string | number)[][] = [
    [COMPANY_NAME],
    [t.title],
    ...t.subtitleLines.map(l => [l]),
    [`Amounts in KES · Generated ${generatedOn()}`],
    [],
    t.headers,
    ...t.body,
  ];
  if (t.total) aoa.push(t.total);
  if (t.notes?.length) { aoa.push([]); t.notes.forEach(n => aoa.push([n])); }

  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const headerRow = 3 + t.subtitleLines.length + 1; // 0-based index of the header row
  ws['!cols'] = t.headers.map((h, i) => ({ wch: i < t.firstNumCol ? 14 : Math.max(12, h.length + 2) }));
  // money columns shown with thousands separators
  const first = headerRow + 1, last = headerRow + t.body.length + (t.total ? 1 : 0);
  for (let r = first; r <= last; r++) {
    for (let c = t.firstNumCol; c < t.headers.length; c++) {
      const cell = ws[XLSX.utils.encode_cell({ r, c })];
      if (cell && typeof cell.v === 'number') { const dp = t.decimalCols?.[c] ?? 0; cell.z = dp > 0 ? `#,##0.${'0'.repeat(dp)}` : '#,##0'; }
    }
  }
  ws['!merges'] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: Math.max(3, t.headers.length - 1) } }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Report');
  XLSX.writeFile(wb, `${t.fileName}.xlsx`);
}

/* ------------------------------- PDF ------------------------------- */
let jsPdfPromise: Promise<any> | null = null;
function loadJsPDF(): Promise<any> {
  if ((window as any).jspdf?.jsPDF) return Promise.resolve((window as any).jspdf.jsPDF);
  if (jsPdfPromise) return jsPdfPromise;
  jsPdfPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
    s.onload = () => resolve((window as any).jspdf.jsPDF);
    s.onerror = () => { jsPdfPromise = null; reject(new Error('Failed to load the PDF library (check the internet connection)')); };
    document.head.appendChild(s);
  });
  return jsPdfPromise;
}

async function loadLogo(): Promise<{ data: string; w: number; h: number } | null> {
  try {
    const res = await fetch('/sal-logo.jpeg');
    if (!res.ok) return null;
    const blob = await res.blob();
    const data: string = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result)); r.onerror = no; r.readAsDataURL(blob); });
    const dim: { w: number; h: number } = await new Promise((ok, no) => { const im = new Image(); im.onload = () => ok({ w: im.naturalWidth, h: im.naturalHeight }); im.onerror = no; im.src = data; });
    return { data, ...dim };
  } catch { return null; }
}

export async function exportPdf(t: ExportTable): Promise<void> {
  const [jsPDF, logo] = await Promise.all([loadJsPDF(), loadLogo()]);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
  const PW = doc.internal.pageSize.getWidth(), PH = doc.internal.pageSize.getHeight();
  const M = 10, BRAND: [number, number, number] = [126, 18, 25];
  const usable = PW - 2 * M;

  // column widths: text columns fixed, money columns share the rest
  const textW = 24;
  const nText = t.firstNumCol, nNum = t.headers.length - t.firstNumCol;
  const numW = (usable - nText * textW) / nNum;
  const widths = t.headers.map((_, i) => (i < t.firstNumCol ? textW : numW));
  const xs: number[] = []; widths.reduce((x, w, i) => { xs[i] = x; return x + w; }, M);

  const drawHeader = (): number => {
    let y = 10;
    let textX = M;
    if (logo) {
      const h = 18, w = Math.min(36, (logo.w / logo.h) * h);
      doc.addImage(logo.data, 'JPEG', M, y - 2, w, (logo.h / logo.w) * w > h ? h : (logo.h / logo.w) * w);
      textX = M + w + 4;
    }
    doc.setTextColor(...BRAND); doc.setFont('helvetica', 'bold'); doc.setFontSize(20);
    doc.text(COMPANY_NAME, textX, y + 6);
    doc.setTextColor(30, 41, 59); doc.setFontSize(12);
    doc.text(t.title, textX, y + 13);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); doc.setTextColor(100, 116, 139);
    doc.text(`Generated ${generatedOn()}`, PW - M, y + 6, { align: 'right' });
    doc.text('Amounts in KES', PW - M, y + 11, { align: 'right' });
    y += 22;
    doc.setFontSize(9); doc.setTextColor(51, 65, 85);
    t.subtitleLines.forEach(l => { doc.text(l, M, y); y += 4.5; });
    doc.setDrawColor(...BRAND); doc.setLineWidth(0.6); doc.line(M, y, PW - M, y);
    return y + 4;
  };

  const drawTableHead = (y: number): number => {
    const H = 10;
    doc.setFillColor(...BRAND); doc.rect(M, y, usable, H, 'F');
    doc.setTextColor(255, 255, 255); doc.setFont('helvetica', 'bold'); doc.setFontSize(7.5);
    t.headers.forEach((h, i) => {
      const lines = doc.splitTextToSize(h, widths[i] - 2);
      const ty = y + H / 2 - ((lines.length - 1) * 3.2) / 2 + 1;
      if (i < t.firstNumCol) doc.text(lines, xs[i] + 1.5, ty);
      else doc.text(lines, xs[i] + widths[i] - 1.5, ty, { align: 'right' });
    });
    return y + H;
  };

  let y = drawTableHead(drawHeader());
  const RH = 7;
  const drawRow = (row: (string | number)[], bold: boolean, shade: boolean) => {
    if (y + RH > PH - 14) { doc.addPage(); y = drawTableHead(12); }
    if (shade) { doc.setFillColor(241, 245, 249); doc.rect(M, y, usable, RH, 'F'); }
    doc.setFont('helvetica', bold ? 'bold' : 'normal'); doc.setFontSize(8);
    row.forEach((v, i) => {
      const isProfit = i === t.profitCol && typeof v === 'number';
      if (isProfit) doc.setTextColor(...(((v as number) < 0 ? [185, 28, 28] : [21, 128, 61]) as [number, number, number]));
      else doc.setTextColor(30, 41, 59);
      if (i < t.firstNumCol) doc.text(String(v), xs[i] + 1.5, y + 4.7);
      else doc.text(typeof v === 'number' ? fmt(v, t.decimalCols?.[i] ?? 0) : String(v), xs[i] + widths[i] - 1.5, y + 4.7, { align: 'right' });
    });
    doc.setDrawColor(226, 232, 240); doc.setLineWidth(0.1); doc.line(M, y + RH, PW - M, y + RH);
    y += RH;
  };

  t.body.forEach((r, i) => drawRow(r, false, i % 2 === 1));
  if (t.total) drawRow(t.total, true, true);
  if (t.notes?.length) {
    y += 4;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8.5); doc.setTextColor(51, 65, 85);
    t.notes.forEach(n => {
      const lines = doc.splitTextToSize(n, usable);
      if (y + lines.length * 4 > PH - 14) { doc.addPage(); y = 14; }
      doc.text(lines, M, y); y += lines.length * 4 + 1;
    });
  }

  const pages = doc.internal.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p); doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(148, 163, 184);
    doc.text(`${COMPANY_NAME} · ${t.title}`, M, PH - 6);
    doc.text(`Page ${p} of ${pages}`, PW - M, PH - 6, { align: 'right' });
  }
  doc.save(`${t.fileName}.pdf`);
}
