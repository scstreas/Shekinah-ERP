// Draws agreements as letter-size PDFs with the built-in Times fonts.
import { PDFDocument, type PDFFont, type PDFPage, rgb, StandardFonts } from "@cantoo/pdf-lib";

const WIDTH = 612, HEIGHT = 792, MARGIN = 72, SIZE = 11, LEADING = 14.5;
const INK = rgb(0.1, 0.1, 0.12), MUTED = rgb(0.42, 0.42, 0.46), GAP = rgb(0.72, 0.1, 0.1);

type Word = { text: string; font: PDFFont; color: typeof INK; width: number; space: boolean };

class Writer {
  page!: PDFPage;
  y = 0;
  constructor(readonly doc: PDFDocument, readonly regular: PDFFont, readonly bold: PDFFont) { this.newPage(); }
  static async on(doc: PDFDocument) {
    return new Writer(doc, await doc.embedFont(StandardFonts.TimesRoman), await doc.embedFont(StandardFonts.TimesRomanBold));
  }
  newPage() { this.page = this.doc.addPage([WIDTH, HEIGHT]); this.y = HEIGHT - MARGIN; }
  space(height: number) { if (this.y - height < MARGIN) this.newPage(); }

  /** The built-in fonts cover Western European letters; anything else falls back to its plain letter. */
  private safe(text: string, font: PDFFont) {
    return [...text].map((char) => {
      for (const option of [char, char.normalize("NFD").replace(/\p{M}/gu, "")]) {
        try { font.encodeText(option); return option; } catch { /* try the next */ }
      }
      return "?";
    }).join("");
  }
  private words(text: string, size: number, allBold: boolean) {
    const out: Word[] = [];
    let bold = allBold, gap = false, space = false;
    for (const part of text.split(/(\*\*|\[\[|\]\]|\s+)/)) {
      if (!part) continue;
      if (part === "**") { bold = !bold; continue; }
      if (/^\s+$/.test(part)) { space = true; continue; }
      if (part === "[[") gap = true;
      const font = bold || gap ? this.bold : this.regular;
      // A very long unbroken string is cut so it can't run off the page.
      for (const piece of this.safe(part, font).match(/.{1,60}/gu) ?? []) {
        out.push({ text: piece, font, color: gap ? GAP : INK, width: font.widthOfTextAtSize(piece, size), space });
        space = false;
      }
      if (part === "]]") gap = false;
    }
    return out;
  }
  paragraph(text: string, { size = SIZE, bold = false, indent = 0, center = false, label = "", labelAt = 6, after = 8, color = null as typeof INK | null } = {}) {
    const max = WIDTH - 2 * MARGIN - indent, leading = size * (LEADING / SIZE);
    const lines: Word[][] = [[]];
    let used = 0;
    for (const word of this.words(text, size, bold)) {
      const gap = word.space && lines.at(-1)!.length ? word.font.widthOfTextAtSize(" ", size) : 0;
      if (used + gap + word.width > max && lines.at(-1)!.length) { lines.push([]); used = 0; } else used += gap;
      lines.at(-1)!.push(word);
      used += word.width;
    }
    lines.forEach((line, i) => {
      this.space(leading);
      const width = line.reduce((sum, w, j) => sum + w.width + (j && w.space ? w.font.widthOfTextAtSize(" ", size) : 0), 0);
      let x = center ? (WIDTH - width) / 2 : MARGIN + indent;
      if (i === 0 && label) this.page.drawText(label, { x: MARGIN + labelAt, y: this.y - size, size, font: this.regular, color: INK });
      line.forEach((w, j) => {
        if (j && w.space) x += w.font.widthOfTextAtSize(" ", size);
        this.page.drawText(w.text, { x, y: this.y - size, size, font: w.font, color: color ?? w.color });
        x += w.width;
      });
      this.y -= leading;
    });
    this.y -= after;
  }
  rule(label: string, x: number, width: number) {
    this.page.drawLine({ start: { x, y: this.y }, end: { x: x + width, y: this.y }, thickness: 0.7, color: INK });
    this.page.drawText(label, { x, y: this.y - 12, size: 9, font: this.regular, color: MUTED });
  }
  body(text: string) {
    for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
      const clause = /^(\d+\.\d+)\s+(.*)$/.exec(line), letter = /^([a-z]\.)\s+(.*)$/.exec(line);
      if (line.startsWith("## ")) { this.space(54); this.y -= 6; this.paragraph(line.slice(3), { bold: true }); }
      else if (line.startsWith("# ")) this.paragraph(line.slice(2), { bold: true, center: true, size: 13, after: 2 });
      else if (clause) this.paragraph(clause[2], { indent: 44, label: clause[1] });
      else if (letter) this.paragraph(letter[2], { indent: 62, label: letter[1], labelAt: 44, after: 4 });
      else if (line.startsWith("> ")) this.paragraph(line.slice(2), { indent: 62 });
      else if (line.startsWith("- ")) this.paragraph(line.slice(2), { indent: 24, label: "•", labelAt: 10, after: 4 });
      else this.paragraph(line, { after: 10 });
    }
  }
}

async function finish(doc: PDFDocument, footer: string) {
  const font = await doc.embedFont(StandardFonts.TimesRoman);
  const pages = doc.getPages();
  pages.forEach((page, i) => page.drawText(`${footer}    Page ${i + 1} of ${pages.length}`, { x: MARGIN, y: 40, size: 8.5, font, color: MUTED }));
  return Buffer.from(await doc.save());
}

export type AgreementInput = { text: string; title: string; draft?: boolean; employeeName: string; jobTitle?: string; jobText?: string };

/** The agreement as offered: the text, signature lines for paper signing, and the job description if it has text. */
export async function agreementPdf({ text, title, draft, employeeName, jobTitle, jobText }: AgreementInput) {
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const w = await Writer.on(doc);
  // The closing paragraphs stay with the signature lines, so nobody signs a page with no wording on it.
  const lines = text.trim().split("\n");
  let split = lines.length;
  while (split > 0 && lines.length - split < 3 && !/^\s*(#|>|-|\[\[|\d+\.\d+\s|[a-z]\.\s)/.test(lines[split - 1])) split--;
  const closing = lines.slice(split);
  w.body(lines.slice(0, split).join("\n"));
  w.space(165 + closing.reduce((sum, line) => sum + Math.ceil(line.length / 80) * LEADING + 10, 0));
  w.body(closing.join("\n"));
  w.y -= 44;
  w.rule("Staff member signature", MARGIN, 300); w.rule("Date", MARGIN + 330, 138);
  w.y -= 52;
  w.rule("For Shekinah Christian School (name and title)", MARGIN, 300); w.rule("Date", MARGIN + 330, 138);
  w.y -= 34;
  w.paragraph("Sign here on paper, or electronically in the staff portal. Electronic signatures are recorded on a page added at the end.", { size: 9, color: MUTED });
  if (jobText?.trim()) {
    w.newPage();
    w.paragraph("Attachment: Job description", { bold: true, center: true, size: 13, after: 2 });
    w.paragraph(jobTitle ?? "", { bold: true, center: true, after: 12 });
    w.body(jobText);
  }
  return finish(doc, `${draft ? "DRAFT, not an offer    " : ""}${title}, ${employeeName}`.replace(/[^\x20-\xff]/g, "?"));
}

export type Signature = { party: string; name: string; title: string; email: string; signedAt: Date; ip: string; userAgent: string };

/** Adds a signature record to the exact document that was signed. */
export async function signedPdf(original: Buffer, sha256: string, title: string, signatures: Signature[]) {
  const doc = await PDFDocument.load(original);
  const w = await Writer.on(doc);
  w.paragraph("Electronic signature record", { bold: true, center: true, size: 15, after: 4 });
  w.paragraph(title, { center: true, after: 18 });
  for (const s of signatures) {
    w.paragraph(s.party === "staff" ? "Staff member" : "For Shekinah Christian School", { bold: true, after: 2 });
    w.paragraph(s.name, { size: 20, after: 4 });
    if (s.title) w.paragraph(s.title, { after: 2 });
    const when = s.signedAt.toLocaleString("en-US", { timeZone: "America/New_York", dateStyle: "long", timeStyle: "long" });
    w.paragraph(`Signed ${when}`, { after: 2 });
    w.paragraph(`Signed in to the staff portal as ${s.email}${s.ip ? `, from ${s.ip}` : ""}`, { after: 2 });
    w.paragraph(s.userAgent, { size: 8.5, color: MUTED, after: 18 });
  }
  w.paragraph("Each person typed their name, confirmed they had read the agreement, and agreed to sign it electronically. This page was added after both signatures. The pages before it are the document that was signed, identified by this SHA-256 fingerprint:", { size: 9.5, after: 4 });
  w.paragraph(sha256.match(/.{1,32}/g)!.join(" "), { size: 9.5 });
  return Buffer.from(await doc.save());
}
