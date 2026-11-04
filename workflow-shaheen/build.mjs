// Generates ../shaheen-orders-workflow.json from transform.js.
// Run:  node workflow-shaheen/build.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const jsCode = readFileSync(join(here, 'transform.js'), 'utf8');

const workflow = {
	name: 'Odoo → Shaheen Orders Import',
	active: false,
	settings: { executionOrder: 'v1' },
	nodes: [
		{
			parameters: {
				content:
					'## Odoo → Shaheen orders import\n\n' +
					'1. **On form submission** – upload the raw Odoo *Point of Sale Orders (pos.order)* `.xlsx`.\n' +
					'2. **Extract from File** – n8n reads the rows out of the uploaded `.xlsx` (binary field `Orders_File`).\n' +
					'3. **Build Shaheen File** – pure code: maps the 13 Odoo header columns onto the 25-column Shaheen template (exact Arabic headers, worksheet name `Worksheet`), fills unavailable columns with `0`, keeps refunds/negatives, formats dates `yyyy-mm-dd hh:mm`, and emits `odoo-shaheene-YYYY-MM-DD.xlsx` plus a validation summary.\n' +
					'4. **Download** – the form returns the generated file for review and manual upload to Shaheen.\n\n' +
					'⚠️ This export is order-header only (no order lines). SKUs, taxes, discount, shipping, payment method, city/country, address, and product names have no source and are written as `0`. Orders are never submitted to Shaheen automatically.\n' +
					'⚠️ Needs the `exceljs` module (bundled in the Docker image, allowed via `NODE_FUNCTION_ALLOW_EXTERNAL=exceljs`).',
				height: 380,
				width: 460,
				color: 4,
			},
			id: 'a1111111-1111-1111-1111-111111111111',
			name: 'Read me first',
			type: 'n8n-nodes-base.stickyNote',
			typeVersion: 1,
			position: [-420, -60],
		},
		{
			parameters: {
				formTitle: 'Odoo → Shaheen Orders Import',
				formDescription:
					'Upload the raw Odoo "Point of Sale Orders (pos.order)" export. You get back the Shaheen upload file for review.',
				formFields: {
					values: [
						{
							fieldLabel: 'Orders File',
							fieldType: 'file',
							multipleFiles: false,
							acceptFileTypes: '.xlsx,.xls',
							requiredField: true,
						},
					],
				},
				options: {},
			},
			id: 'a2222222-2222-2222-2222-222222222222',
			name: 'On form submission',
			type: 'n8n-nodes-base.formTrigger',
			typeVersion: 2.6,
			position: [120, 160],
		},
		{
			parameters: {
				operation: 'xlsx',
				binaryPropertyName: 'Orders_File',
				options: {},
			},
			id: 'a3333333-3333-3333-3333-333333333333',
			name: 'Extract from File',
			type: 'n8n-nodes-base.extractFromFile',
			typeVersion: 1.1,
			position: [360, 160],
		},
		{
			parameters: { jsCode },
			id: 'a4444444-4444-4444-4444-444444444444',
			name: 'Build Shaheen File',
			type: 'n8n-nodes-base.code',
			typeVersion: 2,
			position: [600, 160],
		},
		{
			parameters: {
				operation: 'completion',
				respondWith: 'returnBinary',
				inputDataFieldName: 'data',
				completionTitle: 'Shaheen file ready',
				completionMessage:
					'=Your file {{ $json.fileName }} is ready. Orders: {{ $json.orderCount }}. Refunds: {{ $json.refunds }}.',
				options: {},
			},
			id: 'a5555555-5555-5555-5555-555555555555',
			name: 'Return file',
			type: 'n8n-nodes-base.form',
			typeVersion: 1,
			position: [840, 160],
		},
	],
	connections: {
		'On form submission': { main: [[{ node: 'Extract from File', type: 'main', index: 0 }]] },
		'Extract from File': { main: [[{ node: 'Build Shaheen File', type: 'main', index: 0 }]] },
		'Build Shaheen File': { main: [[{ node: 'Return file', type: 'main', index: 0 }]] },
	},
};

const out = join(here, '..', 'shaheen-orders-workflow.json');
writeFileSync(out, JSON.stringify(workflow, null, 2) + '\n');
console.log('Wrote', out);
