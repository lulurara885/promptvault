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
