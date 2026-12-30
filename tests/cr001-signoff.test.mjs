// CR-001 sign-off screens. These check the source text of the screens: the app
// has no device tests. Run with: node --test tests/cr001-signoff.test.mjs
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';

const ROOT = new URL('../', import.meta.url);
/** File text on one line, with curly apostrophes turned into plain ones. */
const read = (path) =>
  readFileSync(new URL(path, ROOT), 'utf8')
    .replace(/&apos;|’/g, "'")
    .replace(/\s+/g, ' ');

const TICKET = read('components/ticket/TicketSignoff.tsx');
const INSTALLATION = read('app/(tabs)/installations/[reference].tsx');
const CHARGES = read('components/ticket/TicketCharges.tsx');
const OLD_WORDING = /countersign|engineer('s)? signature|both signatures/i;

test('FR-SIG-03: tickets and installations have only the customer signature pad', () => {
  for (const screen of [TICKET, INSTALLATION]) {
    assert.equal(screen.split('<SignaturePad').length - 1, 1);
    assert.doesNotMatch(screen, /sign-engineer|signEngineer/);
  }
});

test('FR-SIG-14: payment can be collected once the customer signs or sign-off is confirmed', () => {
  assert.match(
    CHARGES,
    /signedOff = isThirdParty \? !!ticket\.resolution\?\.pdf_generated_at : !!ticket\.resolution\?\.customer_signed_at;/,
  );
  assert.match(CHARGES, /canCollectNow = isRemote \|\| signedOff;/);
});

test('FR-SIG-15: no screen mentions an engineer signature', () => {
  for (const folder of ['app', 'components', 'lib']) {
    for (const file of readdirSync(new URL(folder, ROOT), { recursive: true })) {
      if (!/\.tsx?$/.test(file)) continue;
      const path = `${folder}/${file.replaceAll('\\', '/')}`;
      assert.doesNotMatch(read(path), OLD_WORDING, path);
    }
  }
});
