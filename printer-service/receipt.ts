import PDFDocument from 'pdfkit';
import {
  customerCopyLayout,
  formatTicket,
  prepTicketLayout,
  pixelsPerMm,
  type PrepTicketLayout,
  type ReceiptNode,
} from '../src/lib/tickets/format';
import { parseTicket, type OrderTicket } from '../src/lib/tickets/ticket';
import { formatAccessCode, SESSION_HOURS } from '../src/lib/auth/model';

const mm = 72 / 25.4;
const px = mm / pixelsPerMm;
export function receiptLayout(ticket: OrderTicket, reprint: boolean) {
  const valid = parseTicket(ticket);
  return {
    ...prepTicketLayout(valid, reprint),
    lines: formatTicket(valid, reprint, 36),
  };
}

/**
 * The pages of one job in print order. A customer copy comes out first, so
 * staff hand it over while the prep ticket is still printing.
 */
export function receiptPages(
  ticket: OrderTicket,
  reprint: boolean,
  customerCopy = false,
): readonly PrepTicketLayout[] {
  const prep = receiptLayout(ticket, reprint);
  return customerCopy
    ? [customerCopyLayout(parseTicket(ticket)), prep]
    : [prep];
}

/** The paper one job needs: every page shares the tallest page's size. */
export function receiptHeightMm(
  ticket: OrderTicket,
  reprint: boolean,
  customerCopy = false,
): number {
  return Math.max(
    ...receiptPages(ticket, reprint, customerCopy).map((page) => page.heightMm),
  );
}

/**
 * Embedded configured font and shared HTML/PDF geometry: the prep ticket, and
 * with a customer copy a slip page before it, each cut off by the printer.
 */
export async function receiptPdf(
  ticket: OrderTicket,
  reprint: boolean,
  font: string,
  heightMm: number,
  customerCopy = false,
): Promise<Buffer> {
  const pages = receiptPages(ticket, reprint, customerCopy);
  if (
    !Number.isFinite(heightMm) ||
    heightMm < receiptHeightMm(ticket, reprint, customerCopy)
  )
    throw new Error('Paper is too short for this ticket.');
  const size: [number, number] = [72 * mm, heightMm * mm];
  const doc = new PDFDocument({
    size,
    margin: 0,
    font,
    compress: true,
    info: {
      Title: customerCopy ? 'Customer copy and prep ticket' : 'Prep ticket',
    },
  });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  pages.forEach((page, i) => {
    if (i) doc.addPage({ size, margin: 0 });
    draw(doc, page.nodes);
  });
  doc.end();
  return finished;
}

function draw(doc: PDFKit.PDFDocument, nodes: readonly ReceiptNode[]) {
  for (const node of nodes) {
    doc.save();
    if (node.kind === 'box') {
      if (!node.width)
        doc
          .moveTo(node.x * px, node.y * px)
          .lineTo(node.x * px, (node.y + node.height) * px)
          .lineWidth(node.stroke * px)
          .stroke('black');
      else {
        doc.rect(node.x * px, node.y * px, node.width * px, node.height * px);
        if (node.filled) doc.fill('black');
        else doc.lineWidth(node.stroke * px).stroke('black');
      }
    } else if (node.kind === 'rule') {
      if (node.dashed) doc.dash(8 * px, { space: 5 * px });
      doc
        .moveTo(node.x * px, node.y * px)
        .lineTo((node.x + node.width) * px, node.y * px)
        .lineWidth(node.stroke * px)
        .stroke('black');
    } else {
      doc.fontSize(node.size * px);
      const actualWidth = doc.widthOfString(node.text);
      if (actualWidth > node.width * px)
        doc.fontSize((node.size * px * node.width * px) / actualWidth);
      doc.fillColor(node.inverse ? 'white' : 'black');
      doc.strokeColor(node.inverse ? 'white' : 'black').lineWidth(0.5 * px);
      const width = doc.widthOfString(node.text);
      const x =
        node.x * px +
        (node.align === 'center'
          ? (node.width * px - width) / 2
          : node.align === 'right'
            ? node.width * px - width
            : 0);
      doc.text(node.text, x, node.y * px, {
        lineBreak: false,
        stroke: node.bold,
        fill: true,
      });
    }
    doc.restore();
  }
}

export const accessSlipHeightMm = 60;
export const accessExpiry = (expiresAt: Date) =>
  expiresAt.toLocaleString('en-US', {
    weekday: 'short',
    hour: 'numeric',
    minute: '2-digit',
  });
/** One device's one-time code; it is not an order ticket. */
export async function accessCodePdf(
  code: string,
  redeemBy: Date,
  font: string,
  heightMm = accessSlipHeightMm,
): Promise<Buffer> {
  const width = 72 * mm;
  const doc = new PDFDocument({
    size: [width, heightMm * mm],
    margin: 0,
    font,
    compress: true,
    info: { Title: 'Access code' },
  });
  const chunks: Buffer[] = [];
  const finished = new Promise<Buffer>((resolve, reject) => {
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });
  const line = (text: string, y: number, size: number) => {
    doc.fontSize(size);
    if (doc.widthOfString(text) > width - 8 * mm)
      doc.fontSize((size * (width - 8 * mm)) / doc.widthOfString(text));
    doc.text(text, (width - doc.widthOfString(text)) / 2, y * mm, {
      lineBreak: false,
    });
  };
  line('ORDER PAD ACCESS CODE', 6, 11);
  line(formatAccessCode(code), 18, 30);
  line(`Use by ${accessExpiry(redeemBy)}`, 36, 11);
  line(`Works once, on one device, for ${SESSION_HOURS} hours.`, 46, 9);
  doc.end();
  return finished;
}
