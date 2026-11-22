// ============================================================================
//  "Flag Unpaid" Code node — find Salla orders whose payment method is empty
//  and build a PDF containing only those orders' pages.
//
//  Input (one item):
//    - binary `Orders_PDF`  : today's full orders PDF
//    - json.text[]          : per-page text, produced by n8n's "Extract from
//                             File" (PDF, Join Pages = off). pdf-parse/pdfjs
//                             cannot run inside the Code-node sandbox, so page
//                             text must come from that node.
//  Output (one item):
//    - json: counts + the list of unpaid order numbers
//    - binary.data: a PDF with only the unpaid orders' pages (absent when none)
//
//  Salla invoice PDFs render Arabic as isolated, visually-reversed glyphs, so
//  the normal Unicode label text never appears. The tokens below are the exact
//  glyph runs n8n extracts for "طريقة الدفع" (payment method) and
//  "تفاصيل الشحن" (shipping details, the next section). An order's payment is
//  empty when nothing but punctuation sits between the two.
//
//  Requires `pdf-lib` (bundled in the image, NODE_FUNCTION_ALLOW_EXTERNAL=pdf-lib).
// ============================================================================
const { PDFDocument } = require('pdf-lib');

const helpers = this.helpers;

const FORM_NODE = 'On form submission';
const EMAIL_FIELD = 'Send To Email';
const PDF_BINARY = 'Orders_PDF';

// Glyph runs as extracted from the invoice PDF (spaces are stripped before use).
const PAY_LABEL_GLYPHS = 'ﻊ ﻓ ﺪ ﻟ ا ﺔ ﻘ ﻳ ﺮ ﻃ'; // طريقة الدفع
const SHIP_LABEL_GLYPHS = 'ﻦ ﺤ ﺸ ﻟ ا ﻞ ﻴ ﺻ ﺎ ﻔ ﺗ'; // تفاصيل الشحن (section after payment)

const stripSpaces = (s) => String(s).replace(/\s+/g, '');
const PAY_LABEL = stripSpaces(PAY_LABEL_GLYPHS);
const SHIP_LABEL = stripSpaces(SHIP_LABEL_GLYPHS);

// Salla order id = a 9-digit run. (A page without one is a continuation page
// of the order that came before it.)
const ORDER_RE = /\b(\d{9})\b/;

// Group pages into orders: a page that carries an order id starts a new order;
// pages with no id attach to the current order as continuation pages.
function ordersFromPages(pages) {
	const groups = [];
	let cur = null;
	pages.forEach((p, idx) => {
		const m = String(p).match(ORDER_RE);
		const order = m ? m[1] : null;
		if (order) {
			cur = { order, pages: [idx] };
			groups.push(cur);
		} else if (cur) {
			cur.pages.push(idx);
		} else {
			cur = { order: 'UNKNOWN_' + idx, pages: [idx] };
			groups.push(cur);
		}
	});
	return groups;
}

// An order is unpaid when, on its first page, the text between the payment
// label and the shipping-details label holds no value (only a colon/spaces).
function isPaymentEmpty(pageText) {
	const n = stripSpaces(pageText);
	const pi = n.indexOf(PAY_LABEL);
	if (pi === -1) return false; // no payment label on this page -> can't judge
	const after = pi + PAY_LABEL.length;
	const si = n.indexOf(SHIP_LABEL, after);
	const slice = si > after ? n.slice(after, si) : n.slice(after, after + 40);
	// Strip colons (ASCII and Arabic), spaces -> what's left is the value.
	const value = slice.replace(/[:：؛\s]/g, '');
	return value.length === 0;
}

const items = $input.all();

// The single input item carries the PDF binary and its per-page text.
let idx = -1;
for (let i = 0; i < items.length; i++) {
	if (items[i].binary && items[i].binary[PDF_BINARY]) {
		idx = i;
		break;
	}
}
if (idx === -1) {
	throw new Error(`Could not find the orders PDF (binary "${PDF_BINARY}") in the input.`);
}
const item = items[idx];

const pages = Array.isArray(item.json.text) ? item.json.text : [];
if (pages.length === 0) {
	throw new Error('No page text received. Is "Extract from File" (PDF, Join Pages = off) before this node?');
}

const groups = ordersFromPages(pages);

// Decide unpaid orders and collect their pages (0-based, for pdf-lib).
const unpaid = [];
const unpaidPages = [];
for (const g of groups) {
	if (String(g.order).startsWith('UNKNOWN_')) continue; // skip stray pages
	if (isPaymentEmpty(pages[g.pages[0]])) {
		unpaid.push(g.order);
		unpaidPages.push(...g.pages);
	}
}

const recipient = $(FORM_NODE).first().json[EMAIL_FIELD];
const base = {
	recipient,
	totalOrders: groups.filter((g) => !String(g.order).startsWith('UNKNOWN_')).length,
	unpaidCount: unpaid.length,
	unpaidOrders: unpaid,
};

// No unpaid orders -> return summary only, no attachment.
if (unpaidPages.length === 0) {
	return [{ json: { ...base, hasUnpaidPdf: false } }];
}

// Build a PDF with ONLY the unpaid orders' pages, in original order.
const buf = await helpers.getBinaryDataBuffer(idx, PDF_BINARY);
const src = await PDFDocument.load(buf);
const out = await PDFDocument.create();
// Copy pages one index at a time: the sandbox does not expose the array passed
// to copyPages([...]) as a real Array, so copy each index on its own.
const keep = unpaidPages.slice().sort((a, b) => a - b);
for (const pageIndex of keep) {
	const [copied] = await out.copyPages(src, [pageIndex]);
	out.addPage(copied);
}
const bytes = await out.save();

const fileName = 'unpaid-orders.pdf';
const binary = await helpers.prepareBinaryData(Buffer.from(bytes), fileName, 'application/pdf');

return [
	{
		json: { ...base, hasUnpaidPdf: true, fileName },
		binary: { data: binary },
	},
];
