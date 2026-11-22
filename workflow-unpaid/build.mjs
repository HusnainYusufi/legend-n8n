// Generates ../salla-unpaid-flag-workflow.json from transform.js.
// Run:  node workflow-unpaid/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const jsCode = readFileSync(join(here, 'transform.js'), 'utf8');

const workflow = {
	name: 'Salla Orders — Flag Unpaid',
	active: false,
	settings: { executionOrder: 'v1' },
	nodes: [
		{
			parameters: {
				content:
					'## Salla orders — flag unpaid\n\n' +
					'1. **On form submission** – upload the Salla orders PDF and the email to send the flag to.\n' +
					'2. **Extract from File** – reads per-page text out of the PDF (binary `Orders_PDF`, Join Pages = off, keep source).\n' +
					'3. **Flag Unpaid** – pure code: groups pages into orders by the 9-digit order id, detects orders whose **payment method** (طريقة الدفع) is empty, and builds a PDF with only those orders’ pages.\n' +
					'4. **Send Email** – lists the unpaid order numbers and attaches the unpaid-only PDF.\n\n' +
					'This is a **separate** workflow; it does not touch the Salla dedup workflow.\n' +
					'⚠️ Needs the `pdf-lib` module (bundled in the Docker image, allowed via `NODE_FUNCTION_ALLOW_EXTERNAL=pdf-lib`).',
				height: 360,
				width: 460,
				color: 4,
			},
			id: 'b1111111-1111-1111-1111-111111111111',
			name: 'Read me first',
			type: 'n8n-nodes-base.stickyNote',
			typeVersion: 1,
			position: [-420, -60],
		},
		{
			parameters: {
				formTitle: 'Salla Orders — Flag Unpaid',
				formDescription:
					'Upload the Salla orders PDF. Orders with no payment method are flagged and returned as a separate PDF.',
				formFields: {
					values: [
						{
							fieldLabel: 'Orders PDF',
							fieldType: 'file',
							multipleFiles: false,
							acceptFileTypes: '.pdf',
							requiredField: true,
						},
						{ fieldLabel: 'Send To Email', fieldType: 'email', requiredField: true },
					],
				},
				options: {},
			},
			id: 'b2222222-2222-2222-2222-222222222222',
			name: 'On form submission',
			type: 'n8n-nodes-base.formTrigger',
			typeVersion: 2.6,
			position: [120, 160],
		},
		{
			parameters: {
				operation: 'pdf',
				binaryPropertyName: 'Orders_PDF',
				options: { joinPages: false, keepSource: 'both' },
			},
			id: 'b3333333-3333-3333-3333-333333333333',
			name: 'Extract from File',
			type: 'n8n-nodes-base.extractFromFile',
			typeVersion: 1.1,
			position: [360, 160],
		},
		{
			parameters: { jsCode },
			id: 'b4444444-4444-4444-4444-444444444444',
			name: 'Flag Unpaid',
			type: 'n8n-nodes-base.code',
			typeVersion: 2,
			position: [600, 160],
		},
		{
			parameters: {
				fromEmail: 'notifications.vmeals@gmail.com',
				toEmail: '={{ $json.recipient }}',
				subject:
					'=Salla unpaid orders — {{ $json.unpaidCount }} of {{ $json.totalOrders }} flagged',
				emailFormat: 'html',
				html:
					'=<p><b>Unpaid Salla orders</b> (no payment method on the invoice).</p>' +
					'<p>Total orders: {{ $json.totalOrders }}<br>Unpaid: {{ $json.unpaidCount }}</p>' +
					"{{ $json.unpaidCount > 0 ? '<p><b>Order numbers:</b></p><ul>' + $json.unpaidOrders.map(o => '<li>' + o + '</li>').join('') + '</ul><p>The attached PDF contains only these orders.</p>' : '<p>No unpaid orders found.</p>' }}",
				options: { fileAttachments: 'data' },
			},
			id: 'b5555555-5555-5555-5555-555555555555',
			name: 'Send Email',
			type: 'n8n-nodes-base.emailSend',
			typeVersion: 2.1,
			position: [840, 160],
		},
	],
	connections: {
		'On form submission': { main: [[{ node: 'Extract from File', type: 'main', index: 0 }]] },
		'Extract from File': { main: [[{ node: 'Flag Unpaid', type: 'main', index: 0 }]] },
		'Flag Unpaid': { main: [[{ node: 'Send Email', type: 'main', index: 0 }]] },
	},
};

const out = join(here, '..', 'salla-unpaid-flag-workflow.json');
writeFileSync(out, JSON.stringify(workflow, null, 2) + '\n');
console.log('Wrote', out);
