// Run from the project root with node --test tests/regression.cjs.
// The app is standalone. Exercise its actual event handlers with a minimal DOM.
const assert = require('node:assert/strict');
const {test, beforeEach} = require('node:test');
const vm = require('node:vm');
const fs = require('node:fs');
const html = fs.readFileSync('index.html', 'utf8');
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1];
class Element {
  children = []; listeners = {}; style = {}; value = ''; textContent = '';
  classList = { add(){}, remove(){}, toggle(){} };
  addEventListener(name, fn) { this.listeners[name] = fn; }
  appendChild(child) { this.children.push(child); }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); }
  get firstChild() { return this.children[0]; }
  get lastChild() { return this.children.at(-1); }
  click() { this.listeners.click?.(); }
}
const fields = new Map(Array.from(html.matchAll(/ id="([^"]+)"/g), m => [m[1], new Element()]));
const get = id => fields.get(id);
get('categoryBar').appendChild(new Element());
const document = { getElementById: get, createElement: () => new Element(), body:new Element() };
class FileReader {
  abort() {} // Let a queued completion fire even after cancellation.
  readAsText(file) { file.finish = () => { this.result=file.data; this.onload(); }; }
}
const ctx = {document, FileReader, clearTimeout(){}, setTimeout(){}};
vm.runInNewContext(script, ctx, {timeout:2000});
const click = id => get(id).click();
const fill = (id, value) => {get(id).value=value; get(id).listeners.input?.();};
const val = id => get(id).value;
const scrub = s => {fill('rawInput', s); return val('safeOutput');};
const restore = s => {fill('aiReplyInput', s); return val('restoredOutput');};

function select(id, data) {
  const file = {data};
  get(id).files = [file];
  get(id).value = 'local-file';
  get(id).listeners.change();
  return file.finish;
}

function importMap(entries) {
  select('vaultFileInput', JSON.stringify({schema:'promptvault/v1', entries}))();
}

beforeEach(() => {
  click('btnWipeAll');
  click('modeTag');
});

for (const [input, expected] of [
  ['[EMAIL_1] a@example.org b@example.org a@example.org', '[EMAIL_1] [EMAIL_2] [EMAIL_3] [EMAIL_2]'],
  ['4111111111111111 / 4111-1111-1111-1111', '[ACCT_1] / [ACCT_2]'],
  ['010-1234-5678 010-3456-7890', '[PHONE_1] [PHONE_2]'],
  ['+821012345678 +1 (415) 555-1234', '[PHONE_1] [PHONE_2]'],
  ['+44 20 7946 0958 / +14155551234', '[PHONE_1] / [PHONE_2]'],
  ['₩1,000만원과 150억원', '[AMOUNT_1]과 [AMOUNT_2]'],
  ['sk_test_' + 'x'.repeat(24) + ' / rk_live_' + 'z'.repeat(24), '[SECRET_1] / [SECRET_2]'],
  ['sk-proj-' + 'x'.repeat(24) + '-', '[SECRET_1]'],
  ['No identifiers, just 2026-12-28.', 'No identifiers, just 2026-12-28.']
]) {
  test('mask and restore ' + expected, () => {
    assert.equal(scrub(input), expected);
    assert.equal(restore(expected), input);
  });
}

for (const mode of ['modeTag', 'modeAlias']) {
  for (const [preset, fragment] of [
    ['Contract', 'Hi Sarah Jenkins,'],
    ['Medical', '4,850,000원 billed via 4532-8910-2231-9941 at Seoul National Clinic'],
    ['Logs', 'Retry the $19,400.00 transaction']
  ]) {
    test(mode + ' ' + preset, () => {
      click(mode);
      click('preset' + preset);
      const safe = val('safeOutput');
      assert.equal(restore(safe), val('rawInput'));
      if (preset === 'Logs') {
        assert.ok(!safe.includes('sk_live_'));
        assert.equal((safe.match(/\[SECRET_|sk_demo_REDACTED_KEY_/g) || []).length, 4);
      }
      click('btnSimReply');
      assert.ok(val('restoredOutput').includes(fragment));
      assert.doesNotMatch(val('aiReplyInput'), /\{\w+\}/);
    });
  }
}

test('a custom phrase overlapping an email masks the full union', () => {
  fill('customTermsInput','Client Jane');
  click('btnApplyCustom');
  const raw = 'Client Jane@example.org';
  assert.equal(scrub(raw), '[EMAIL_1]');
  assert.equal(restore(val('safeOutput')), raw);
});

test('user text does not inherit a demo template', () => {
  click('presetContract');
  scrub('a@example.org b@example.org');
  click('btnSimReply');
  assert.doesNotMatch(val('restoredOutput'), /annual retainer/);
});

test('numbered aliases and literal text stay distinct', () => {
  click('modeAlias');
  const raw = Array.from({length:65}, (_, i) => 'user' + i + '@example.org').join(' ');
  assert.equal(restore(scrub(raw)), raw);
  assert.equal(restore('Alias_EMAIL_600'), 'Alias_EMAIL_600');
});

test('import never rescans restored originals or copies an unrelated prompt', () => {
  click('presetMedical');
  importMap([{placeholder:'[EMAIL_12]', original:'[EMAIL_1]'},
             {placeholder:'[EMAIL_1]', original:'user@example.org'}]);
  assert.equal(restore('[EMAIL_12] [EMAIL_1]'), '[EMAIL_1] user@example.org');
  assert.equal(val('safeOutput'), '');
  assert.equal(val('customTermsInput'), '');
});

test('old alias exports preserve longer unknown numbers and literal dollar signs', () => {
  importMap([{placeholder:'Alias_EMAIL_6', original:'$&'}]);
  assert.equal(restore('Alias_EMAIL_60 Alias_EMAIL_6'), 'Alias_EMAIL_60 $&');
});

test('duplicate or empty placeholders leave the active map unchanged', () => {
  scrub('a@example.org');
  const item = {placeholder:'[EMAIL_1]',original:'bad'};
  importMap([item,item]);
  assert.equal(restore('[EMAIL_1]'), 'a@example.org');
  importMap([{placeholder:'', original:'bad'}]);
  assert.equal(restore('[EMAIL_1]'), 'a@example.org');
});

test('wipe cancels queued file callbacks, clears file inputs and resets blur', () => {
  click('btnToggleBlur');
  const finishText = select('rawFileInput', 'a@example.org');
  const finishMap = select('vaultFileInput', JSON.stringify({entries:[{placeholder:'[EMAIL_1]',original:'b@example.org'}]}));
  click('btnWipeAll');
  finishText();
  finishMap();
  for (const id of ['rawInput','rawFileInput','vaultFileInput','safeOutput','restoredOutput']) {
    assert.equal(val(id), '');
  }
  assert.equal(restore('[EMAIL_1]'), '[EMAIL_1]');
  assert.equal(get('btnToggleBlur').textContent, 'Reveal Originals');
});

test('clearing the input cancels a pending text load', () => {
  const finish = select('rawFileInput', 'local@example.org');
  click('btnClearInput');
  finish();
  assert.equal(val('rawInput'), '');
});

test('imported reply map survives a click on the active mode', () => {
  click('presetContract');
  importMap([{placeholder:'[EMAIL_1]',original:'local@example.org'}]);
  click('modeTag');
  assert.equal(restore('[EMAIL_1]'), 'local@example.org');
});

test('US formats with and without a gap after the country code', () => {
  assert.equal(scrub('+1415-555-1234 and (212) 555-0100'), '[PHONE_1] and [PHONE_2]');
});

test('an old reply cannot silently switch recipients after a prompt edit', () => {
  scrub('alice@example.org');
  assert.equal(restore('To [EMAIL_1]'), 'To alice@example.org');
  scrub('bob@example.org');
  assert.equal(val('aiReplyInput'), 'To [EMAIL_1]');
  assert.equal(val('restoredOutput'), '');
  assert.equal(get('btnCopyRestored').disabled, true);
  assert.equal(get('btnUseMap').hidden, false);
  click('btnUseMap');
  assert.equal(val('restoredOutput'), 'To bob@example.org');
  assert.equal(get('btnUseMap').hidden, true);
});

test('unchanged mappings stay usable, clearing a stale reply re-enables restoration', () => {
  scrub('a@example.org');
  restore('To [EMAIL_1]');
  scrub('Cc: a@example.org');
  assert.equal(val('restoredOutput'), 'To a@example.org');
  click('btnClearInput');
  scrub('b@example.org');
  assert.equal(val('restoredOutput'), '');
  click('btnClearReply');
  assert.equal(restore('Cc: [EMAIL_1]'), 'Cc: b@example.org');
});

test('importing a conflicting map pauses a previous reply', () => {
  scrub('a@example.org');
  restore('To [EMAIL_1]');
  importMap([{placeholder:'[EMAIL_1]',original:'b@example.org'}]);
  assert.equal(val('restoredOutput'), '');
  click('btnUseMap');
  assert.equal(val('restoredOutput'), 'To b@example.org');
});

test('editing detector preferences does not replace an imported map with demo data', () => {
  click('presetMedical');
  importMap([{placeholder:'[EMAIL_1]',original:'local@example.org'}]);
  click('btnResetIgnored');
  click('modeAlias');
  click('btnApplyCustom');
  assert.equal(restore('[EMAIL_1]'), 'local@example.org');
  assert.equal(val('safeOutput'), '');
});

function unmaskFirst() {
  get('vaultTableBody').firstChild.lastChild.firstChild.click();
}

for (const action of ['clear', 'edit', 'load']) {
  test('unmasked values are scoped to one input: ' + action, () => {
    const address = 'client@example.org';
    scrub(address);
    unmaskFirst();
    assert.equal(val('safeOutput'), address);
    if (action === 'clear') click('btnClearInput');
    if (action === 'load') select('rawFileInput', address)();
    else scrub('new: ' + address);
    assert.ok(val('safeOutput').includes('[EMAIL_1]'));
  });
}

test('unmask operates on the final merged span only', () => {
  fill('customTermsInput', 'Client Jane');
  click('btnApplyCustom');
  scrub('Client Jane@example.org and Jane@example.org');
  unmaskFirst();
  assert.equal(val('safeOutput'), 'Client Jane@example.org and [EMAIL_1]');
  click('btnResetIgnored');
  assert.equal(val('safeOutput'), '[EMAIL_1] and [EMAIL_2]');
});

for (const [raw, masked] of [
  ['서울 02-1234-5678 경기 031-1234-5678', '서울 [PHONE_1] 경기 [PHONE_2]'],
  ['+82-2-123-4567 / 070-1234-5678', '[PHONE_1] / [PHONE_2]'],
  ['(415)555-0123', '[PHONE_1]'],
  ['9001011234567 / 990101-5123456', '[ID_1] / [ID_2]'],
  ['15만 원, 15,000 원, 1억 2천만원', '[AMOUNT_1], [AMOUNT_2], [AMOUNT_3]'],
  ["<o'connor@example.org>", '<[EMAIL_1]>'],
  ['2024\n2025\n2026\n2027', '2024\n2025\n2026\n2027'],
  ['010\n1234\n5678', '010\n1234\n5678']
]) {
  test('preserve text structure for ' + JSON.stringify(raw), () => {
    assert.equal(scrub(raw), masked);
    assert.equal(restore(masked), raw);
  });
}

test('IP and amount aliases do not rewrite prefixes of unrelated numbers', () => {
  click('modeAlias');
  scrub('10.12.13.14 $750');
  assert.equal(restore('192.0.2.100 vs 192.0.2.10:80, $10,000.50 vs $10,000'),
    '192.0.2.100 vs 10.12.13.14:80, $10,000.50 vs $750');
});

test('3,000 distinct emails, literal tags and duplicates round-trip exactly', () => {
  const lines = Array.from({length:3000}, (_, i) => 'user' + i + '@example.org');
  const raw = ['[EMAIL_1]', '[EMAIL_3001]', ...lines, lines[0]].join('\n');
  const masked = scrub(raw);
  assert.ok(!masked.includes('@'));
  assert.equal(restore(masked), raw);
});

test('a rejected legacy clipboard write does not show success', () => {
  ctx.navigator = {};
  document.execCommand = () => false;
  Element.prototype.select = () => {};
  scrub('test');
  click('btnCopySafe');
  assert.match(get('toast').textContent, /Copy failed/);
});

test('a following numeric CSV field is neither swallowed nor treated as an alias suffix', () => {
  click('modeAlias');
  const raw = '12,345원,100\n12,345원,ABC\n$120,2026\n$20.356';
  const safe = scrub(raw);
  assert.equal(safe, '[AMOUNT_1],100\n[AMOUNT_1],ABC\n[AMOUNT_2],2026\n$50,000');
  assert.equal(restore(safe), raw);
});

test('compound won amounts include the leading hundred-million unit', () => {
  const raw = '1억 3,000만 원과 ₩1억 5천만원';
  assert.equal(scrub(raw), '[AMOUNT_1]과 [AMOUNT_2]');
  assert.equal(restore(val('safeOutput')), raw);
});

const privateMap = JSON.stringify({
  schema: 'promptvault/v1',
  customTerms: ['Demo Customer'],
  entries: [{category: 'custom', original: 'Demo Customer', placeholder: '[ENTITY_1]'}]
});

test('a pasted map cannot become a safe prompt, and regular prompts still work', () => {
  scrub('a@example.org');
  assert.equal(scrub('Here is my file:\n' + privateMap), '');
  assert.equal(get('btnCopySafe').disabled, true);
  assert.match(get('scrubStats').firstChild.textContent, /Import Map/);
  assert.equal(scrub('a@example.org'), '[EMAIL_1]');
  assert.equal(get('btnCopySafe').disabled, false);
});

test('a map opened as raw JSON is blocked but explicit import restores it', () => {
  select('rawFileInput', privateMap)();
  assert.equal(val('safeOutput'), '');
  assert.equal(get('btnCopySafe').disabled, true);
  select('vaultFileInput', privateMap)();
  assert.equal(restore('[ENTITY_1]'), 'Demo Customer');
});

test('a reply entered before the first map must not inherit an unrelated recipient', () => {
  restore('To [EMAIL_1]');
  scrub('late@example.org');
  assert.equal(val('restoredOutput'), '');
  assert.equal(get('btnCopyRestored').disabled, true);
  click('btnUseMap');
  assert.equal(val('restoredOutput'), 'To late@example.org');
});

test('overlapping custom terms hide the entire name without hiding adjacent prose', () => {
  fill('customTermsInput', 'Client Jamie, Jamie Doe');
  click('btnApplyCustom');
  const raw = 'Ask Client Jamie Doe for a quote.';
  assert.equal(scrub(raw), 'Ask [ENTITY_1] for a quote.');
  assert.equal(restore(val('safeOutput')), raw);
});

test('only a complete email alias may be restored', () => {
  click('modeAlias');
  const alias = scrub('demo@example.org');
  const other = 'not' + alias + ' and ' + alias + '.au';
  assert.equal(restore(other + ' or ' + alias + '.'), other + ' or demo@example.org.');
});

for (const [label, raw, masked] of [
  ['Bearer value', 'Authorization: Bearer synthetic-abc123==', 'Authorization: Bearer [SECRET_1]'],
  ['quoted secret', '{"client_secret":"demo#value, test","id":1}', '{"client_secret":"[SECRET_1]","id":1}'],
  ['key assignment', 'MY_API_KEY=demo-example!value', 'MY_API_KEY=[SECRET_1]'],
  ['Google-style key', 'AIza' + 'x'.repeat(35), '[SECRET_1]'],
  ['GitHub-style token', 'github_pat_' + 'x'.repeat(82), '[SECRET_1]'],
  ['Korean trunk prefix', '+82 (0)10-1234-5678', '[PHONE_1]'],
  ['local area prefix', '02)1234-5678', '[PHONE_1]'],
  ['15 digit card format', '3782 822463 10005', '[ACCT_1]'],
  ['IPv6 port', 'host=[2001:db8::42]:443', 'host=[[IP_1]]:443'],
  ['IPv6 variants', '::1 / ::ffff:192.0.2.8 / 2001:db8:0:1:2:3:4:5', '[IP_1] / [IP_2] / [IP_3]'],
  ['clock and code', '10:30:03 std::string', '10:30:03 std::string']
]) {
  test('detect and restore ' + label, () => {
    assert.equal(scrub(raw), masked);
    assert.equal(restore(masked), raw);
  });
}

test('round trips across adjacent fields, literal tags and two masking modes', () => {
  const parts = ['demo@example.org', '서울 02-1234-5678', '+82 (0)10-1234-5678',
    '192.168.12.3', '2001:db8::42', 'Test Client', '15,000원', '1억 5천만원',
    'key: sk-' + 'D'.repeat(25), 'Authorization: Bearer demo-token-1234',
    '[EMAIL_1]', 'order 2026', 'id=[Alias_EMAIL_6]', 'acct=3782 822463 10005', 'Client Alice Doe'];
  for (const mode of ['modeTag', 'modeAlias']) {
    click('btnWipeAll');
    click(mode);
    fill('customTermsInput', 'Test Client, Client Alice, Alice Doe');
    click('btnApplyCustom');
    for (const a of parts) for (const b of parts) {
      for (const separator of [' | ', ',', '\n', '; ', ':', ' / ', ' ']) {
        click('btnClearReply');
        const raw = a + separator + b;
        assert.equal(restore(scrub(raw)), raw, mode + ' ' + raw);
      }
    }
  }
});
