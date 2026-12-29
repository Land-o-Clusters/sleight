// gsafe16 1 (gcell1): the input ticket types a sheet or secure-input refusal by whether a post of the request may have
// gone out, not by admission. admitInput() marks the request admitted before it issues the ticket, so a refusal at the
// first post was reported sent-unverified; the parent then dropped the earlier outcome instead of restoring it (G10.1),
// and a same-cell repeat met no read-first latch. This compiles the production ticket against a stub request.
// GCELL1_TICKET_MUTANT=<name> builds the broken variant, which must fail.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { cachedSwiftc } from '../bench/swift-cache.mjs';
import { registerTemp } from '../scripts/temp-leftovers.mjs';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { nativeInputTicketSource, unusedRowWindowObservation } from './helpers/native-input-ticket-source.mjs';

const mutations = {
  'missing-read-first': ['["delivery": "not-sent", "retry": "safe", "step": "input-ticket"]',
    '["delivery": "not-sent", "retry": "read-first", "step": "input-ticket"]'],
  'secure-admitted': ['site: .inputTicketSecureInputActive)\n            fault.disposition["delivery"] = posted ?',
    'site: .inputTicketSecureInputActive)\n            fault.disposition["delivery"] = request.inputAdmitted ?'],
  'request-owner': [', request.inputTicketOwner == requestOwner else', ' else'],
};
const mutant = process.env.GCELL1_TICKET_MUTANT;
if (mutant) assert.ok(Object.hasOwn(mutations, mutant), 'known broken variant');

const request = `
func driverInputDiagnostic(_ record: DriverObject) { preconditionFailure("Ticket delivery fixture does not emit diagnostics") }

final class DriverRequest {
    let id = 1
    var inputTicketOwner: ObjectIdentifier { ObjectIdentifier(self) }
    let operation = "typeText"
    let params: DriverObject = ["readId": 3]
    var inputAdmitted = true
    var sheet = false, secure = false, focused = true
    func check() throws {}
    func secureInputActive() -> Bool { secure }
    func sheetAttached(selecting: Bool = false) -> Bool { sheet || !selecting && !focused }
}
`;
// One line per case: the delivery of the refusal, or "posted" when the check passed.
const harness = `
func attempt(_ ticket: DriverInputTicket, _ request: DriverRequest, _ kind: DriverPostKind) -> String {
    do { try ticket.check(request, kind); return "posted" }
    catch let fault as DriverFault { return "\\(fault.code) \\(fault.disposition["delivery"] as? String ?? "none") \\(fault.disposition["retry"] as? String ?? "none")" }
    catch { return "other" }
}
for (event, kind) in [("sheet", DriverPostKind.pointer), ("secure", DriverPostKind.text)] {
    let request = DriverRequest(), ticket = DriverInputTicket(issuing: request)
    let arm = { if event == "sheet" { request.sheet = true } else { request.secure = true } }
    arm(); print("\\(event) first: \\(attempt(ticket, request, kind))")
    request.sheet = false; request.secure = false
    print("\\(event) clear: \\(attempt(ticket, request, kind))")
    arm(); print("\\(event) after a post: \\(attempt(ticket, request, kind))")
}
let owner = DriverRequest(), unrelatedRequest = DriverRequest()
print("other request: \\(attempt(DriverInputTicket(issuing: owner), unrelatedRequest, .text))")
let selection = DriverRequest(), selecting = DriverInputTicket(issuing: selection)
selection.focused = false
print("selection away: \\(attempt(selecting, selection, .windowSelection))")
print("key after selection: \\(attempt(selecting, selection, .key))")
selection.sheet = true
print("selection with sheet: \\(attempt(selecting, selection, .windowSelection))")
`;

test('the input ticket reports a refusal before any post as not-sent and one after a post as maybe-sent',
  { skip: process.platform !== 'darwin', timeout: 180000 }, t => {
    const root = registerTemp(t, mkdtempSync(join(tmpdir(), 'sleight-gcell1-ticket-')));
    const native = new URL('../plugins/sleight/lib/mac-driver/native/', import.meta.url);
    const codes = Object.entries(DRIVER_CODES).map(([code, row]) => `"${code}": ("${row.next}", ${row.unhealthy})`).join(',\n');
    let ticket = nativeInputTicketSource();
    if (mutant) {
      const [from, to] = mutations[mutant];
      assert.equal(ticket.split(from).length, 2, 'mutation anchor');
      ticket = ticket.replace(from, to);
    }
    const source = `let driverProtocol = "sleight.driver/1"\nlet driverErrorCodes: [String: (next: String, unhealthy: Bool)] = [${codes}]\n` +
      readFileSync(new URL('DriverValues.swift', native), 'utf8') + '\n' + readFileSync(new URL('DriverRefusalSites.swift', native), 'utf8') + '\n' +
      unusedRowWindowObservation + ticket + request + harness;
    const file = join(root, 'ticket.swift'), output = join(root, 'ticket');
    writeFileSync(file, source);
    const compiled = cachedSwiftc('/usr/bin/nice', ['-n', '20', '/usr/bin/xcrun', 'swiftc', '-module-cache-path', join(root, 'modules'), file, '-o', output],
      { encoding: 'utf8', timeout: 150000, killSignal: 'SIGKILL', maxBuffer: 256 * 1024 });
    assert.equal(compiled.status, 0, compiled.stderr || compiled.error?.message);
    const run = spawnSync(output, [], { encoding: 'utf8', timeout: 10000, killSignal: 'SIGKILL' });
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(run.stdout.trim().split('\n'), [
      'sheet first: posted', 'sheet clear: posted', 'sheet after a post: posted',
      'secure first: SECURE_INPUT_ACTIVE not-sent safe', 'secure clear: posted', 'secure after a post: SECURE_INPUT_ACTIVE sent-unverified read-first',
      'other request: DRIVER_INTERNAL not-sent safe',
      'selection away: posted', 'key after selection: posted',
      'selection with sheet: posted',
    ]);
  });
