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
  appendChild(child) { this.children.push(child); child.parentNode = this; }
  removeChild(child) { this.children.splice(this.children.indexOf(child), 1); child.parentNode = null; }
  get firstChild() { return this.children[0]; }
  get lastChild() { return this.children.at(-1); }
  click() { this.listeners.click?.(); }
  select() {}
}
const fields = new Map(Array.from(html.matchAll(/ id="([^"]+)"/g), m => [m[1], new Element()]));
const get = id => fields.get(id);
get('categoryBar').appendChild(new Element());
const document = { getElementById: get, createElement: () => new Element(), body:new Element() };
class FileReader {
  abort() {} // Let a queued completion fire even after cancellation.
  readAsArrayBuffer(file) {
    file.finish = () => {
      this.result = typeof file.data === 'string' ? new TextEncoder().encode(file.data).buffer : file.data;
      this.onload();
    };
    file.fail = () => this.onerror();
  }
  readAsText(file) { file.finish = () => { this.result=file.data; this.onload(); }; }
}
const ctx = {document, FileReader, TextDecoder, clearTimeout(){}, setTimeout(){}};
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
  for (const invalid of [[item,item], [{placeholder:'', original:'bad'}]]) {
    importMap(invalid);
    assert.equal(restore('[EMAIL_1]'), '');
    assert.equal(get('btnCopyRestored').disabled, true);
    click('btnUseMap');
    assert.equal(val('restoredOutput'), 'a@example.org');
  }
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

test('adjacent aliases recover even when there is no word boundary', () => {
  click('modeAlias');
  fill('customTermsInput', '🍓');
  const raw = 'demo@foo.co.kr🍓1억 3,500만 원';
  const safe = scrub(raw);
  assert.ok(safe);
  assert.doesNotMatch(safe, /@foo|🍓|3,500/);
  assert.equal(restore(safe), raw);
});

test('custom aliases do not match parts of longer words', () => {
  click('modeAlias');
  fill('customTermsInput', 'Acme');
  assert.equal(scrub('Acme'), 'Northstar Corp');
  assert.equal(restore('Northstar Corporation / Northstar Corp'), 'Northstar Corporation / Acme');
});

test('aliases do not reintroduce excluded names', () => {
  click('modeAlias');
  fill('customTermsInput', 'Acme, Alex');
  const raw = 'Acme and Alex sent to jane@example.org';
  const safe = scrub(raw);
  assert.doesNotMatch(safe, /acme|alex|jane/i);
  assert.equal(restore(safe), raw);
});

test('typing and pasting single-character and multi-line terms applies them immediately', () => {
  scrub('김 and 李 work at Acme');
  fill('customTermsInput', '김\n李\nAcme');
  assert.equal(val('safeOutput'), '[ENTITY_1] and [ENTITY_2] work at [ENTITY_3]');
  assert.equal(restore(val('safeOutput')), '김 and 李 work at Acme');
});

test('explicit custom terms override a previous unmask decision', () => {
  scrub('first@example.org');
  unmaskFirst();
  fill('customTermsInput', 'first@example.org');
  click('btnApplyCustom');
  assert.equal(val('safeOutput'), '[EMAIL_1]');
});

test('the reply pane blocks accidental private exports', () => {
  assert.equal(restore(privateMap), '');
  assert.equal(get('btnCopyRestored').disabled, true);
  assert.equal(restore('normal reply'), 'normal reply');
  assert.equal(get('btnCopyRestored').disabled, false);
});

test('legacy maps are blocked in both panes but explicit imports still work', () => {
  const legacy = '{"entries":[{"placeholder":"[X]","original":"Demo Client"}]}';
  assert.equal(scrub(legacy), '');
  assert.equal(restore(legacy), '');
  click('btnClearReply');
  select('vaultFileInput', legacy)();
  assert.equal(restore('[X]'), 'Demo Client');
});

test('failed map imports require checking the previous map before copying', () => {
  scrub('previous@example.org');
  select('vaultFileInput', '{')();
  restore('[EMAIL_1]');
  assert.equal(get('btnCopyRestored').disabled, true);
  assert.equal(get('btnUseMap').hidden, false);
  click('btnUseMap');
  assert.equal(get('btnCopyRestored').disabled, false);
});

test('copy and export stay disabled during a pending file replacement', () => {
  scrub('a@example.org');
  restore('[EMAIL_1]');
  const finish = select('rawFileInput', 'b@example.org');
  for (const id of ['btnCopySafe', 'btnCopyRestored', 'btnExportVault']) assert.equal(get(id).disabled, true);
  finish();
  assert.equal(get('btnExportVault').disabled, false);
  assert.equal(get('btnCopySafe').disabled, false);
  assert.equal(get('btnCopyRestored').disabled, true);
});

test('wipe prevents late clipboard fallback from copying a cleared reply', async () => {
  let reject;
  let fallbackCalls = 0;
  ctx.navigator = {clipboard:{writeText: () => new Promise((_, fail) => { reject = fail; })}};
  document.execCommand = () => { fallbackCalls++; return true; };
  scrub('a@example.org');
  restore('[EMAIL_1]');
  click('btnCopyRestored');
  click('btnWipeAll');
  reject(new Error('clipboard unavailable'));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(fallbackCalls, 0);
  ctx.navigator = {};
});

test('actual map export, wipe, import and restore preserve originals across both modes', async () => {
  let blob;
  ctx.Blob = Blob;
  ctx.URL = {createObjectURL(b){ blob = b; return 'blob:demo'; }, revokeObjectURL(){}};
  for (const mode of ['modeTag', 'modeAlias']) {
    click('btnWipeAll');
    click(mode);
    fill('customTermsInput', '김, Alex');
    const original = '김 / Alex / demo@example.org / １０，０００ / 010–1234–5678 / $25';
    const prompt = scrub(original);
    assert.ok(prompt && !prompt.includes('demo@example.org'));
    click('btnExportVault');
    const saved = await blob.text();
    assert.ok(JSON.parse(saved).customTerms.includes('김'));
    click('btnWipeAll');
    select('vaultFileInput', saved)();
    assert.equal(restore(prompt), original);
  }
});

test('compound Korean amounts include every group', () => {
  assert.equal(scrub('1억 2천만 3천원 및 3천 5백만 원'), '[AMOUNT_1] 및 [AMOUNT_2]');
});

test('detector checks compare masked text separately from exact restoration', () => {
  function check(value, tag) {
    const contexts = [['',''], ['Test: ','.'], ['(이름: ',')'], ['생성: ','입니다.'],
      ['key = "','";'], ['기록 | ',' | 끝'], ['- ','\n'], ['[',']'], ["'","'"],
      ['기록\t','\t계속'], ['일자 2026-12-28: ','!']];
    for (const [left,right] of contexts) {
      click('btnClearReply');
      const raw = left + value + right;
      const masked = scrub(raw);
      assert.equal(masked, left + '[' + tag + '_1]' + right, raw);
      assert.equal(restore(masked), raw);
    }
  }

  for (const local of ['alpha','+demo','-demo','user.name','o’leary',"o'connor",'Müller','김민준','demo+marketing','user_123','alice%dept']) {
    for (const host of ['example.com','team.example.co.kr','example.net','bücher.de','xn--exmple-cua.org','우편.한국','demo.xn--p1ai']) {
      check(local + '@' + host, 'EMAIL');
    }
  }
  for (const prefix of ['010','031','02','+82 10','070','+82-2','+82 (0)10']) {
    for (const sep of ['-','.',' ','','  ','\u00a0','\u202f','–','‑','－']) {
      check(prefix + sep + '1234' + sep + '5678', 'PHONE');
    }
  }
  for (const prefix of ['4111','３７１１']) {
    for (const sep of ['-',' ','','\u00a0','\u202f','–','‑','－']) {
      check([prefix, '1111', '1111', '1111'].join(sep), 'ACCT');
    }
  }
  for (const id of ['123-45-6789','990101-1234567','9001011234567','９９０１０１－５１２３４５６']) check(id, 'ID');
  for (const cost of ['$15.00','€567.98','₩1,500','1,240원','15만 원','3천 5백만 원','1억 3,500만 원','1천만원','1십만원','50 USD','USD 60','KRW 10,000','15,020 KRW','25억원','1백만 원','￦12,000']) check(cost, 'AMOUNT');
  for (const address of ['192.0.2.222','10.0.0.11','2001:db8::1','::1','::ffff:192.0.2.11','::','2001:db8:1:2:3:4:5:6']) check(address, 'IP');
  for (const token of ['sk-proj-'+ 'x'.repeat(32),'sk_test_'+'y'.repeat(25),'ghp_'+'Z'.repeat(33),'github_pat_'+'K'.repeat(60),'AIza'+'g'.repeat(35)]) check(token, 'SECRET');
  for (const raw of ['2026-12-28','00:14:02','order 123456','only $ and ₩','v3.1.4','4.8 kg','INV-2026-1000','normal@example','example.com','office 9:30:10','52시간 근무','2026\n2027\n2028\n2029','name@example.','500W 12GB','오늘은 월요일입니다.','No. 010','IPv6 is a protocol','10.20.30.999','email@example']) {
    assert.equal(scrub(raw), raw);
  }
});

test('full-width delimiters preserve the full sensitive value and its original typography', () => {
  for (const [raw, expected] of [
    ['１０，０００원', '[AMOUNT_1]'], ['１２３．９０ USD', '[AMOUNT_1]'], ['＄１００', '[AMOUNT_1]'],
    ['사업 비용 1,500 달러', '사업 비용 [AMOUNT_1]'], ['０１０－３３３３－４４４４', '[PHONE_1]'],
    ['１２３＠ｅｘａｍｐｌｅ．ｏｒｇ', '[EMAIL_1]']
  ]) {
    click('btnClearReply');
    assert.equal(scrub(raw), expected);
    assert.equal(restore(expected), raw);
  }
});

// For larger reproducible sweeps: PV_SEED=817 node --test tests/regression.cjs
if (process.env.PV_SEED) {
  test('40,000 mixed-input round trips, seed ' + process.env.PV_SEED, () => {
    let seed = Number(process.env.PV_SEED);
    function random(n) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    }
    const pick = list => list[random(list.length)];
    const parts = [
      'a@demo.org','phone 010-3333-4444','+1 (415) 555-0123','+82 (0) 10-1234-5678',
      '10.2.3.4','2001:db8::8','::1','demo@foo.co.kr','[EMAIL_1]','[IP_1]','[Alias_EMAIL_6]',
      'Alex','홍길동','김부장','₩19,990','$38.00','23만원','1억 3,500만 원','1234567890123456',
      '3782 822463 10005','sk-'+'A'.repeat(21),'DE89 3704 0044 0532 0130 00','123-45-6789',
      '900101-1234567','2026-12-28','200','2.5','alex.rivera@example.com','Client Jane','north',
      '＋','"','email=','고객','김','10','USER_A','ⓐ','〒','🍓','[','[SECRET_1]','2026','12',
      'Alias_EMAIL_6','($)', 'token','API_KEY=example-987xyz','03:55:00','abcd','10.0.0.8:8080',
      'foo.bar','test','a+team@example.com','www.','Northstar Corp','$10,000','192.0.2.10',
      '1','USD','2천원','0.4','고객A','-','',':::','(',')','http://'
    ];
    const separators = ['', ' ', '\n','.', ';',':','_','-',',','/','=',"'",' + ', ' · ', '\t',' [',', ','|','@',' +','%','(',')','?',' — '];
    for (const mode of ['modeTag','modeAlias']) {
      click('btnWipeAll');
      click(mode);
      fill('customTermsInput','홍길동, 김부장, Client Jane, Alex, 고객A, USER_A, 🍓');
      click('btnApplyCustom');
      for (let i = 0; i < 20000; i++) {
        let raw = pick(parts);
        for (let k = random(6) + 1; k > 0; k--) raw += pick(separators) + pick(parts);
        click('btnClearReply');
        const safe = scrub(raw);
        if (raw) assert.ok(safe, raw);
        assert.equal(restore(safe), raw, mode + ' ' + raw);
      }
    }
  });
}

test('a reply arriving after copy and recipient change requires map review', async () => {
  ctx.navigator = {clipboard:{writeText: async () => {}}};
  scrub('alice@example.org');
  click('btnCopySafe');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(scrub('bob@example.org'), '[EMAIL_1]');
  assert.equal(restore('To [EMAIL_1]'), '');
  assert.equal(get('btnCopyRestored').disabled, true);
  click('btnUseMap');
  assert.equal(val('restoredOutput'), 'To bob@example.org');
  ctx.navigator = {};
});

test('native copy protects delayed replies after clear and another file load', () => {
  scrub('a@example.org');
  get('safeOutput').listeners.copy();
  click('btnClearInput');
  select('rawFileInput', 'b@example.org')();
  assert.equal(restore('[EMAIL_1]'), '');
  click('btnClearReply');
  get('safeOutput').listeners.copy();
  assert.equal(restore('[EMAIL_1]'), 'b@example.org');
});

test('a late clipboard completion cannot authorize a different map with identical tags', async () => {
  let complete;
  ctx.navigator = {clipboard:{writeText: () => new Promise(resolve => { complete = resolve; })}};
  scrub('a@example.org');
  click('btnCopySafe');
  scrub('b@example.org');
  complete();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(restore('[EMAIL_1]'), '');
  ctx.navigator = {};
});

test('copy, edit prose and wipe do not cause unnecessary review for unchanged or cleared maps', () => {
  scrub('a@example.org');
  get('safeOutput').listeners.copy();
  scrub('CC a@example.org');
  assert.equal(restore('To [EMAIL_1]'), 'To a@example.org');
  click('btnWipeAll');
  scrub('b@example.org');
  assert.equal(restore('To [EMAIL_1]'), 'To b@example.org');
});

test('changed tags are flagged and left intact; known literal tags stay literal', () => {
  scrub('Keep [EMAIL_1] literal. Contact demo@example.org.');
  for (const changed of ['[EMAIL_3]', '[email_2]', '[EMAIL\\_2]', '[EMAIL 2]', '[EMAIL-2]']) {
    assert.equal(restore('[EMAIL_1] [EMAIL_2] ' + changed), '[EMAIL_1] demo@example.org ' + changed);
    assert.match(get('restoreStats').firstChild.textContent, /1 unmatched tag/);
    assert.match(get('restoreStats').firstChild.className, /warn/);
  }
  restore('[EMAIL_1] [EMAIL_2]');
  assert.doesNotMatch(get('restoreStats').firstChild.textContent, /unmatched/);
});

test('pending and failed reads never expose values from an unrelated previous map', () => {
  scrub('first@example.org');
  const finish = select('vaultFileInput', 'not JSON');
  assert.equal(restore('To [EMAIL_1]'), '');
  finish();
  assert.equal(val('restoredOutput'), '');
  assert.equal(get('btnCopyRestored').disabled, true);
  assert.equal(get('btnExportVault').disabled, true);
  click('btnUseMap');
  assert.equal(val('restoredOutput'), 'To first@example.org');
  assert.equal(get('btnExportVault').disabled, false);
});

test('reveal setting is scoped to the current set of originals', () => {
  scrub('a@example.org');
  const cell = () => get('vaultTableBody').firstChild.children[1];
  click('btnToggleBlur');
  assert.doesNotMatch(cell().className, /blurred/);
  select('rawFileInput', 'b@example.org')();
  assert.match(cell().className, /blurred/);
  click('btnToggleBlur');
  importMap([{placeholder:'[EMAIL_1]',original:'c@example.org'}]);
  assert.match(cell().className, /blurred/);
  assert.equal(get('btnToggleBlur').textContent, 'Reveal Originals');
});

test('malformed UTF-8 and binary files leave the previously loaded document unchanged', () => {
  scrub('original@example.org');
  for (const data of [new Uint8Array([0xc3,0x28]), new Uint8Array([80,75,0,65])]) {
    select('rawFileInput', data)();
    assert.equal(val('rawInput'), 'original@example.org');
    assert.match(get('toast').textContent, /not loaded/);
  }
});

test('UTF-8 BOM and both UTF-16 byte orders preserve Korean text on import', () => {
  const raw = '문의 demo@example.org';
  const little = Buffer.from('\uFEFF' + raw, 'utf16le');
  for (const data of [Buffer.from('\uFEFF' + raw), little, Buffer.from(little).swap16()]) {
    click('btnWipeAll');
    select('rawFileInput', data)();
    assert.equal(val('rawInput'), raw);
    assert.equal(val('safeOutput'), '문의 [EMAIL_1]');
  }
  const map = JSON.stringify({entries:[{original:'가명 테스트',placeholder:'[ENTITY_1]'}]});
  select('vaultFileInput', Buffer.from('\uFEFF' + map, 'utf16le'))();
  assert.equal(restore('[ENTITY_1]'), '가명 테스트');
});

test('late read error from an older file cannot revert a newer successful import', () => {
  select('vaultFileInput', 'previous');
  const fail = get('vaultFileInput').files[0].fail;
  importMap([{original:'latest', placeholder:'[ENTITY_1]'}]);
  fail();
  assert.equal(restore('[ENTITY_1]'), 'latest');
  assert.equal(get('btnCopyRestored').disabled, false);
});

test('a failed text load cannot restore a new reply using stale data after a settings change', () => {
  scrub('previous@example.org');
  select('rawFileInput', 'unreadable');
  restore('[EMAIL_1]');
  get('rawFileInput').files[0].fail();
  assert.equal(val('restoredOutput'), '');
  click('modeTag');
  click('btnResetIgnored');
  assert.equal(val('restoredOutput'), '');
  assert.equal(get('btnCopyRestored').disabled, true);
  click('btnUseMap');
  assert.equal(val('restoredOutput'), 'previous@example.org');
});

test('after import failure the user can keep the map without inventing a reply', () => {
  scrub('previous@example.org');
  select('vaultFileInput', '{')();
  assert.equal(get('btnUseMap').hidden, false);
  assert.equal(get('btnUseMap').textContent, 'Keep current map');
  click('btnUseMap');
  assert.equal(get('btnExportVault').disabled, false);
  assert.equal(get('btnSimReply').disabled, false);
  assert.equal(get('btnCopyRestored').disabled, true);
});

test('a manual copy during file loading is remembered after the new document arrives', () => {
  scrub('previous@example.org');
  const finish = select('rawFileInput', 'new@example.org');
  get('safeOutput').listeners.copy();
  finish();
  assert.equal(restore('[EMAIL_1]'), '');
  assert.equal(get('btnUseMap').textContent, 'Restore with current map');
});

test('invisible formatting inside a value masks the exact source span in both modes', () => {
  const hidden = '\u00ad\u200b\u200c\u200d\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2060\ufeff\u2066\u2067\u2068\u2069';
  for (const mode of ['modeTag','modeAlias']) {
    click('btnWipeAll');
    click(mode);
    fill('customTermsInput','홍길동,Acme Team');
    for (const s of ['alice@example.org','010-1234-5678','홍길동','Acme Team','123,500원',
      '192.0.2.5','4111 1111 1111 1111','sk-demo' + 'z'.repeat(16)]) {
      for (const c of hidden) {
        for (let i = 1; i < s.length; i++) {
          click('btnClearReply');
          const item = s.slice(0,i) + c + s.slice(i);
          const raw = '🙂(' + item + ')';
          const safe = scrub(raw);
          const cells = get('vaultTableBody').firstChild.children;
          assert.equal(cells[1]?.textContent, item);
          assert.equal(safe, '🙂(' + cells[2].textContent + ')');
          assert.notEqual(safe, raw);
          assert.equal(restore(safe), raw);
        }
      }
    }
  }
});

test('formatting outside matches and emoji sequences survive without offset drift', () => {
  const raw = '👩‍💻 👨‍👩‍👧‍👦 \u200bmy\u200b\u200d@example.org\u200b · ０１０-１２\u200b３４-５６７８';
  const safe = scrub(raw);
  assert.equal(safe, '👩‍💻 👨‍👩‍👧‍👦 \u200b[EMAIL_1]\u200b · [PHONE_1]');
  assert.equal(restore(safe), raw);
});

test('Korean area code parentheses and enclosing punctuation are distinct', () => {
  for (const number of ['010-1234-5678','02-123-4567','(010) 1234-5678','(02) 123-4567']) {
    click('btnClearReply');
    assert.equal(scrub('(' + number + ')'), '([PHONE_1])');
    assert.equal(restore('([PHONE_1])'), '(' + number + ')');
  }
});

test('legacy maps embedded in prose or surrounded by Markdown stay out of both outputs', () => {
  const legacy = '{"entries":[{"original":"Example Client","placeholder":"[X]"}]}';
  for (const text of ['Map follows:\n' + legacy, '\x60\x60\x60json\n' + legacy + '\n\x60\x60\x60',
    legacy.replace('placeholder','place\u200bholder')]) {
    assert.equal(scrub(text), '');
    assert.equal(restore(text), '');
    assert.ok(get('btnCopySafe').disabled && get('btnCopyRestored').disabled);
  }
  assert.equal(scrub('{"entries":[{"original":"example"}]}'), '{"entries":[{"original":"example"}]}');
});

test('explicit invalid schemas and unusable tokens do not replace a working map', () => {
  scrub('before@example.org');
  const entries = [{placeholder:'[EMAIL_1]',original:'wrong@example.org'}];
  for (const data of [...['',0,null,false,'promptvault/v2'].map(schema => ({schema,entries})),
    {entries:[{placeholder:'line\nbreak',original:'test'}]},
    {entries:[{placeholder:'[X]',original:'\0'}]}]) {
    select('vaultFileInput', JSON.stringify(data))();
    assert.equal(restore('[EMAIL_1]'), '');
    click('btnUseMap');
    assert.equal(val('restoredOutput'), 'before@example.org');
  }
});

test('empty, whitespace and BOM-only files retain previous work and allow recovery', () => {
  for (const raw of ['plain text','original@example.org']) {
    for (const empty of ['',' \r\n\t','\uFEFF']) {
      const safe = scrub(raw);
      select('rawFileInput',empty)();
      assert.equal(val('rawInput'),raw);
      assert.equal(val('safeOutput'),safe);
      assert.equal(get('btnUseMap').hidden,false);
      assert.match(get('toast').textContent,/Empty file/);
      click('btnUseMap');
      assert.equal(restore(safe),raw);
      click('btnClearReply');
    }
  }
});

test('a synchronous clipboard failure falls back and never leaves a temporary field', () => {
  const oldNavigator = ctx.navigator, oldCopy = document.execCommand;
  try {
    ctx.navigator = {clipboard:{writeText(){throw Error('Unavailable');}}};
    scrub('hello');
    for (const ok of [false,true]) {
      document.execCommand = () => ok;
      click('btnCopySafe');
      assert.match(get('toast').textContent,ok ? /Safe prompt copied/ : /Copy failed/);
      assert.equal(document.body.children.length,0);
    }
  } finally {
    ctx.navigator = oldNavigator;
    document.execCommand = oldCopy;
  }
});

test('a blocked download is reported, releases its link and permits another attempt', () => {
  const oldURL = ctx.URL, oldBlob = ctx.Blob, create = document.createElement;
  try {
    ctx.Blob = Blob;
    ctx.URL = {createObjectURL(){return 'blob:demo';},revokeObjectURL(){}};
    scrub('team@example.org');
    document.createElement = name => {
      const el = create(name);
      if (name === 'a') el.click = () => { throw Error('Download blocked'); };
      return el;
    };
    click('btnExportVault');
    assert.match(get('toast').textContent,/Export failed/);
    assert.equal(document.body.children.length,0);
    document.createElement = create;
    click('btnExportVault');
    assert.match(get('toast').textContent,/Download requested/);
    assert.equal(restore('[EMAIL_1]'),'team@example.org');
  } finally {
    ctx.URL = oldURL;
    ctx.Blob = oldBlob;
    document.createElement = create;
  }
});

test('reader startup, cancellation and stale callbacks permit a clean retry', () => {
  for (const Reader of [
    class {constructor(){throw Error('Unavailable');}},
    class {readAsArrayBuffer(){throw Error('Cannot start');}},
    class {readAsArrayBuffer(){this.onabort();}}
  ]) {
    click('btnWipeAll');
    scrub('start@example.org');
    const late = select('rawFileInput','ignored@example.org');
    try {
      ctx.FileReader = Reader;
      select('rawFileInput','cancelled@example.org');
    } finally { ctx.FileReader = FileReader; }
    late();
    assert.equal(val('rawInput'),'start@example.org');
    assert.equal(get('btnCopySafe').disabled,false);
    assert.equal(get('btnUseMap').hidden,false);
    select('rawFileInput','retry@example.org')();
    assert.equal(restore('[EMAIL_1]'),'retry@example.org');
  }
});

test('a megabyte of text with repeated values round-trips without duplicate mappings', () => {
  const raw = 'plain text. '.repeat(90000) + 'demo@example.org '.repeat(10000);
  const safe = scrub(raw);
  assert.equal(get('vaultCount').textContent,'1');
  assert.equal((safe.match(/\[EMAIL_1\]/g) || []).length,10000);
  assert.equal(restore(safe),raw);
});
