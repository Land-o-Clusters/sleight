// JXA uses only native AppKit and AX calls. The window reference stays in this
// process until cleanup. Recovery uses only that retained reference.
ObjC.import('AppKit');
ObjC.import('ApplicationServices');
ObjC.import('CoreGraphics');
ObjC.import('CoreFoundation');

function waitForLaunch(seconds) {
  var deadline = $.NSDate.dateWithTimeIntervalSinceNow(seconds === undefined ? 0.1 : seconds);
  $.NSRunLoop.mainRunLoop.runModeBeforeDate($.NSDefaultRunLoopMode, deadline);
  var remaining = Number(deadline.timeIntervalSinceNow);
  if (remaining > 0) $.NSThread.sleepForTimeInterval(remaining);
}

function waitForApplication(application, wait) {
  for (var attempt = 0; attempt < 100; attempt++) {
    var target = application();
    if (target && target.isFinishedLaunching) return target;
    wait();
  }
  return null;
}

function runningBundle(target) {
  var raw = target && target.bundleIdentifier;
  if (raw == null) return '';
  if (raw.isNil && raw.isNil()) return '';
  var value = typeof raw === 'string' ? raw : ObjC.unwrap(raw);
  return value == null ? '' : String(value);
}

function runningPid(target) {
  var raw = target && target.processIdentifier;
  if (raw == null) return -1;
  if (raw.isNil && raw.isNil()) return -1;
  var value = typeof raw === 'number' ? raw : Number(ObjC.unwrap(raw));
  if (typeof value !== 'number' || value !== value) return -1;
  return value;
}

function finderBirthParts(value) {
  if (typeof value !== 'string') return null;
  var match = /^([1-9][0-9]{0,15})\.([0-9]{6})$/.exec(value);
  if (!match || match[0] !== value || Number(match[1]) > 9007199254740991) return null;
  return [Number(match[1]), Number(match[2])];
}

var finderBirthBound = false;
// Same PROC_PIDTBSDINFO layout as real-electron.js. Keep microseconds exact:
// AppKit launchDate can be absent and rounded milliseconds cannot bind a PID.
function finderProcessBirth(pid) {
  if (typeof pid !== 'number' || !(pid > 0) || pid > 2147483647 || Math.floor(pid) !== pid) return null;
  try {
    if (!finderBirthBound) {
      ObjC.bindFunction('proc_pidinfo', ['int', ['int', 'int', 'unsigned long long', 'void *', 'int']]);
      finderBirthBound = true;
    }
    var data = $.NSMutableData.dataWithLength(136);
    if (Number($.proc_pidinfo(pid, 3, 0, data.mutableBytes, 136)) !== 136) return null;
    var encoded = String(ObjC.unwrap(data.base64EncodedStringWithOptions(0)));
    if (!/^[A-Za-z0-9+/]{182}==$/.test(encoded) || encoded.length !== 184) return null;
    var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/', bytes = [], bits = 0, value = 0;
    for (var i = 0; i < encoded.length - 2; i++) {
      value = value << 6 | alphabet.indexOf(encoded[i]); bits += 6;
      if (bits >= 8) { bits -= 8; bytes.push(value >> bits & 255); }
    }
    if (bytes.length !== 136) return null;
    function u32(at) { return bytes[at] + bytes[at + 1] * Math.pow(2, 8) + bytes[at + 2] * Math.pow(2, 16) + bytes[at + 3] * Math.pow(2, 24); }
    function u64(at) { return u32(at) + u32(at + 4) * Math.pow(2, 32); }
    if (u32(12) !== pid || u32(4) === 5) return null;
    var seconds = u64(120), micros = u64(128);
    if (!(seconds > 0) || seconds > 9007199254740991 || Math.floor(seconds) !== seconds ||
        micros < 0 || micros > 999999 || Math.floor(micros) !== micros) return null;
    return seconds + '.' + ('000000' + micros).slice(-6);
  } catch (error) { return null; }
}

function finderOriginalExited(original, receipt, birth) {
  if (!original || !original.isTerminated || !finderBirthParts(receipt.pidBirth)) return false;
  var current = $.NSRunningApplication.runningApplicationWithProcessIdentifier(receipt.pid);
  if (!current || (current.isNil && current.isNil()) || current.isTerminated) return true;
  var started = (birth || finderProcessBirth)(receipt.pid);
  return finderBirthParts(started) !== null && started !== receipt.pidBirth;
}

// Three slow AXCannotComplete responses authorize one recovery of this exact
// Finder incarnation. A PID alone cannot carry timeout evidence across launches.
function ensureFinderAX(api, clock) {
  var target, original, receipt, code, timeouts = 0, birth = api.birth || finderProcessBirth;
  function failure(message, identityReason) {
    return Object.assign(new Error('Finder AX ' + message), { code: code, attribute: 'AXWindows', finderAX: true, identityReason: identityReason });
  }
  function identity(value) {
    var pid = runningPid(value);
    if (!value) throw failure('process identity unavailable', 'target-unavailable');
    if (runningBundle(value) !== 'com.apple.finder') throw failure('process identity unavailable', 'bundle-mismatch');
    if (!(pid > 0) || !isFinite(pid) || Math.floor(pid) !== pid) throw failure('process identity unavailable', 'pid-invalid');
    var pidBirth = birth(pid);
    if (!finderBirthParts(pidBirth)) throw failure('process identity unavailable', 'start-unavailable');
    return { pid: pid, pidBirth: pidBirth };
  }
  function same(value, expected) {
    var actual = identity(value);
    if (actual.pid !== expected.pid) throw failure('process changed during probes or before relaunch', 'pid-changed');
    if (actual.pidBirth !== expected.pidBirth) throw failure('process changed during probes or before relaunch', 'start-changed');
    if (value.isTerminated) throw failure('process changed during probes or before relaunch', 'terminated');
    return value;
  }
  for (var attempt = 0; attempt < 3; attempt++) {
    clock.check();
    target = api.application();
    if (!receipt) { receipt = identity(target); original = target; }
    same(target, receipt);
    var started = clock.now();
    code = api.probe(target, 0.5);
    var probeMs = clock.now() - started;
    clock.check();
    same(api.application(), receipt);
    if (code === 0) return target;
    if (code === -25204 && probeMs >= 400) timeouts++;
    if (attempt < 2) clock.wait(100);
  }
  if (timeouts !== 3) throw failure('probe failed: ' + code);
  clock.check();
  var current = same(api.application(), receipt);
  var deadline = clock.now() + 30000;
  clock.emit({ stage: 'finder-relaunch', finderRelaunch: { reason: 'three AXWindows timeouts', pid: receipt.pid, pidBirth: receipt.pidBirth } });
  current = same(api.application(), receipt);
  clock.check();
  current = same(api.application(), receipt);
  if (!current.forceTerminate) throw failure('force termination refused');
  while (clock.now() < deadline) {
    clock.check();
    var exited = (api.exited || finderOriginalExited)(original, receipt, birth) === true;
    target = api.application();
    if (exited && target && runningPid(target) !== receipt.pid) {
      var successor = identity(target);
      if (target.isTerminated) throw failure('process changed during probes or before relaunch', 'terminated');
      var nextBirth = finderBirthParts(successor.pidBirth), previousBirth = finderBirthParts(receipt.pidBirth);
      if (nextBirth[0] < previousBirth[0] || nextBirth[0] === previousBirth[0] && nextBirth[1] <= previousBirth[1])
        throw failure('successor start time unconfirmed');
      if (clock.now() >= deadline) break;
      code = api.probe(target, Math.min(0.5, (deadline - clock.now()) / 1000));
      clock.check();
      same(api.application(), successor);
      if (!(api.exited || finderOriginalExited)(original, receipt, birth)) throw failure('original exit unconfirmed');
      if (code === 0 && clock.now() <= deadline) {
        clock.emit({ stage: 'finder-recovered', finderRecovery: { originalExitConfirmed: true,
          fromPid: receipt.pid, fromPidBirth: receipt.pidBirth, toPid: successor.pid, toPidBirth: successor.pidBirth } });
        return target;
      }
    }
    var remaining = deadline - clock.now();
    if (remaining > 0) clock.wait(Math.min(100, remaining));
  }
  throw failure('did not answer within thirty seconds after relaunch; original exit or successor unconfirmed');
}

function probeFinderAX(target, seconds) {
  var app = $.AXUIElementCreateApplication(runningPid(target)), value = Ref();
  $.AXUIElementSetMessagingTimeout(app, seconds);
  var code = Number($.AXUIElementCopyAttributeValue(app, $('AXWindows'), value));
  if (code !== 0) return code;
  var windows = ObjC.castRefToObject(value[0]);
  return windows && !(windows.isNil && windows.isNil()) ? 0 : -25205;
}

function finderMenuDiagnostics(items, api) {
  var commands = { 'New Finder Window': 'new-window', 'Go to Folder…': 'go-to-folder', 'Go to Folder...': 'go-to-folder' };
  return items.reduce(function (result, item) {
    var title = api.text(item, 'AXTitle');
    if (Object.prototype.hasOwnProperty.call(commands, title))
      result.push({ command: commands[title], enabled: api.enabled(item) ? 1 : 0 });
    return result;
  }, []);
}

function roleReadFields(detail) {
  var fields = [];
  if (!detail) return fields;
  if (typeof detail.axCode === 'number' && isFinite(detail.axCode) && Math.floor(detail.axCode) === detail.axCode)
    fields.push('axCode=' + detail.axCode);
  if ([0, -25212, -25202, 'other'].indexOf(detail.roleReadCode) !== -1) fields.push('roleReadCode=' + detail.roleReadCode);
  if (['nil', 'empty', 'known-nonwindow', 'other-string', 'nonstring'].indexOf(detail.roleState) !== -1)
    fields.push('roleState=' + detail.roleState);
  if (['AXApplication', 'AXSystemWide', 'AXWindow', 'AXSheet', 'AXDrawer', 'AXDialog', 'AXGroup', 'AXButton', 'AXScrollArea', 'AXUnknown'].indexOf(detail.roleKnown) !== -1)
    fields.push('roleKnown=' + detail.roleKnown);
  if (['cf-string', 'other', 'unavailable'].indexOf(detail.roleNativeType) !== -1) fields.push('roleNativeType=' + detail.roleNativeType);
  ['roleNativeWindowEqual', 'roleDeepWindowEqual'].forEach(function (key) {
    if (['yes', 'no', 'unavailable'].indexOf(detail[key]) !== -1) fields.push(key + '=' + detail[key]);
  });
  return fields;
}

function windowInventoryError(message, reason, count, index, detail) {
  var fields = ['reason=' + reason];
  if (typeof count === 'number' && isFinite(count)) fields.push('count=' + count);
  if (index !== undefined) fields.push('index=' + index);
  if (detail) {
    if (detail.duplicateIndex !== undefined) fields.push('duplicateIndex=' + detail.duplicateIndex);
    if (['AXWindow', 'AXSheet', 'AXDialog', 'AXGroup', 'AXButton'].indexOf(detail.role) !== -1) fields.push('role=' + detail.role);
    fields = fields.concat(roleReadFields(detail));
  }
  return Object.assign(new Error(message + ' [' + fields.join(' ') + ']'), { finderFailureReason: 'inventory-unconfirmed' });
}

function finderStaticFailure(error) {
  function field(key) { try { return error == null ? undefined : error[key]; } catch (ignored) { return undefined; } }
  var messages = {
    'Finder baseline role ledger ownership unconfirmed': 'ledger-unconfirmed',
    'Finder pre-action baseline role inventory changed': 'baseline-changed',
    'Finder previous window absent from inventory': 'previous-absent',
    'Finder window appeared before New Finder Window': 'window-before-new-command',
    'New Finder fixture window ambiguous': 'new-window-ambiguous',
    'New Finder fixture window unconfirmed': 'new-window-unconfirmed',
    'New Finder fixture window identity changed': 'new-window-identity-changed',
    'Foreign Finder dialog; folder setup refused': 'foreign-dialog',
    'Foreign Finder Go to Folder panel; setup refused': 'foreign-folder-panel',
    'Finder Go to Folder sheet unconfirmed': 'folder-panel-unconfirmed',
    'Finder Go to Folder sheet still open after submission': 'folder-panel-submit-unconfirmed',
    'Finder folder sheet identity changed': 'folder-panel-identity-changed',
    'Finder folder sheet controls ambiguous': 'folder-panel-controls-ambiguous',
    'Finder folder sheet exceeds bounded search': 'folder-panel-search-limit',
    'Finder folder sheet cancellation unavailable': 'folder-panel-cancel-unavailable',
    'Finder folder sheet cleanup unconfirmed': 'folder-panel-cleanup-unconfirmed',
    'Finder folder keyboard target unconfirmed': 'folder-panel-keyboard-unconfirmed',
    'Finder folder path value unconfirmed': 'folder-path-unconfirmed',
    'Finder fixture navigation unconfirmed': 'navigation-unconfirmed',
    'Finder probe deadline reached': 'probe-deadline',
    'Finder folder window vanished': 'window-vanished',
    'Finder folder window lost focus': 'window-focus-lost',
    'Finder folder focus changed during validation': 'window-focus-changed',
    'Finder focused element ancestry unconfirmed': 'focused-ancestry-unconfirmed',
    'Fixture needs the File menu': 'menu-unavailable', 'Fixture needs the Go menu': 'menu-unavailable',
    'Fixture menu item unavailable or ambiguous': 'menu-item-unavailable',
    'Fixture opening interrupted before identity was recorded': 'opening-interrupted',
    'Finder fixture window ownership unconfirmed': 'fixture-ownership-unconfirmed',
    'Finder extra window ownership unconfirmed': 'extra-window-unconfirmed',
    'Finder replacement window ownership unconfirmed': 'extra-window-unconfirmed',
    'Finder replacement window identity changed': 'fixture-identity-changed',
    'Finder replacement window is still open': 'fixture-still-open',
    'Finder fixture identity changed': 'fixture-identity-changed',
    'Finder fixture window is still open': 'fixture-still-open',
    'Finder dialog present; fixture cleanup refused': 'dialog-present',
    'Fixture cancellation target is not an observed menu': 'menu-cancel-target-unconfirmed',
    'Fixture menu cancellation failed; Escape refused': 'menu-cancel-failed',
    'File-menu cancellation lost the app identity': 'cancellation-app-identity-lost'
  };
  var message = field('message'), name = field('name'), code = field('code'), attribute = field('attribute');
  var reason = typeof message === 'string' && Object.prototype.hasOwnProperty.call(messages, message) ? messages[message] : 'unclassified';
  if (field('finderFailureReason') === 'inventory-unconfirmed') reason = 'inventory-unconfirmed';
  else if (typeof code === 'number' && (code === 0 || code >= -25214 && code <= -25200 && code === Math.floor(code)) &&
      ['AXWindows', 'AXFocusedWindow', 'AXRole', 'AXValue', 'AXMenuBar', 'AXChildren', 'AXTitle', 'AXSubrole', 'AXParent', 'AXSheets', 'AXFocusedUIElement', 'AXEnabled', 'AXCloseButton'].indexOf(attribute) !== -1)
    reason = 'ax-read-failed';
  var pressCode = typeof message === 'string' && /^AX fixture press failed: (-?\d{1,8})$/.exec(message);
  if (pressCode) { reason = 'ax-press-failed'; if (code === undefined) code = Number(pressCode[1]); }
  var writeCode = typeof message === 'string' && /^Finder folder AXValue failed: (-?\d{1,8})$/.exec(message);
  if (writeCode) { reason = 'ax-write-failed'; if (code === undefined) code = Number(writeCode[1]); }
  var cancelCode = typeof message === 'string' && /^Finder folder sheet cancellation failed: (-?\d{1,8})$/.exec(message);
  if (cancelCode) { reason = 'folder-panel-cancel-failed'; if (code === undefined) code = Number(cancelCode[1]); }
  var names = ['Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'URIError', 'EvalError',
    'NSInvalidArgumentException', 'NSRangeException', 'NSInternalInconsistencyException', 'NSUnknownKeyException', 'NSGenericException'];
  var result = { failureReason: reason,
    errorName: name === undefined ? 'unavailable' : names.indexOf(name) !== -1 ? name : 'other',
    errorCode: code === undefined ? 'unavailable' : typeof code === 'number' &&
      (code === 0 || code >= -25214 && code <= -25200 && code === Math.floor(code)) ? code : 'other' };
  if (reason === 'baseline-changed') {
    var phase = field('phase');
    if (['pre-press', 'poll', 'validate', 'cleanup'].indexOf(phase) !== -1) result.phase = phase;
    ['baselineCount', 'currentCount', 'missingIndex', 'scrollAreasBaseline', 'scrollAreasMatched'].forEach(function (key) {
      var value = field(key);
      if (typeof value === 'number' && isFinite(value) && value >= 0 && value <= 9007199254740991 && Math.floor(value) === value) result[key] = value;
    });
    if (field('missingRole') === 'AXWindow') result.missingRole = 'AXWindow';
  }
  return result;
}

function finderMissingFailure(reason) {
  return { failureReason: reason, errorName: 'unavailable', errorCode: 'unavailable' };
}

function finderRoleLedger(receipt, api) {
  if (!receipt || receipt.schema !== 'finder-role-baseline-v1' || !Array.isArray(receipt.baseline) || !Array.isArray(receipt.created) ||
      receipt.baseline.some(function (entry, index) {
        return !entry || !entry.reference || ['AXWindow', 'AXScrollArea'].indexOf(entry.role) === -1 ||
          receipt.baseline.slice(0, index).some(function (other) { return api.equal(entry.reference, other.reference); });
      }) || receipt.created.some(function (item, index) {
        return !item || receipt.baseline.some(function (entry) { return api.equal(entry.reference, item); }) ||
          receipt.created.slice(0, index).some(function (other) { return api.equal(item, other); });
      })) throw new Error('Finder baseline role ledger ownership unconfirmed');
  return receipt;
}

function finderBaselineChange(current, receipt, api, phase) {
  for (var index = 0; index < receipt.baseline.length; index++) {
    var entry = receipt.baseline[index];
    // Finder can replace the desktop scroll area when a window opens. Only
    // baseline windows have a persistent identity that setup must preserve.
    if (entry.role !== 'AXWindow') continue;
    var matches = current.filter(function (item) { return api.equal(item.reference, entry.reference); });
    if (matches.length !== 1 || matches[0].role !== 'AXWindow')
      return Object.assign(new Error('Finder pre-action baseline role inventory changed'), finderScrollAreaCounts(current, receipt, api), {
        phase: phase, baselineCount: receipt.baseline.length, currentCount: current.length,
        missingRole: 'AXWindow', missingIndex: index
      });
  }
  return null;
}

function finderScrollAreaCounts(current, receipt, api) {
  var baseline = receipt.baseline.filter(function (entry) { return entry.role === 'AXScrollArea'; });
  return { scrollAreasBaseline: baseline.length, scrollAreasMatched: baseline.filter(function (entry) {
    return current.some(function (item) { return item.role === 'AXScrollArea' && api.equal(entry.reference, item.reference); });
  }).length };
}

// Scroll areas are inert, regardless of their number or identity. They never
// become fixture candidates. Reject malformed inventories before using them.
function finderRoleInventory(app, api, receipt, phase) {
  if (receipt) finderRoleLedger(receipt, api);
  var windows = api.windows(app), message = 'Finder fixture window inventory unconfirmed', result = [];
  if (!Array.isArray(windows)) throw windowInventoryError(message, 'malformed-list');
  windows.forEach(function (item, index) {
    if (!item) throw windowInventoryError(message, 'missing-element', windows.length, index);
    if (!api.equal(item, item)) throw windowInventoryError(message, 'failed-self-identity', windows.length, index);
    windows.slice(0, index).forEach(function (other, otherIndex) {
      if (api.equal(item, other)) throw windowInventoryError(message, 'duplicate-identity', windows.length, index, { duplicateIndex: otherIndex });
    });
    var panel = receipt && receipt.folderPanel;
    if (panel && panel.reference && (api.equal(item, panel.reference) ||
        (panel.sheetGeometry && api.text(item, 'AXRole') === 'AXSheet' && api.finderPanelMatches &&
         api.finderPanelMatches(panel.window, item, panel)))) {
      if (!api.finderPanelMatches || !api.finderPanelMatches(panel.window, item, panel))
        throw new Error('Finder folder sheet identity changed');
      return;
    }
    // A second GoToWindow is foreign even if the retained panel just closed.
    // Never count it as another candidate for the fixture window.
    if (panel && panel.reference && api.text(item, 'AXIdentifier') === 'GoToWindow')
      throw new Error('Foreign Finder Go to Folder panel; setup refused');
    var detail = {}, role = api.finderRole ? api.finderRole(item, detail) : null;
    if (['AXWindow', 'AXScrollArea'].indexOf(role) === -1) {
      // Finder can put an unrelated AX element in AXWindows after the agent runs: its
      // name editor, an application-parented text field (GFN1). Setup still needs the
      // strict census. Cleanup already has a creation ledger, and the end read only
      // looks for the retained window itself (fnd1).
      if ((phase === 'cleanup-inventory' && receipt || phase === 'end-inventory') && detail.roleReadCode === 0 &&
          detail.roleNativeType === 'cf-string' && detail.roleNativeWindowEqual === 'no' &&
          !(receipt && receipt.created.some(function (window) { return api.equal(item, window); }))) return;
      throw windowInventoryError(message, 'non-window-or-stale', windows.length, index, detail);
    }
    result.push({ reference: item, role: role });
  });
  if (receipt && phase !== 'cleanup-inventory') {
    var changed = finderBaselineChange(result, receipt, api, phase);
    if (changed) throw changed;
  }
  return result;
}

// A step has one start and one terminal diagnostic, even when a nested AX call
// throws. The clock's diagnostic sink is local stderr, never the receipt sink.
function finderStep(clock, name, operation, confirmed) {
  var started = clock && clock.now ? clock.now() : Date.now();
  function report(outcome) {
    if (!clock || !clock.debugStep) return;
    try { clock.debugStep(name, outcome, Math.max(0, (clock.now ? clock.now() : Date.now()) - started)); } catch (_) {}
  }
  report('start');
  try { var result = operation(); report(confirmed && !confirmed(result) ? 'unconfirmed' : 'ok'); return result; }
  catch (error) { report('failed'); throw error; }
}

// Measure from submit returning to an observed panel close. Five seconds is
// the reporting deadline; the 15 s recovery cap is provisional, pending live
// close-time samples. Recovery only reads, never resubmits or dismisses.
function waitForFinderFolderDismiss(window, sheet, app, api, clock, validateWindow) {
  var started = clock.now(), deadlineMs = 5000, hardCapMs = 15000, waitReason = 'error';
  try {
    while (true) {
      clock.check();
      validateWindow();
      // Use the receipt-bound presence check, including AXWindow panels and
      // geometry-bound sheets whose AX references Finder may re-vend.
      var present = api.finderPanelExists(sheet);
      try { api.finderFolderGuard(app, window, present ? sheet : null); }
      catch (error) {
        // A panel may close during the guard. Accept only this identity race,
        // after a second absence read and a full guard with no panel allowed.
        if (!present || error.message !== 'Finder folder sheet identity changed' || api.finderPanelExists(sheet)) throw error;
        present = false;
        api.finderFolderGuard(app, window, null);
      }
      validateWindow();
      var elapsed = Math.max(0, clock.now() - started);
      if (!present) { waitReason = 'closed'; return; }
      if (elapsed >= hardCapMs) {
        waitReason = 'deadline';
        throw new Error('Finder Go to Folder sheet still open after submission');
      }
      clock.wait(Math.min(100, hardCapMs - elapsed));
    }
  } finally {
    // Diagnostics cannot change success or replace the original wait failure.
    try {
      var elapsedMs = Math.max(0, clock.now() - started);
      if (clock.emit) clock.emit({ stage: 'finder-folder-dismiss', finderFolderWait: {
        waitReason: waitReason, elapsedMs: elapsedMs, deadlineMs: deadlineMs, hardCapMs: hardCapMs, late: elapsedMs > deadlineMs
      } });
    } catch (_) {}
  }
}

// LaunchServices cannot address the window we own. Use one explicit new-window
// command and navigate only its retained AX reference. Location and action
// completion are separate observations; neither grants window ownership.
function finderCreationNumber(witness, createdAtMs, pid, now) {
  if (!witness || witness.schema !== 'finder-sampler-witness/1' || witness.pid !== pid || !(pid > 0) ||
      !(createdAtMs > 0) || witness.createdAtMs !== createdAtMs || !(witness.observedFromMs < createdAtMs) ||
      !(witness.sampledAtMs > createdAtMs) || witness.sampledAtMs > now || now - witness.sampledAtMs > 2000 ||
      !Array.isArray(witness.windows) || witness.windows.length > 128) return null;
  var ids = [];
  if (witness.windows.some(function (item) {
    if (!item || item.pid !== pid || !(item.id > 0) || Math.floor(item.id) !== item.id || ids.indexOf(item.id) !== -1 ||
        !(item.firstSeenAtMs >= witness.observedFromMs) || item.firstSeenAtMs > witness.sampledAtMs) return true;
    ids.push(item.id); return false;
  })) return null;
  var additions = witness.windows.filter(function (item) { return item.firstSeenAtMs > createdAtMs; });
  if (additions.length > 1) throw new Error('New Finder fixture window ambiguous');
  return additions.length === 1 ? additions[0].id : null;
}

function sweepFinderLeftovers(app, api, clock) {
  function candidates(windows) {
    return windows.reduce(function (result, window) {
      var title;
      try { title = api.text(window, 'AXTitle'); }
      catch (error) {
        if (error.code === -25202 || error.code === -25205) return result;
        throw error;
      }
      if (title.length === 31 && /^Files-[0-9a-f]{8}-[0-9a-f]{16}$/.test(title) && api.finderRole(window) !== 'AXScrollArea')
        result.push({ window: window, title: title });
      return result;
    }, []);
  }
  function same(a, b) { return a.title === b.title && api.equal(a.window, b.window); }
  var initial = candidates(api.windows(app)), pressed = [];
  if (!initial.length) return false;
  initial.forEach(function (entry) {
    function validate() {
      if (candidates(api.windows(app)).filter(function (current) { return same(current, entry); }).length !== 1 ||
          api.finderRole(entry.window) !== 'AXWindow')
        throw new Error('Finder leftover window identity changed');
    }
    if (api.finderRole(entry.window) !== 'AXWindow') return;
    try {
      api.closeButton(entry.window, validate, true, app);
      pressed.push(entry);
    } catch (error) {
      // A failed or stale press may still have closed the window. Check below.
      clock.check();
    }
  });
  var windows = api.windows(app);
  function listed(entry) { return windows.some(function (window) { return api.equal(window, entry.window); }); }
  for (var attempt = 0; attempt < 10 && pressed.some(listed); attempt++) {
    clock.wait(100);
    windows = api.windows(app);
  }
  var notes = pressed.filter(function (entry) { return !listed(entry); })
    .map(function (entry) { return { title: entry.title, status: 'closed' }; });
  candidates(windows).forEach(function (entry) { notes.push({ title: entry.title, status: 'remaining' }); });
  if (notes.length) api.emit({ stage: 'finder-leftovers', finderLeftovers: notes });
  return true;
}

function openFinderFolder(request, app, previous, api, clock, retain) {
  if (request.finderLeftoverSweep && sweepFinderLeftovers(app, api, clock)) previous = api.focused(app);
  var before = finderStep(clock, 'baseline', function () { return finderRoleInventory(app, api); }), window, sheet, requested = false;
  // These references stay inside this helper. The temporal addition requires
  // exclusive Finder setup; inventory and the menu action are separate calls.
  request.finderOwnership = { schema: 'finder-role-baseline-v1', baseline: before, created: [], documentless: [] };
  if (previous && !before.some(function (item) { return api.equal(item.reference, previous); })) throw new Error('Finder previous window absent from inventory');
  function candidates(phase) {
    var entries = finderRoleInventory(app, api, request.finderOwnership, phase);
    request.finderScrollAreas = finderScrollAreaCounts(entries, request.finderOwnership, api);
    return entries.filter(function (item) {
      return item.role === 'AXWindow' && !before.some(function (other) { return api.equal(item.reference, other.reference); });
    }).map(function (item) { return item.reference; });
  }
  function unopened() {
    clock.check();
    if (candidates('pre-press').length) throw new Error('Finder window appeared before New Finder Window');
    api.finderFolderGuard(app, null, null);
    if (candidates('pre-press').length) throw new Error('Finder window appeared before New Finder Window');
  }
  function validateWindow() {
    clock.check();
    var fresh = candidates('validate');
    if (fresh.length !== 1 || !api.equal(fresh[0], window)) throw new Error('New Finder fixture window identity changed');
    if (request.finderOwnership.windowNumber !== undefined && api.windowNumber(window, app) !== request.finderOwnership.windowNumber)
      throw new Error('Finder fixture identity changed');
  }
  function validate() {
    validateWindow();
    var panelReceipt = request.finderOwnership.folderPanel;
    api.finderFolderGuard(app, window, sheet, panelReceipt);
    if (!sheet && panelReceipt && panelReceipt.reference) sheet = panelReceipt.reference;
    validateWindow();
  }
  try {
  unopened();
  // The menu can wait while it opens. Check again at the command's AXPress.
  requested = true;
  finderStep(clock, 'new-window-command', function () {
    if (request.finderAdoption) {
      request.finderOwnership.createdAtMs = clock.now();
      clock.emit({ stage: 'finder-creation-start', finderCreatedAtMs: request.finderOwnership.createdAtMs });
    }
    try { api.fileMenu(app, ['New Finder Window'], unopened, true, true); }
    finally {
      // The sampler is independent of AXRole. Record the new number even when
      // the following inventory or navigation fails before retaining an AX ref.
      if (request.finderAdoption && clock.finderObservation) {
        var deadline = clock.now() + 2000, witness, createdNumber;
        do {
          clock.emit({ stage: 'finder-creation-poll', finderCreatedAtMs: request.finderOwnership.createdAtMs });
          clock.wait(100);
          witness = clock.finderObservation();
          createdNumber = finderCreationNumber(witness, request.finderOwnership.createdAtMs, api.processId(app), clock.now());
          if (createdNumber) {
            request.finderOwnership.creationWitness = witness;
            request.finderOwnership.windowNumber = createdNumber;
            clock.emit({ stage: 'finder-creation-recorded', finderCreatedAtMs: witness.createdAtMs, windowNumber: createdNumber });
            break;
          }
        } while (clock.now() < deadline);
        if (!request.finderOwnership.creationWitness) throw new Error('New Finder fixture window unconfirmed');
      }
    }
  });
  finderStep(clock, 'new-window-retain', function () {
    var deadline = clock.now() + 5000;
    while (clock.now() < deadline) {
      clock.check();
      var fresh = candidates('poll');
      if (fresh.length > 1) throw new Error('New Finder fixture window ambiguous');
      if (fresh.length === 1) {
        window = fresh[0];
        request.finderOwnership.created.push(window);
        // Capture only Finder's known documentless default. Folder names never
        // authorize this fallback, even when they were read at creation.
        if (!api.text(window, 'AXDocument') && !api.text(window, 'AXURL')) {
          var title = api.text(window, 'AXTitle');
          if (title === 'Recents') request.finderOwnership.documentless.push({ reference: window, title: title });
        }
        retain(window);
        if (clock.emit) clock.emit(Object.assign({ stage: 'finder-window-retained', referenceExported: false }, request.finderScrollAreas));
        break;
      }
      api.finderFolderGuard(app, null, null);
      clock.wait(100);
    }
    if (!window) throw new Error('New Finder fixture window unconfirmed');
  });
  validate();
  var panel = request.finderOwnership.folderPanel = { window: window, attempted: false };
  finderStep(clock, 'folder-panel-command', function () {
    api.menu(app, 'Go', ['Go to Folder…', 'Go to Folder...'], validate, true, true, function () {
      validate();
      panel.commandWindowConfirmed = true;
      panel.attempted = true;
    });
  });
  finderStep(clock, 'folder-panel-bind', function () {
    var deadline = clock.now() + 5000;
    while (clock.now() < deadline) {
      sheet = api.folderSheet(window, app, panel);
      validate();
      if (sheet) break;
      clock.wait(100);
    }
    if (!sheet) throw new Error('Finder Go to Folder sheet unconfirmed');
    validate();
  });
  // Once navigation starts, a lost document cannot revive the default-title
  // fallback. Cleanup must then prove the fixture location.
  finderStep(clock, 'folder-submit', function () {
    api.submitFolder(window, sheet, request.target, validate, function () { request.finderOwnership.documentless = []; });
  });
  finderStep(clock, 'folder-dismiss', function () {
    if (api.finderPanelExists) waitForFinderFolderDismiss(window, sheet, app, api, clock, validateWindow);
  });
  if (clock.emit) clock.emit({ stage: 'finder-folder-submitted', target: request.target });
  return window;
  } catch (error) {
    // An AXPress can take effect and still return an error. Retain its panel
    // before recovery, even when setup never reached the polling loop.
    var attemptedPanel = request.finderOwnership.folderPanel;
    if (attemptedPanel && attemptedPanel.attempted && !attemptedPanel.reference) {
      try { api.folderSheet(window, app, attemptedPanel); } catch (_) {}
    }
    if (requested) error.finderWindowRequested = true;
    throw error;
  }
}

function inheritReadyCondition(target, app, api, control) {
  if (!target) return null;
  // DeviceHub after open -g can run for tens of seconds with isFinishedLaunching
  // still false (2026-10-11: 34 s, one unchanged pid). A booted simulator plus
  // this live viewer process is the readiness the task can actually observe.
  if (control && control.simulatorBooted === true) return 'simulator-booted';
  var finished = !!target.isFinishedLaunching;
  var focused = !!(api.focused && api.focused(app));
  var hasWindow = !!(api.mainWindow && api.mainWindow(app));
  if (!hasWindow && api.windowCount) hasWindow = api.windowCount(app) > 0;
  if (finished && focused) return 'focused-window';
  if (finished && hasWindow) return 'window';
  return null;
}

function quitFixtureApplication(pid, bundle, application, clock) {
  var started = clock.now(), accepted = false, finishedLaunching;
  pid = Number(pid);
  function identity(target) {
    var actualPid = runningPid(target), actualBundle = runningBundle(target);
    // AppKit reports -1 once a looked-up process is exiting or the property is
    // stale. The lookup was by the launched pid, so keep that identity when the
    // bundle still matches (2026-10-11: pid -1 vs 89311, DeviceHub still up).
    if (actualPid === -1) actualPid = pid;
    finishedLaunching = !!target.isFinishedLaunching;
    // An empty identifier counts only when the process runs from the expected app's own bundle:
    // a reused PID belongs to some other program, which cleanup must never quit.
    var sameBundle = actualBundle ? actualBundle === bundle : !!(clock.sameApp && clock.sameApp(target, bundle));
    if (actualPid !== pid || !sameBundle) {
      throw new Error('Launched app identity changed; quit refused (pid ' + actualPid + ' vs ' + pid +
        ', bundle ' + actualBundle + ' vs ' + bundle + ')');
    }
    if (clock.startedAtMs > 0 && !launchedByThisRun(target)) throw new Error('Launched app start time changed; quit refused');
  }
  var windowless, wordForceQuitAtMs;
  function receipt(reason) {
    var wait = { reason: reason, accepted: accepted, elapsedMs: clock.now() - started, finishedLaunching: finishedLaunching };
    if (windowless) wait.windowless = windowless;
    if (wordForceQuitAtMs && reason === 'force-terminated-windowless') wait.wordForceQuitAtMs = wordForceQuitAtMs;
    clock.emit({ stage: 'quit', quitWait: wait });
  }
  // The exact process this run launched: its pid and bundle, and the launch time the setup recorded.
  function launchedByThisRun(target) {
    var date = target.launchDate;
    return clock.startedAtMs > 0 && !!date && !(date.isNil && date.isNil()) &&
      Math.abs(Number(date.timeIntervalSince1970) * 1000 - clock.startedAtMs) < 1;
  }
  function force(reason) {
    if (clock.check) clock.check();
    if (bundle === 'com.microsoft.Word' && launchedByThisRun(target) && clock.reporterAbsent && clock.reporterAbsent()) {
      validateProcess();
      wordForceQuitAtMs = clock.now();
    }
    if (!target.forceTerminate) { receipt('deadline'); throw new Error('Launched app refused force termination after thirty seconds'); }
    var forcedAt = clock.now();
    while (clock.now() - forcedAt < 5000) {
      target = application();
      if (!target) { receipt(reason); return true; }
      identity(target);
      clock.wait(100);
    }
    receipt('deadline');
    throw new Error('Launched app still running five seconds after force termination');
  }
  var office = /^com\.microsoft\.(Word|Excel|Powerpoint)$/.test(bundle);
  // Word took longer than 30 s to exit after it accepted a quit (sweep1, 2026-12-24), and the kept lock ended the round. Office
  // gets 90 s. Only the wait is longer: the exact process still has to be gone.
  var limit = office ? 90000 : 30000;
  if (clock.check) clock.check();
  var target = application();
  if (!target) { receipt('already-exited'); return true; }
  identity(target);
  if (clock.prepareCleanup) clock.prepareCleanup(validateProcess);
  var discard = clock.prepareDiscard ? clock.prepareDiscard(validateProcess) : null;
  function validateProcess() {
    if (clock.check) clock.check();
    var current = application();
    if (!current) throw new Error('Launched app exited during sheet validation');
    identity(current);
  }
  // NSRunningApplication.terminate requests an ordinary quit. Acceptance does
  // not mean the process has exited, especially while Office is still starting.
  if (clock.check) clock.check();
  validateProcess();
  accepted = !!target.terminate;
  if (!accepted) { receipt('refused'); throw new Error('Launched app refused quit'); }
  while (true) {
    if (clock.check) clock.check();
    target = application();
    if (!target) { receipt('exited'); return true; }
    identity(target);
    if (discard) discard(validateProcess);
    // Word ignored a quit with no windows left after its fixture's Don't Save sheet was answered (2026-10-18, by hand: AX
    // press, terminate, then forceTerminate). With no window there is no document to recover, so after ten seconds the exact
    // launched process is force-terminated. With any window, or an unproven launch time, Office keeps the stop below.
    if (office && clock.windowless && clock.now() - started >= 10000 && launchedByThisRun(target)) {
      windowless = clock.windowless(target);
      if (windowless && windowless.none === true) return force('force-terminated-windowless');
    }
    var remaining = limit - (clock.now() - started);
    if (remaining <= 0) break;
    clock.wait(Math.min(100, remaining));
  }
  // A launched app that accepted the quit and is still up after 30 s is stuck: TextEdit deadlocked in a save, and TextEdit and
  // Preview sat in a background menu (2026-10-16). This run launched it with only its fixtures, so it is force-terminated by
  // the same pid and bundle. Word and Excel with a window keep the stop, because a forced end leaves recovery files that
  // broke later runs.
  if (office) {
    receipt('deadline');
    throw new Error('Launched app quit unconfirmed after ninety seconds (normal quit accepted; finishedLaunching=' + finishedLaunching + ')');
  }
  return force('force-terminated');
}

// Word leaves anonymous, off-screen layer-zero surfaces even after closing
// its last document. CG omits kCGWindowIsOnscreen for off-screen entries.
// AX windows are always counted independently, including while hidden.
function wordCGWindow(window) {
  return !!(window.kCGWindowIsOnscreen || window.kCGWindowName || window.AXTitle || window.AXDocument);
}

// macOS 27 can draw a sheet in a separate, anonymous on-screen shell.
// Bind the actual AX save sheet to one CG row, including off-screen rows.
// A rectangle alone never establishes ownership of a sheet.
function wordWindowsClear(rows, documentNumber, sheet, api) {
  var others = rows.filter(function (row) { return Number(row.kCGWindowNumber) !== documentNumber; });
  var visible = others.filter(wordCGWindow);
  if (!visible.length || !sheet) return !visible.length;
  var direct = api.read(sheet, 'AXWindowNumber');
  var number = direct && Number(ObjC.unwrap(direct)), frame = !number && api.frame(sheet);
  var matches = others.filter(function (row) {
    if (number) return Number(row.kCGWindowNumber) === number;
    var b = row.kCGWindowBounds;
    return frame && b && b.X === frame.x && b.Y === frame.y && b.Width === frame.width && b.Height === frame.height;
  });
  if (matches.length !== 1) return false;
  var inner = matches[0];
  if (visible.length !== 1) return false;
  if (visible[0] === inner) return true;
  var shell = visible[0], outer = shell.kCGWindowBounds, bounds = inner.kCGWindowBounds;
  function valid(b) {
    return b && [b.X, b.Y, b.Width, b.Height].every(function (v) { return typeof v === 'number' && isFinite(v); }) &&
      b.Width > 0 && b.Height > 0;
  }
  return shell.kCGWindowIsOnscreen && !shell.kCGWindowName && !shell.AXTitle && !shell.AXDocument &&
    valid(outer) && valid(bounds) && outer.X <= bounds.X && outer.Y <= bounds.Y &&
    outer.X + outer.Width >= bounds.X + bounds.Width && outer.Y + outer.Height >= bounds.Y + bounds.Height;
}

// Both AX and CG must be clear. An unreadable list counts as windows present.
function windowlessProcess(pid, wordFixture) {
  var app = $.AXUIElementCreateApplication(pid);
  $.AXUIElementSetMessagingTimeout(app, 0.5);
  var value = Ref(), code = Number($.AXUIElementCopyAttributeValue(app, $('AXWindows'), value));
  var list = code === 0 ? ObjC.castRefToObject(value[0]) : null;
  var axWindows = list ? Number(list.count) : -1;
  var raw = $.CGWindowListCopyWindowInfo(wordFixture ? $.kCGWindowListOptionAll : $.kCGWindowListOptionOnScreenOnly, $.kCGNullWindowID);
  var onScreen = raw && !(raw.isNil && raw.isNil()) ? ObjC.deepUnwrap(ObjC.castRefToObject(raw)).filter(function (window) {
    return Number(window.kCGWindowOwnerPID) === pid && Number(window.kCGWindowLayer) === 0 && (!wordFixture || wordCGWindow(window));
  }).length : -1;
  return { none: axWindows === 0 && onScreen === 0, axWindows: axWindows, onScreen: onScreen, axCode: code };
}

function officeDeadlineError(state) {
  var last = state.officeLastError;
  return Object.assign(new Error('Office fixture readiness timed out after thirty seconds; ' +
    (last ? 'last AX error ' + last.code + ' (' + last.attribute + ')' : 'no AX error; matching window absent')), { officeDeadline: true });
}

function waitForOfficeFixture(probe, state, clock) {
  if (!state.setup || state.actionTaken) throw new Error('Office startup wait requires untouched setup');
  var started = state.retryStarted === undefined ? clock.now() : state.retryStarted, reason = 'error';
  // Final identity validation uses setupRead after this waiter returns. Keep
  // the same deadline even when only the Office window poll needed retries.
  state.retryStarted = started;
  state.officeWaiting = true;
  state.officeDeadline = started + 30000;
  try {
    while (clock.now() < state.officeDeadline) {
      try {
        var ready = probe();
        if (clock.now() >= state.officeDeadline) break;
        if (ready) { reason = 'ready'; return true; }
      } catch (error) {
        if (error.officeDeadline) break;
        if ([-25204, -25205].indexOf(error.code) === -1) throw error;
        state.officeLastError = { code: error.code, attribute: error.attribute };
      }
      var remaining = state.officeDeadline - clock.now();
      if (remaining > 0) clock.wait(Math.min(100, remaining));
    }
    reason = 'deadline';
    throw officeDeadlineError(state);
  } finally {
    state.officeWaiting = false;
    delete state.officeDeadline;
    var last = state.officeLastError || {};
    state.launchWait = { reason: reason, setupCase: state.setupCase, elapsedMs: clock.now() - started, code: last.code, attribute: last.attribute };
    clock.emit({ stage: 'office-wait', launchWait: state.launchWait });
  }
}

function setupRead(operation, state, clock) {
  var lastError;
  function receipt(reason) {
    if (!lastError) return;
    state.readWait = { reason: reason, setupCase: state.setupCase, elapsedMs: clock.now() - state.retryStarted,
      code: lastError.code, attribute: lastError.attribute };
    clock.emit({ stage: 'read-wait', readWait: state.readWait });
  }
  while (true) {
    if (state && state.setup && !state.actionTaken && state.retryStarted !== undefined && clock.now() - state.retryStarted >= 30000) {
      lastError = state.retryError || officeDeadlineError(state); receipt('deadline'); throw lastError;
    }
    try { var value = operation(); receipt('ready'); return value; }
    catch (error) {
      if (!state || !state.setup || state.actionTaken || [-25204, -25205].indexOf(error.code) === -1) {
        if (lastError) lastError = error;
        receipt('error'); throw error;
      }
      if (state.retryStarted === undefined) state.retryStarted = clock.now();
      lastError = state.retryError = error;
      if (state.office) state.officeLastError = { code: error.code, attribute: error.attribute };
      state.retryWaitMs = clock.now() - state.retryStarted;
      var remaining = 30000 - (clock.now() - state.retryStarted);
      if (remaining <= 0) { receipt('deadline'); throw error; }
      var delay = Math.min(100, remaining), before = clock.now();
      clock.wait(delay);
      state.retryWaitMs = clock.now() - state.retryStarted;
      clock.emit({ stage: 'retry', code: error.code, waitMs: clock.now() - before,
        totalWaitMs: state.retryWaitMs, setupCase: state.setupCase });
    }
  }
}

function beginCleanup(state) {
  if (state.cleanup) return;
  state.cleanup = true;
  if (state.observation) {
    state.cleanupRetryStarted = state.observation.cleanupRetryStarted;
    state.cleanupRetryError = state.observation.cleanupRetryError;
  }
}

function cleanupRead(operation, state, clock) {
  var lastError, episode, transientStarted, receiptStarted;
  function currentEpisode() {
    // A close request may arrive during a ready-state observation or its wait.
    // Carry that episode's spent budget into cleanup instead of starting over.
    if (state.observation && !state.cleanup && clock.cleanupRequested()) {
      beginCleanup(state);
    }
    return state.cleanup ? state : state.observation;
  }
  function receipt(reason) {
    if (!lastError) return;
    var phase = state.cleanup ? 'cleanup' : 'observation', key = phase + 'ReadWait';
    state[key] = { reason: reason, setupCase: state.setupCase, elapsedMs: clock.now() -
      (receiptStarted === undefined ? episode.cleanupRetryStarted : receiptStarted),
      code: lastError.code, attribute: lastError.attribute };
    var event = { stage: phase + '-read-wait' }; event[key] = state[key]; clock.emit(event);
  }
  while (true) {
    episode = currentEpisode();
    if (episode.cleanupRetryStarted !== undefined && clock.now() - episode.cleanupRetryStarted >= 15000) {
      lastError = episode.cleanupRetryError; receipt('deadline'); throw lastError;
    }
    try { var value = operation(); episode = currentEpisode(); receipt('ready'); return value; }
    catch (error) {
      episode = currentEpisode();
      if (error.code !== -25204 && error.code !== -25205) {
        if (lastError || episode.cleanupRetryError) lastError = error;
        receipt('error'); throw error;
      }
      lastError = error;
      // Required window attributes can fail briefly while Office closes a document.
      // Keep this read's short budget separate from the existing busy-app episode.
      if (error.code === -25205) {
        if (transientStarted === undefined) transientStarted = clock.now();
      } else {
        if (episode.cleanupRetryStarted === undefined) episode.cleanupRetryStarted = clock.now();
        episode.cleanupRetryError = error;
      }
      var remaining = error.code === -25205 ? 3000 - (clock.now() - transientStarted) : 15000 - (clock.now() - episode.cleanupRetryStarted);
      receiptStarted = error.code === -25205 ? transientStarted : episode.cleanupRetryStarted;
      if (episode.cleanupRetryStarted !== undefined) remaining = Math.min(remaining, 15000 - (clock.now() - episode.cleanupRetryStarted));
      if (remaining <= 0) { receipt('deadline'); throw error; }
      var before = clock.now();
      state.readEpoch = (state.readEpoch || 0) + 1;
      clock.wait(Math.min(100, remaining));
      episode = currentEpisode();
      clock.emit({ stage: 'retry', phase: state.cleanup ? 'cleanup' : 'observation', code: error.code, waitMs: clock.now() - before,
        totalWaitMs: clock.now() - (error.code === -25205 ? transientStarted : episode.cleanupRetryStarted), setupCase: state.setupCase });
    }
  }
}

// This helper lives through the whole task, and a long-lived JXA host read an owned Excel process as gone while the same
// pid was alive (Office investigation, 2026-10-17). An empty bundle listing is looked up again by pid before the close is
// skipped, and a skipped close says so, so the parent confirms the exit with the kernel before counting it clean.
function cleanupTarget(listed, pid, bundle, byPid) {
  if (listed) return listed;
  var again = pid > 0 ? byPid(pid) : null;
  return again && runningBundle(again) === bundle ? again : null;
}

// Cancel only a run-launched process's own modal, using System Events rather
// than an Automation event addressed to the fixture app (especially Office).
function cancelFixtureDialogs(request, application, owned, api, clock) {
  if (request.launched !== true || request.running !== false) return;
  function validate() {
    if (clock.check) clock.check();
    var target = application(), date = target && target.launchDate;
    if (!(request.pid > 0) || request.pid !== Math.floor(request.pid) ||
        !(request.processStartedAtMs > 0) || !isFinite(request.processStartedAtMs) ||
        (request.startedAtMs > request.processStartedAtMs && !(request.launchedProcesses || []).some(function (receipt) {
          return receipt.pid === request.pid && receipt.bundle === request.bundle && receipt.processStartedAtMs === request.processStartedAtMs;
        })) || !target || target.isTerminated ||
        runningPid(target) !== request.pid || runningBundle(target) !== request.bundle || !date ||
        (date.isNil && date.isNil()) || Number(date.timeIntervalSince1970) * 1000 !== request.processStartedAtMs) {
      throw new Error('Fixture process identity or start time changed; dialog cleanup refused');
    }
  }
  validate();
  var events = Application('System Events'), started = clock.now(), cancelled = 0;
  function budget() {
    validate();
    if (clock.now() - started >= 3000) {
      if (request.bundle === 'com.microsoft.Word' && clock.emit) clock.emit({ stage: 'word-dialog-deadline',
        wordDialogDeadline: { pid: request.pid, bundle: request.bundle, processStartedAtMs: request.processStartedAtMs } });
      throw new Error('Fixture dialog cancellation unconfirmed; inspection deadline exceeded');
    }
  }
  function readBridge(read) {
    budget();
    try { return read(); }
    catch (error) { error.dialogReadFailure = true; throw error; }
  }
  function inventory() {
    validate();
    var processes = readBridge(function () { return events.applicationProcesses.whose({ unixId: request.pid })(); });
    if (processes.length !== 1 || Number(processes[0].unixId()) !== request.pid) throw new Error('System Events fixture process identity unconfirmed');
    budget();
    var windows = readBridge(function () { return processes[0].windows(); }), found = [];
    if (windows.length > 128) throw new Error('Fixture dialog inventory exceeded its bound');
    var names = windows.map(function (window) { return readBridge(function () { return window.name(); }); });
    windows.forEach(function (window, index) {
      budget();
      var role = readBridge(function () { return window.role(); }), subrole = readBridge(function () { return window.subrole(); }), name = names[index];
      if (['AXDialog', 'AXSystemDialog'].indexOf(role) !== -1 || ['AXDialog', 'AXSystemDialog'].indexOf(subrole) !== -1) {
        found.push({ element: window, name: name, key: JSON.stringify(['window', role, subrole, name]) });
        return;
      }
      var matches = owned.filter(function (item) {
        return api.exists(item.window) && api.matches(item.window, item.request, true) && api.text(item.window, 'AXTitle') === name;
      });
      if (!matches.length) return;
      if (names.filter(function (other) { return other === name; }).length !== 1) throw new Error('Owned sheet parent is ambiguous');
      // System Events exposes attached AXSheets even when AXSheets is absent
      // from the app's raw AX attributes (Word, 2026-10-17).
      readBridge(function () { return window.sheets(); }).forEach(function (sheet) {
        if (sheet.role() === 'AXSheet') found.push({ element: sheet, name: sheet.name(), parentWindow: name,
          key: JSON.stringify(['sheet', name, sheet.name()]) });
      });
    });
    validate();
    return found;
  }
  function inspect(dialog) {
    // Stream the identity before any tree read can exhaust the cleanup budget.
    clock.emit({ stage: 'fixture-dialog-inspection', dialogInspection: {
      app: request.app || request.bundle, window: dialog.name, parentWindow: dialog.parentWindow || '',
      elapsedMs: clock.now() - started } });
    var queue = [{ element: dialog.element, depth: 0 }], buttons = [], acknowledgments = [], titles = [], text = [], visited = 0;
    // Breadth first: inspect direct controls before descending into a style list.
    // E5 recorded six Style buttons, a Styles list, previews and a description.
    // Bound both queue growth and each bridge call, including very wide style lists.
    for (var index = 0; index < queue.length; index++) {
      budget();
      var item = queue[index], element = item.element;
      if (++visited > 4096 || item.depth > 16) throw new Error('Fixture Cancel inspection exceeded its bound (4096 elements, depth 16)');
      var role = readBridge(function () { return element.role(); });
      if (role === 'AXButton') {
        var title = readBridge(function () { return element.name(); }); titles.push(title);
        if (title === 'Cancel') buttons.push(element);
        if (title === 'OK') acknowledgments.push(element);
      }
      if (role === 'AXStaticText') {
        text.push(readBridge(function () { return element.name(); }), readBridge(function () { return element.value(); }));
      }
      if (index && ['AXSheet', 'AXDialog', 'AXSystemDialog'].indexOf(role) !== -1) continue;
      budget();
      var children = readBridge(function () { return element.uiElements(); });
      if (queue.length + children.length > 4096) throw new Error('Fixture Cancel inspection exceeded its bound (4096 elements)');
      children.forEach(function (child) { queue.push({ element: child, depth: item.depth + 1 }); });
    }
    var info = appDialogInfo({ title: dialog.name, subrole: 'AXDialog', buttons: titles, text: text }, request.app || request.bundle, request.refuseDialogs);
    if (info.stop || info.category !== 'application-result') {
      info.stop = true;
      clock.emit({ stage: 'app-dialog', appDialog: info });
      throw Object.assign(new Error(info.app + ' ' + info.category + ' dialog: stopped'), { appDialog: info });
    }
    // E5 recorded this Word quit blocker. Acknowledge only that exact message
    // and its sole OK control, after the complete stop-dialog classification.
    var quitBlocked = request.bundle === 'com.microsoft.Word' && titles.length === 1 && acknowledgments.length === 1 &&
      (dialog.name === 'You cannot close Microsoft Word because a dialog box is open' ||
        text.indexOf('You cannot close Microsoft Word because a dialog box is open') !== -1);
    if (!quitBlocked && buttons.length !== 1) throw new Error('Fixture dialog has no unique exact Cancel button; cleanup refused');
    return { button: quitBlocked ? acknowledgments[0] : buttons[0], action: quitBlocked ? 'OK' : 'Cancel',
      buttons: titles, category: info.category, inspectedElements: visited };
  }
  while (true) {
    var dialogs = inventory();
    if (!dialogs.length) return;
    if (cancelled >= 32) throw new Error('Fixture dialog cancellation unconfirmed');
    dialogs.forEach(inspect);
    var currentDialogs = inventory();
    // Reuse the complete second inspection. A third full tree walk can spend
    // the remaining budget before the already resolved button is pressed.
    var inspected = currentDialogs.map(function (item) { return { dialog: item, controls: inspect(item) }; });
    var selected = inspected.filter(function (item) { return item.controls.action === 'OK'; })[0] || inspected[inspected.length - 1];
    if (!selected) throw new Error('Fixture dialog identity changed before Cancel');
    var dialog = selected.dialog;
    if (dialogs.filter(function (item) { return item.key === dialog.key; }).length !== 1 ||
        currentDialogs.filter(function (item) { return item.key === dialog.key; }).length !== 1) throw new Error('Fixture dialog identity is ambiguous');
    var controls = selected.controls, button = controls.button;
    if (button.role() !== 'AXButton' || button.name() !== controls.action) throw new Error('Fixture Cancel button identity changed');
    budget();
    var receipt = { app: request.app || request.bundle, window: dialog.name, parentWindow: dialog.parentWindow || '',
      category: controls.category, action: controls.action, buttons: controls.buttons, inspectedElements: controls.inspectedElements,
      elapsedMs: clock.now() - started };
    clock.emit({ stage: 'fixture-dialog-cancel-pressed', dialogCancel: receipt });
    try { button.click(); } catch (error) { error.dialogCancelAttempted = true; throw error; }
    cancelled++;
    try {
      while (inventory().some(function (item) { return item.key === dialog.key; })) {
        var remaining = 3000 - (clock.now() - started);
        if (remaining <= 0) throw new Error('Fixture dialog cancellation unconfirmed');
        clock.wait(Math.min(100, remaining));
      }
    } catch (error) { error.dialogCancelAttempted = true; throw error; }
    clock.emit({ stage: 'fixture-dialog-cancelled', cancelledDialog: receipt });
  }
}

function validateOwnedFixture(window, request, app, api, focus, sibling) {
  var epoch;
  do {
    epoch = api.readEpoch ? api.readEpoch() : 0;
    if (!api.exists(window) || !api.matches(window, request, true)) throw new Error('Owned fixture document identity changed');
    if (focus) {
      var focused = api.focused(app);
      if (!api.equal(focused, window) && !(sibling && api.equal(focused, sibling) &&
          api.text(sibling, 'AXTitle').indexOf(siblingToken(request)) !== -1)) throw new Error('Owned document lost focus; cleanup refused');
    }
    // Any waited read may have made an earlier check stale. Repeat all checks
    // before allowing the existing action to use the retained reference.
  } while (api.readEpoch && api.readEpoch() !== epoch);
}

function recoverSetup(window, request, api, app, failure) {
  if (!window && request.bundle === 'com.apple.finder' && request.mode === 'folder') {
    var receipt = request.finderOwnership;
    if (receipt && receipt.creationWitness && receipt.windowNumber > 0) {
      var candidates = finderRoleInventory(app, api, receipt, 'cleanup-inventory').filter(function (item) {
        return item.role === 'AXWindow' && api.windowNumber(item.reference, app) === receipt.windowNumber &&
          !receipt.baseline.some(function (entry) { return api.equal(entry.reference, item.reference); });
      });
      if (candidates.length === 1) {
        window = candidates[0].reference;
        if (!receipt.created.some(function (item) { return api.equal(item, window); })) receipt.created.push(window);
      }
    }
  }
  if (!window) {
    if (failure) Object.assign(failure, finderMissingFailure('retained-reference-unavailable'));
    return 'unconfirmed';
  }
  if (request.bundle === 'com.apple.finder' && request.mode === 'folder') {
    cancelFinderFolderPanel(window, request, app, api);
    if (api.exists(window) && !finderFixtureWindow(window, request, api, app)) {
      if (failure) Object.assign(failure, finderMissingFailure('fixture-location-mismatch'));
      return 'unconfirmed';
    }
    closeFinderFixtureWindows(window, request, app, api);
    return 'closed retained fixture';
  }
  if (!api.exists(window)) return 'closed retained fixture';
  if (!api.matches(window, request, true)) return 'unconfirmed';
  api.closeButton(window, function () { validateOwnedFixture(window, request, null, api, false); });
  for (var attempt = 0; attempt < 30; attempt++) {
    api.wait();
    if (!api.exists(window)) return 'closed retained fixture';
  }
  throw new Error('Retained fixture window cleanup unconfirmed');
}

function chooseFileMenu(file, titles, api) {
  var menus = [], openingAttempted = api.tracksOpeningAttempt !== true;
  try {
    api.press(file, function () { openingAttempted = true; });
    openingAttempted = true;
    menus = api.children(file).filter(function (child) { return api.text(child, 'AXRole') === 'AXMenu'; });
    var items = [], allItems = [];
    menus.forEach(function (menu) {
      var children = api.children(menu);
      api.inspect && api.inspect(children);
      allItems = allItems.concat(children);
    });
    for (var index = 0; index < titles.length; index++) {
      items = allItems.filter(function (item) { return api.text(item, 'AXTitle') === titles[index] && (!api.enabled || api.enabled(item)); });
      if (items.length) break;
    }
    if (items.length !== 1) throw new Error('Fixture menu item unavailable or ambiguous');
    if (api.beforePress) api.beforePress();
    api.press(items[0], api.commandAttempt);
  } catch (error) {
    try { if (openingAttempted) api.cancel(menus.length === 1 ? menus[0] : file); }
    catch (failure) {
      if (api.debugFailure) api.debugFailure('menu cancellation', failure);
      if (api.tracksOpeningAttempt) error.finderMenuCleanupFailure = finderStaticFailure(failure);
      error.menuCleanupError = failure.message;
    }
    throw error;
  }
}

// A window the task already closed can keep answering AXRole while its title is unsupported (-25205): Chess and Word did after
// their tasks saved and closed them (2026-10-16). It counts as closed only when the app's own window list, read successfully,
// no longer holds it. A still-listed window can continue only when its setup binding supplies the missing title identity.
function closedUnderUs(window, app, api, request) {
  if (!api.text || !api.listed) return false;
  try {
    if (api.title && api.title(window) === null && api.titleFree && api.titleFree(window, request, app)) return false;
    api.text(window, 'AXTitle');
    return false;
  }
  catch (error) {
    if (error.code !== -25205) throw error;
    var listed = api.listed(app, window);
    if (listed === false) return true;
    if (api.titleFree && api.titleFree(window, request, app)) return false;
    // Still listed (or the list is unreadable): say what the window looks like, so the next fix is measured, not guessed.
    var probe = function (attribute) { try { var v = api.read(window, attribute); return v === null ? 'null' : 'ok'; } catch (e) { return String(e.code); } };
    error.message += ' [listed=' + listed + ' role=' + probe('AXRole') + ' subrole=' + probe('AXSubrole') + ' document=' + probe('AXDocument') +
      ' sheets=' + probe('AXSheets') + ' children=' + probe('AXChildren') + ' minimized=' + probe('AXMinimized') + ']';
    throw error;
  }
}

// AX metadata on the retained reference only. Decode file URLs as strings so
// reporting never resolves symlinks, stats a file or visits a folder.
function numbersDocumentReport(window, api) {
  try {
    var document = api.text(window, 'AXDocument');
    var value = document || api.text(window, 'AXTitle');
    if (typeof value !== 'string' || !value) return { status: 'unavailable' };
    if (value.indexOf('file://') === 0) {
      var match = /^file:\/\/(?:localhost)?(\/[^?#]*)$/.exec(value);
      if (!match) return { status: 'unavailable' };
      value = decodeURIComponent(match[1]);
    }
    if (/[\x00-\x1f\x7f]/.test(value)) return { status: 'unavailable' };
    if (value[0] === '/') return { status: 'available', path: value };
    if (!document && /\.numbers$/i.test(value)) return { status: 'available', name: value };
    return document ? { status: 'unavailable' } : { status: 'available' };
  } catch (_) { return { status: 'unavailable' }; }
}

// A run can end with a menu of the fixture's app still open. Its tracking loop then swallows the close button's press and a
// quit (sweep2, 2026-12-24: TextEdit's File menu stayed selected, "Owned fixture window is still open", and the kept lock
// stopped 59 runs). By hand, AXCancel on the open menu and then the close button closed the window at once. AXCancel acts
// on the whole app, so this runs only for an app this run launched cold, after the fixture's identity check, while the away
// file is there, and never for Finder. A menu bar that can't be read, or a menu that stays open, changes nothing: the close
// that follows still has to prove itself.
function cancelOpenMenus(app, api) {
  var cancelled = 0;
  function open() {
    return api.children(api.read(app, 'AXMenuBar')).filter(function (item) { return api.selected(item); });
  }
  try {
    for (var attempt = 0; attempt < 10; attempt++) {
      var items = open();
      if (!items.length) break;
      items.forEach(function (item) {
        api.children(item).filter(function (child) { return api.text(child, 'AXRole') === 'AXMenu'; })
          .forEach(function (menu) { if (api.cancel(menu)) cancelled++; });
      });
      api.wait();
    }
  } catch (error) { if (!error || typeof error.code !== 'number') throw error; }
  if (cancelled) api.emit({ stage: 'menu-cancel', menuCancelled: true, menuCancelMethod: 'AXCancel' });
  return cancelled;
}

function closeOwnedWindow(window, request, app, api) {
  if (request.reportDocument === true && request.bundle === 'com.apple.iWork.Numbers' && request.mode === 'document') {
    api.emit({ stage: 'numbers-document', numbersDocument: numbersDocumentReport(window, api) });
  }
  if (request.bundle === 'com.apple.finder' && request.mode === 'folder') {
    return closeFinderFixtureWindows(window, request, app, api);
  }
  var phase = 'start';
  try { return closeOwnedWindowSteps(window, request, app, api, function (name) { phase = name; }); }
  catch (error) {
    // A stop says which step failed and what the window answered then, so a fix is measured (Chess and Word, 2026-10-16).
    if (error && (error.code === -25205 || error.code === -25202) && api.read && error.message.indexOf('[phase=') === -1) {
      var probe = function (attribute) { try { var v = api.read(window, attribute); return v === null ? 'null' : 'ok'; } catch (e) { return String(e.code); } };
      var listed; try { listed = api.listed ? api.listed(app, window) : 'n/a'; } catch (e) { listed = String(e.code); }
      error.message += ' [phase=' + phase + ' listed=' + listed + ' role=' + probe('AXRole') + ' subrole=' + probe('AXSubrole') +
        ' sheets=' + probe('AXSheets') + ' children=' + probe('AXChildren') + ' minimized=' + probe('AXMinimized') + ']';
    }
    throw error;
  }
}

// A retained Finder window may navigate after setup. Exposed paths must stay
// within the fixture bank. Without metadata, the creation receipt and bound
// window number permit cleanup regardless of the window's current title.
function finderFixtureWindow(window, request, api, app) {
  var document = api.text(window, 'AXDocument'), url = api.text(window, 'AXURL');
  if (document || url) {
    var current = api.path(document || url), root = api.path(request.fixtureRoot || request.target);
    return !!current && !!root && (current === root || current.indexOf(root + '/') === 0) &&
      (!document || api.path(document) === current) && (!url || api.path(url) === current);
  }
  var receipt = finderRoleLedger(request.finderOwnership, api);
  if (receipt.windowNumber !== undefined) {
    return receipt.windowNumber > 0 && Math.floor(receipt.windowNumber) === receipt.windowNumber &&
      receipt.created.some(function (item) { return api.equal(item, window); }) &&
      api.windowNumber(window, app) === receipt.windowNumber;
  }
  // Recovery before window-number binding retains the setup location checks.
  var title = api.text(window, 'AXTitle');
  if (finderNavigationLocation(window, request, api).matched) return true;
  return title === 'Recents' && Array.isArray(receipt.documentless) && receipt.documentless.filter(function (entry) {
    return entry && entry.title === title && api.equal(entry.reference, window);
  }).length === 1;
}

function bindFinderWindowNumber(window, request, app, api) {
  var number = api.windowNumber(window, app);
  if (!(number > 0) || Math.floor(number) !== number) throw new Error('Finder fixture identity changed');
  if (request.finderOwnership.creationWitness && request.finderOwnership.windowNumber !== number)
    throw new Error('Finder fixture identity changed');
  request.finderOwnership.windowNumber = number;
  if (!request.finderOwnership.createdAtMs) request.finderOwnership.createdAtMs = Date.now();
  return number;
}

// A path alone never grants cleanup ownership. This witness comes from this
// run's sampler, whose Finder census began before the fixture was created.
function finderReplacementNumber(window, request, app, api) {
  var witness = request.finderObservation, receipt = request.finderOwnership;
  if (!request.finderAdoption || !witness || witness.schema !== 'finder-sampler-witness/1' ||
      !(receipt.createdAtMs > 0) || witness.createdAtMs !== receipt.createdAtMs ||
      !(witness.observedFromMs < receipt.createdAtMs) || !Array.isArray(witness.windows) || witness.windows.length > 128)
    return null;
  var number = api.windowNumber(window, app);
  var first = witness.windows.filter(function (item) { return item.id === number && item.pid === witness.pid; });
  if (!(number > 0) || first.length !== 1 || !(first[0].firstSeenAtMs > receipt.createdAtMs) ||
      !(first[0].firstSeenAtMs <= witness.sampledAtMs) || !api.processId || api.processId(app) !== witness.pid) return null;
  var root = api.path(request.fixtureRoot), target = api.path(request.target);
  var title = request.target.slice(request.target.lastIndexOf('/') + 1);
  if (!root || !target || target.indexOf(root + '/') !== 0 || api.text(window, 'AXTitle') !== title) return null;
  // If Finder exposes a URL or document, it must name this exact folder too.
  var document = api.text(window, 'AXDocument'), url = api.text(window, 'AXURL');
  if (document && api.path(document) !== target || url && api.path(url) !== target) return null;
  return number;
}

// A unique fixture basename proves documentless Finder navigation on macOS 27.
// Every exposed location must still resolve to the exact target. The task may
// navigate within the bank later; creation ownership is checked separately.
function finderNavigationLocation(window, request, api) {
  var target = api.path(request.target), title = request.target.slice(request.target.lastIndexOf('/') + 1);
  var location = { title: api.text(window, 'AXTitle'), document: api.text(window, 'AXDocument'), url: api.text(window, 'AXURL') };
  var root = api.path(request.fixtureRoot), unique = /^[^/]+-[0-9a-f]{16}$/.test(title) && request.token === title &&
    !!root && !!target && target.indexOf(root + '/') === 0;
  var matched = !!target && !!title && location.title === title && (!!(location.document || location.url) || unique) &&
    (!location.document || api.path(location.document) === target) && (!location.url || api.path(location.url) === target);
  return { matched: matched, location: location };
}

function finderOwnedWindow(window, request, app, api) {
  var receipt = finderRoleLedger(request.finderOwnership, api), current = finderRoleInventory(app, api, receipt, 'validate');
  if (!receipt.created.some(function (item) { return api.equal(item, window); }) ||
      current.filter(function (entry) { return entry.role === 'AXWindow' && api.equal(entry.reference, window); }).length !== 1 ||
      !(receipt.windowNumber > 0) || api.windowNumber(window, app) !== receipt.windowNumber)
    throw new Error('Finder fixture identity changed');
}

function cancelFinderFolderPanel(owned, request, app, api) {
  var receipt = finderRoleLedger(request.finderOwnership, api), panel = receipt.folderPanel;
  if (!panel || !panel.attempted) return;
  // A failed AXPress may create its panel after the setup poll was interrupted.
  if (!panel.reference && api.folderSheet) api.folderSheet(owned, app, panel);
  if (!panel.reference || !api.finderPanelExists(panel.reference)) return;
  function validatePanel() {
    if (!receipt.created.some(function (window) { return api.equal(window, owned); }) || !api.equal(panel.window, owned) ||
        !api.finderPanelMatches || !api.finderPanelMatches(owned, panel.reference, panel))
      throw new Error('Finder folder sheet identity changed');
    var entries = finderRoleInventory(app, api, receipt, 'cleanup-inventory');
    if (!entries.some(function (entry) { return entry.role === 'AXWindow' && api.equal(entry.reference, owned); }))
      throw new Error('Finder folder window vanished');
    // Cancelling a retained panel does not depend on the folder submission's
    // result or the parent title. Closing the window still proves its location.
    // AX cancellation addresses this retained reference directly. An unrelated
    // dialog must not strand it. Keyboard fallback checks all dialogs again.
  }
  validatePanel();
  api.cancelFolderPanel(app, owned, panel.reference, validatePanel);
  for (var attempt = 0; attempt < 30 && api.finderPanelExists(panel.reference); attempt++) api.wait();
  if (api.finderPanelExists(panel.reference)) throw new Error('Finder folder sheet cleanup unconfirmed');
  if (api.emit) api.emit({ stage: 'finder-panel-cleanup', panelDismissed: true });
}

// Finder's Get Info General group exposes the local Where breadcrumb as an
// AXStaticText value. Preserve component boundaries and reject other volumes.
function finderInfoLocation(value, volume) {
  if (!volume || typeof value !== 'string') return null;
  var parts = value.replace(/^[\u200e\u200f] /, '').replace(/ $/, '').split('  ▸  ');
  if (parts.shift() !== volume || !parts.length || parts.some(function (part) {
    return !part || part !== part.trim() || part === '.' || part === '..' || /[/▸\x00-\x1f\x7f]/.test(part);
  })) return null;
  return '/' + parts.join('/');
}

function closeFinderFixtureWindows(owned, request, app, api) {
  var receipt = finderRoleLedger(request.finderOwnership, api);
  function contains(list, window) { return list.some(function (item) { return api.equal(item, window); }); }
  var baseline = receipt.baseline.filter(function (entry) { return entry.role === 'AXWindow'; })
    .map(function (entry) { return entry.reference; }), reported = false, scrollAreas;
  if (!owned || !contains(receipt.created, owned) || contains(baseline, owned))
    throw new Error('Finder fixture window ownership unconfirmed');
  function inventory() {
    var entries = finderRoleInventory(app, api, receipt, 'cleanup-inventory');
    if (entries.some(function (entry) {
      return entry.role !== 'AXWindow' && receipt.created.some(function (window) { return api.equal(window, entry.reference); });
    })) throw new Error('Finder fixture identity changed');
    scrollAreas = finderScrollAreaCounts(entries, receipt, api);
    var changed = finderBaselineChange(entries, receipt, api, 'cleanup');
    if (changed && !reported && api.emit) {
      reported = true;
      api.emit({ stage: 'finder-baseline-changed', finderBaselineChange: finderStaticFailure(changed) });
    }
    // Closing a recorded fixture does not depend on unchanged owner windows.
    // Unrecorded windows stay untouched, even when they point into the bank.
    return entries.filter(function (entry) { return entry.role === 'AXWindow'; })
      .map(function (entry) { return entry.reference; });
  }
  function listed(window) { return contains(inventory(), window); }
  function infoFile(window, current) {
    if (!request.ownerAwayFile || !api.finderInfoAllowed || !api.finderInfoAllowed(request.ownerAwayFile) ||
        receipt.baseline.some(function (entry) { return api.equal(entry.reference, window); })) return null;
    function titleOf(item) { return api.title ? api.title(item) : api.text(item, 'AXTitle'); }
    var title = titleOf(window), match = /^([^/\x00-\x1f\x7f]+) Info$/.exec(title);
    if (!match || match[1] === '.' || match[1] === '..' || !api.finderInfoWindow(window) ||
        current.filter(function (item) { var other = titleOf(item); return other === null || other === title; }).length !== 1) return null;
    var folder = api.path(request.target), root = api.path(request.fixtureRoot);
    if (!folder || !root || folder.indexOf(root + '/') !== 0) return null;
    var document = api.text(window, 'AXDocument'), url = api.text(window, 'AXURL');
    var location = document || url ? api.path(document || url) : null;
    if ((document || url) && !location) return null;
    var parent = location ? location.slice(0, location.lastIndexOf('/')) : api.finderInfoFolder(window);
    if (!parent || parent !== folder && parent.indexOf(folder + '/') !== 0) return null;
    var file = api.finderInfoFile(parent, match[1]);
    return file && (!document || api.path(document) === file) && (!url || api.path(url) === file) ? file : null;
  }
  function validate(window) {
    inventory();
    if (api.finderFolderGuard) api.finderFolderGuard(app, null, null);
    if (api.dialog(app, window, Object.assign({}, request, { refuseDialogs: true })).length)
      throw new Error('Finder dialog present; fixture cleanup refused');
    if (!listed(window) || !contains(receipt.created, window) || contains(baseline, window) || !finderFixtureWindow(window, request, api, app))
      throw new Error('Finder fixture identity changed');
    if (receipt.windowNumber !== undefined && api.windowNumber(window, app) !== receipt.windowNumber)
      throw new Error('Finder fixture identity changed');
    if (!listed(window)) throw new Error('Finder fixture identity changed');
  }
  // A closed original reference may throw even for AXRole. Inventory the app
  // first and never ask a vanished reference for dialog or location metadata.
  if (listed(owned)) cancelFinderFolderPanel(owned, request, app, api);
  inventory();
  receipt.created.forEach(function (window) {
    if (!listed(window)) return;
    validate(window);
    api.closeButton(window, function () { validate(window); }, true);
    for (var attempt = 0; attempt < 30 && listed(window); attempt++) api.wait();
    if (listed(window)) throw new Error('Finder fixture window is still open');
  });
  // Extra windows must bind either to the sampler or to a current fixture file.
  {
    var current = inventory();
    var replacements = current.filter(function (window) { return !contains(baseline, window) && !contains(receipt.created, window); });
    // Validate the complete adoption set before closing any replacement.
    var proofs = replacements.map(function (window) {
      var file = infoFile(window, current);
      if (file) return { file: file };
      var number = finderReplacementNumber(window, request, app, api);
      if (!number) throw new Error('Finder replacement window ownership unconfirmed');
      return { number: number };
    });
    replacements.forEach(function (window, index) {
      var proof = proofs[index];
      function checkReplacement() {
        var epoch;
        do {
          epoch = api.readEpoch ? api.readEpoch() : 0;
          if (api.finderFolderGuard) api.finderFolderGuard(app, null, null);
          if (api.dialog(app, window, Object.assign({}, request, { refuseDialogs: true })).length)
            throw new Error('Finder dialog present; fixture cleanup refused');
          var fresh = inventory();
          if (!contains(fresh, window) || contains(baseline, window) || (proof.file
            ? infoFile(window, fresh) !== proof.file : finderReplacementNumber(window, request, app, api) !== proof.number))
            throw new Error('Finder replacement window identity changed');
        } while (api.readEpoch && api.readEpoch() !== epoch);
      }
      function present() { return listed(window) || !!proof.number && api.windowNumberPresent(proof.number, app); }
      checkReplacement();
      api.closeButton(window, checkReplacement, true, proof.file ? app : undefined);
      for (var attempt = 0; attempt < 30 && present(); attempt++) api.wait();
      if (present()) throw new Error('Finder replacement window is still open');
      if (api.emit && proof.number) api.emit({ stage: 'finder-cleanup', windowNumber: proof.number, windowCleanupConfirmed: true });
    });
    if (inventory().some(function (window) { return !contains(baseline, window); }))
      throw new Error('Finder replacement window ownership unconfirmed');
  }
  inventory();
  if (api.emit) api.emit(Object.assign({ stage: 'finder-cleanup' }, scrollAreas));
}

// One setup and cleanup, using the production creation ledger in one AX host.
// Only the newly retained window's title and location enter this probe receipt.
function finderSetupProbe(request, app, api, clock) {
  var owned, baseline, fileMenu = api.fileMenu;
  var result = { probe: 'finder-setup', passed: false, snapshots: [], cleanupConfirmed: false };
  var phase = 'setup', originals = {};
  // Diagnostics stay on the local stderr channel. Never attach errors or
  // stacks to the receipt, including errors swallowed by nested cleanup.
  if (clock.debugFailure) Object.keys(api).forEach(function (name) {
    if (typeof api[name] !== 'function') return;
    var original = originals[name] = api[name];
    api[name] = function () {
      try { return original.apply(this, arguments); }
      catch (error) { clock.debugFailure(phase + '.' + name, error); throw error; }
    };
  });
  fileMenu = api.fileMenu;
  function snapshot(phase, fresh) {
    var receipt = request.finderOwnership, current = finderRoleInventory(app, api, receipt, 'cleanup-inventory');
    baseline = baseline || receipt.baseline;
    var owners = baseline.filter(function (entry) { return entry.role === 'AXWindow'; });
    var remaining = current.filter(function (entry) { return entry.role === 'AXWindow' &&
      !receipt.created.some(function (window) { return api.equal(entry.reference, window); }); });
    var row = { phase: phase, roles: current.map(function (entry) { return entry.role; }),
      ownerWindowCount: owners.length, ownerWindowsEqual: owners.length === remaining.length && owners.every(function (entry) {
        return remaining.filter(function (item) { return api.equal(entry.reference, item.reference); }).length === 1;
      }), desktopReferenceEquality: baseline.filter(function (entry) { return entry.role === 'AXScrollArea'; }).map(function (entry) {
        return current.filter(function (item) { return item.role === 'AXScrollArea'; }).map(function (item) {
          return api.equal(entry.reference, item.reference);
        });
      }) };
    Object.assign(row, finderScrollAreaCounts(current, receipt, api));
    if (fresh) row.createdWindow = { document: api.text(fresh, 'AXDocument'), url: api.text(fresh, 'AXURL'), title: api.text(fresh, 'AXTitle') };
    result.snapshots.push(row);
  }
  api.fileMenu = function (target, titles, validate, refuse, tracked) {
    return fileMenu.call(api, target, titles, function () { validate(); snapshot('before-new'); }, refuse, tracked);
  };
  function stableWindow() {
    clock.check();
    finderOwnedWindow(owned, request, app, api);
  }
  try {
    openFinderFolder(request, app, null, api, clock, function (window) {
      owned = window;
      bindFinderWindowNumber(window, request, app, api);
      snapshot('after-new', window);
    });
    // Ownership survives navigation. Location metadata does not: a new Recents
    // window becomes the exact requested folder, never merely another bank path.
    finderStep(clock, 'navigation', function () {
      var deadline = clock.now() + 5000, location, navigated = false;
      do {
        stableWindow();
        var observed = finderNavigationLocation(owned, request, api);
        location = observed.location;
        navigated = observed.matched;
        stableWindow();
        if (navigated) break;
        clock.wait(100);
      } while (clock.now() < deadline);
      if (!navigated) {
        if (clock.debugFailure) clock.debugFailure('navigation metadata', new Error(JSON.stringify(location)));
        throw new Error('Finder fixture navigation unconfirmed');
      }
      snapshot('after-navigation', owned);
      result.navigationConfirmed = true;
    });
  } catch (error) {
    if (clock.debugFailure) clock.debugFailure('setup', error);
    result.failure = finderStaticFailure(error);
  }
  finally {
    api.fileMenu = fileMenu;
    phase = 'cleanup';
    var panel = request.finderOwnership && request.finderOwnership.folderPanel;
    if (panel) result.panel = { commandAttempted: panel.attempted === true, retained: !!panel.reference,
      role: panel.role || null, subrole: panel.subrole || null, parentConfirmed: !!panel.reference };
    // Cancellation ends setup but leaves a separate bounded cleanup window.
    try {
      if (clock.beginCleanup) clock.beginCleanup();
      if (owned) {
        var failure = {};
        result.cleanup = finderStep(clock, 'cleanup', function () { return recoverSetup(owned, request, api, app, failure); },
          function (value) { return value === 'closed retained fixture'; });
        if (result.cleanup !== 'closed retained fixture') {
          if (clock.debugFailure) clock.debugFailure('cleanup.recoverSetup', new Error('Finder cleanup returned ' + result.cleanup));
          result.cleanupFailure = failure;
        }
        result.cleanupConfirmed = result.cleanup === 'closed retained fixture';
      }
      if (request.finderOwnership) snapshot('after-cleanup');
    } catch (error) {
      if (clock.debugFailure) clock.debugFailure('cleanup', error);
      result.cleanupFailure = finderStaticFailure(error);
    }
    Object.keys(originals).forEach(function (name) { api[name] = originals[name]; });
  }
  result.passed = !result.failure && !result.cleanupFailure && result.navigationConfirmed === true && result.cleanupConfirmed &&
    result.snapshots.length > 0 && result.snapshots.every(function (row) { return row.ownerWindowsEqual; });
  return result;
}

function finderProbeDebug(step, error, write, tolerated) {
  function field(name) {
    try { return String(error && error[name] || 'unavailable'); }
    catch (_) { return 'unavailable'; }
  }
  // A failed diagnostic must not replace the original failure or block cleanup.
  try {
    if (tolerated) write('[finder-probe debug] tolerated step=' + step + ' code=' + field('code') + ' attribute=' + field('attribute') + '\n');
    else write('[finder-probe debug] step=' + step + '\nmessage: ' + field('message') + '\nstack: ' + field('stack') + '\n');
  }
  catch (_) {}
}

function runFinderSetupProbe(request, free) {
  function writeDebug(message) {
    $.NSFileHandle.fileHandleWithStandardError.writeData($(message).dataUsingEncoding($.NSUTF8StringEncoding));
  }
  function diagnostic(tolerated) { return request.debug === true ? function (step, error) {
    finderProbeDebug(step, error, writeDebug, tolerated);
  } : null; }
  var debugFailure = diagnostic(false), debugTolerated = diagnostic(true);
  try {
    if (request.ownerAway !== true || request.bundle !== 'com.apple.finder' ||
        !/^\/private\/tmp\/sleight-finder-probe-[A-Za-z0-9]+$/.test(request.fixtureRoot || '') ||
        typeof request.target !== 'string' || request.target.indexOf(request.fixtureRoot + '/Finder-probe-') !== 0 ||
        !/^[0-9a-f]{16}$/.test(request.target.slice((request.fixtureRoot + '/Finder-probe-').length)) ||
        request.control !== request.fixtureRoot + '/control.json' ||
        request.stopOnLiveHold !== true || !$.AXIsProcessTrusted()) throw new Error('Invalid Finder probe request');
    function application() {
      var values = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.apple.finder');
      if (Number(values.count) !== 1) throw new Error('Ambiguous fixture process');
      return values.objectAtIndex(0);
    }
    var target = application(), pid = runningPid(target), birth = finderProcessBirth(pid);
    if (!(pid > 0) || !finderBirthParts(birth)) throw new Error('Finder probe process identity unavailable');
    var cleanup = false, deadline = Date.now() + 20000;
    var clock = { emit: function () {}, debugFailure: debugFailure, debugTolerated: debugTolerated,
      debugStep: request.debug === true ? function (step, outcome, elapsedMs) {
        writeDebug('[finder-probe debug] step=' + step + ' outcome=' + outcome + ' elapsedMs=' + elapsedMs + '\n');
      } : null,
      now: function () { return Date.now(); }, wait: function (ms) { waitForLaunch(ms / 1000); },
      beginCleanup: function () { cleanup = true; deadline = Date.now() + 10000; },
      check: function () {
        free();
        var current = application();
        if (runningPid(current) !== pid || current.isTerminated || runningBundle(current) !== 'com.apple.finder' ||
            finderProcessBirth(pid) !== birth) throw new Error('Fixture process changed');
        if (Date.now() >= deadline) throw new Error('Finder probe deadline reached');
        if (!cleanup) {
          var data = $.NSData.dataWithContentsOfFile(request.control);
          if (data.isNil()) throw new Error('Finder setup control unavailable');
          var control = JSON.parse(ObjC.unwrap($.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding)));
          if (control.cancelled === true) throw new Error('Fixture opening interrupted before identity was recorded');
        }
      } };
    var api = nativeAX({ bundle: 'com.apple.finder', setup: true }, clock);
    clock.check();
    return JSON.stringify(finderSetupProbe(Object.assign({}, request, { mode: 'folder',
      token: request.target.slice(request.target.lastIndexOf('/') + 1) }), api.app(target), api, clock));
  } catch (error) {
    if (debugFailure) debugFailure('probe host', error);
    throw error;
  }
}

// Word put an untitled document's Don't Save sheet only behind AXFocusedUIElement, absent from AXWindows and AXSheets
// (Office investigation, 2026-10-17). A window that reads as gone counts as closed only when no such sheet is left.
var HIDDEN_SHEET = 'Owned fixture save sheet left outside AXSheets; cleanup unconfirmed';
function closedWithoutSheet(app, window, api) { return !(api.hiddenSheet && api.hiddenSheet(app, window)); }

// One read on request after the driver exits. Never use a cleanup result to
// infer whether the agent closed the document or retained Finder's window.
function fixtureEndState(owned, request, app, api, fixtureWindow) {
  if (!owned) return 'unobserved';
  if (request.bundle === 'com.apple.finder' && request.mode === 'folder') {
    var listed = finderRoleInventory(app, api, null, 'end-inventory').some(function (item) {
      return item.role === 'AXWindow' && api.equal(item.reference, owned);
    });
    if (!listed) return 'gone';
    var number = request.finderOwnership && request.finderOwnership.windowNumber;
    if (!number) return 'unobserved';
    return api.windowNumber(owned, app) === number && finderNavigationLocation(owned, request, api).matched
      ? 'retained' : 'changed';
  }
  if (request.bundle !== 'com.apple.TextEdit' || request.mode !== 'document') return 'unobserved';
  if (api.hiddenSheet(app, owned)) return 'sheet';
  if (!fixtureWindow || !(fixtureWindow.windowNumber > 0)) return 'unobserved';
  if (api.windowNumberPresent(fixtureWindow.windowNumber, app)) return 'open';
  var windows = api.windows(app);
  for (var i = 0; i < windows.length; i++) {
    var item = windows[i];
    if (!item || api.text(item, 'AXRole') !== 'AXWindow') return 'unobserved';
    if (api.equal(item, owned) || api.matches(item, request)) return 'open';
  }
  return 'closed';
}

// The retained AX reference, canonical file and CG number must all still
// belong to the single cold launch. A second document (including recovery)
// is a stop even when the fixture itself has focus.
function wordInventory(window, request, app, api, application, phase) {
  function requireWord(ok, detail) { if (!ok) throw new Error('Word inventory unconfirmed: ' + phase + (detail ? ' (' + detail + ')' : '')); }
  var target = application(), date = target && target.launchDate, receipt = request.fixtureWindow;
  requireWord(request.launched === true && request.running === false && request.bundle === 'com.microsoft.Word' &&
    runningBundle(target) === request.bundle && request.pid > 0 && runningPid(target) === request.pid &&
    api.processId(app) === request.pid && request.processStartedAtMs >= request.startedAtMs &&
    date && !(date.isNil && date.isNil()) && Number(date.timeIntervalSince1970) * 1000 === request.processStartedAtMs);
  var windows = api.windows(app), focused = api.read(app, 'AXFocusedWindow');
  if (!windows.length && phase !== 'ready') {
    if (focused || api.cgWindowCount(request.pid, [], wordCGWindow) || api.exists(window)) return { pending: true };
    return { closed: true };
  }
  var name = request.target.split('/').pop();
  requireWord(receipt && receipt.windowNumber > 0 && request.runToken && name.indexOf('-' + request.runToken + '.docx') > 0 &&
    receipt.target === api.path(request.wordFixtureDir) + '/' + name && api.path(request.target) === receipt.target &&
    windows.filter(function (item) { return api.equal(item, window); }).length === 1 &&
    api.path(api.text(window, 'AXDocument')) === receipt.target);
  // While hidden, the retained AX reference, list and document prove which
  // app we may show. Rebind the CG number before any close or discard.
  if (!target.isHidden) requireWord(api.bindRetained(window, request, app, receipt));
  var found = attachedSheets(window, app, api), sheet = null;
  if (found.sheets.length) {
    requireWord(phase !== 'ready' && !found.alert && found.sheets.length === 1, 'unexpected dialog');
    sheet = api.discardable(window, request, app);
    requireWord(sheet && api.equal(sheet, found.sheets[0]) && api.equal(api.read(sheet, 'AXParent'), window) &&
      api.processId(sheet) === request.pid, 'save sheet ownership');
  }
  requireWord(windows.length <= (sheet ? 2 : 1) && windows.every(function (item) {
    return api.equal(item, window) || api.equal(item, sheet);
  }));
  api.children(window).forEach(function (item) {
    var role = api.text(item, 'AXRole');
    if (role === 'AXSheet') requireWord(api.equal(item, sheet));
    else requireWord(['AXWindow', 'AXDialog', 'AXSystemDialog'].indexOf(role) === -1);
  });
  requireWord(!focused || api.equal(focused, window) || api.equal(focused, sheet), 'focus');
  requireWord(api.wordWindowsClear(request.pid, receipt.windowNumber, sheet), sheet ? 'sheet CG inventory' : 'extra CG window');
  return { target: target, sheet: sheet };
}

function closeWordFixture(window, request, app, api, application) {
  request = Object.assign({}, request, { refuseDialogs: true, requireAttachedSheet: true });
  function inspect() {
    var epoch, current;
    do {
      epoch = api.readEpoch();
      current = wordInventory(window, request, app, api, application, 'cleanup');
    } while (api.readEpoch() !== epoch);
    return current;
  }
  function validate(sheet) {
    var current = inspect();
    if (!current.target || current.target.isHidden || (sheet ? !api.equal(sheet, current.sheet) : current.sheet))
      throw new Error('Word inventory changed before press');
  }
  var shown = false, closing = false, answered = false;
  for (var attempt = 0; attempt < 60; attempt++, api.wait()) {
    // Once discard is pressed, only observe disappearance. Word can remove
    // the sheet from AX before its CG window has finished animating out.
    if (answered && (api.windows(app).length || api.cgWindowCount(request.pid, [], wordCGWindow))) continue;
    var current = inspect();
    if (current.closed) return;
    if (current.pending) continue;
    if (current.target.isHidden) {
      // macOS answers false here although Word comes back (measured 2026-12-27). The next inspection decides.
      if (!shown) current.target.unhide;
      shown = true;
    } else if (current.sheet && !answered) {
      api.discard(window, function () { validate(current.sheet); }, request, app);
      answered = true;
    } else if (!closing && !answered) {
      api.closeButton(window, function () { validate(null); });
      closing = true;
    }
  }
  throw new Error('Word inventory still open after close');
}

function closeOwnedWindowSteps(window, request, app, api, step) {
  if (request.mode === 'document' && request.stopOnAppDialog) request = Object.assign({}, request, { refuseDialogs: true });
  if (!window) return;
  if (!api.exists(window) || closedUnderUs(window, app, api, request)) {
    if (closedWithoutSheet(app, window, api)) return;
    throw new Error(HIDDEN_SHEET);
  }
  step('identity');
  if (!api.matches(window, request, true)) throw new Error('Owned fixture document identity changed');
  if (request.launched === true && request.running === false && request.bundle !== 'com.apple.finder' && api.cancelOpenMenus) api.cancelOpenMenus(app, request);
  var noDialog = function () {
    var found = request.refuseDialogs ? api.dialog(app, window, request) : [];
    refuseFixtureDialogs(found);
  };
  var identity = function () { noDialog(); validateOwnedFixture(window, request, app, api, false); };
  var discardIdentity = function () {
    var epoch;
    do {
      epoch = api.readEpoch ? api.readEpoch() : 0;
      identity();
      if (request.mode === 'document') {
        var focused = api.focused(app), sheet = api.discardable(window, request, app);
        if (!api.equal(focused, window) && !api.equal(focused, sheet)) throw new Error('Owned document lost focus; cleanup refused');
      }
    } while (api.readEpoch && api.readEpoch() !== epoch);
  };
  noDialog();
  step('close');
  if (request.refuseDialogs && api.discardable && api.discardable(window, request, app)) {
    api.discard(window, discardIdentity, request, app);
  } else if (request.mode === 'document') {
    var sibling = raiseOverSibling(window, request, app, api);
    var validate = function () {
      noDialog();
      // A run-launched app's button targets this window even when its sibling keeps focus. A menu still requires this window.
      validateOwnedFixture(window, request, app, api, true,
        api.closesDocumentByButton && api.closesDocumentByButton() ? sibling : null);
    };
    validate();
    api.closeDocument(app, validate, request, window);
  } else api.closeButton(window, identity);
  var sheetLeft = false;
  for (var attempt = 0; attempt < 30; attempt++) {
    step('wait-' + attempt);
    api.wait();
    try {
      if (!api.exists(window) || closedUnderUs(window, app, api, request) || (request.mode === 'document' && !api.matches(window, request, true))) {
        if (closedWithoutSheet(app, window, api)) return;
        sheetLeft = true;
        continue;
      }
      noDialog();
      if (!request.refuseDialogs || (api.discardable && api.discardable(window, request, app))) {
        api.discard(window, request.refuseDialogs ? discardIdentity : identity, request, app);
      }
    } catch (error) {
      // The close can finish between two reads of one check: the window answers AXRole, then is an invalid element (-25202)
      // for AXDocument, AXSheets or AXRole (3 TextEdit stops on 2026-10-19, every probe -25202, listed=false). Only the
      // retained window reading as gone continues the wait, and the next turn still requires no save sheet left behind.
      if (!error || error.code !== -25202 || api.exists(window)) throw error;
    }
  }
  throw new Error(sheetLeft ? HIDDEN_SHEET : 'Owned fixture window is still open');
}

// A task that drags between two fixture windows needs both uncovered: TextEdit cascades a second document over the first,
// and sleight's drag refused the drop as covered by the sibling in all 4 textedit-window-drag runs of 2026-10-19. Each
// window gets its own slot in the primary display's visible frame (menu bar and Dock excluded), side by side with a gap,
// so the slots never overlap on any display size. AX coordinates, origin at the primary display's top left.
var PLACEMENT_GAP = 16;
function fixtureFrame(visible, slot, count) {
  if (!(count >= 1) || !(slot >= 0) || slot >= count || slot !== Math.floor(slot)) throw new Error('Fixture placement slot invalid');
  var width = Math.floor(Math.min(720, (visible.width - PLACEMENT_GAP * (count + 1)) / count));
  var height = Math.floor(Math.min(560, visible.height - PLACEMENT_GAP * 2));
  if (!(width >= 320) || !(height >= 240)) throw new Error('Display too small for side-by-side fixture windows');
  return { x: Math.round(visible.x + PLACEMENT_GAP + slot * (width + PLACEMENT_GAP)), y: Math.round(visible.y + PLACEMENT_GAP), width: width, height: height };
}

// The window must end inside its slot (half a gap of slack) and inside the visible frame, or setup fails before the task starts.
function placeFixtureWindow(window, placement, api) {
  var visible = api.visibleFrame(), frame = fixtureFrame(visible, placement.slot, placement.count);
  api.place(window, frame);
  var actual = api.frame(window), slack = PLACEMENT_GAP / 2;
  var inSlot = actual && actual.x >= frame.x - slack && actual.x + actual.width <= frame.x + frame.width + slack &&
    actual.y >= visible.y - 1 && actual.y + actual.height <= visible.y + visible.height + 1;
  if (!inSlot) throw new Error('Fixture window placement unconfirmed (wanted ' + JSON.stringify(frame) + ', read ' + JSON.stringify(actual) + ')');
  return { slot: placement.slot, count: placement.count, visible: visible, frame: frame, actual: actual };
}

// File > Close acts on the focused document, and a task with two fixture windows can leave the other one focused
// (textedit-window-drag, 2026-10-16). Only when the focused window is a fixture of this run (its title carries the run's
// nonce) is this one raised in the background. Any other focused window keeps the lost-focus refusal.
// The nonce is the run token. A document's own token is its file name (Target-<nonce>.txt), which its sibling
// (Source-<nonce>.txt) never carries: that check refused every sibling and stopped 4 native passes on 2026-10-19.
function siblingToken(request) { return request.runToken || request.token; }
function raiseOverSibling(window, request, app, api) {
  if (!api.raise || !siblingToken(request)) return;
  var focused = api.focused(app);
  if (!focused || api.equal(focused, window) || api.text(focused, 'AXTitle').indexOf(siblingToken(request)) === -1) return;
  api.raise(window);
  for (var attempt = 0; attempt < 20 && !api.equal(api.focused(app), window); attempt++) api.wait();
  return focused;
}

function closeDocumentSafely(app, request, validate, api) {
  // In an app this run launched, the validated window's own close button closes only the fixture, in the background. The
  // File menu is never opened there: macOS checks Close against a key window a background app may never set, and a menu
  // opened by Accessibility can stay in its tracking loop, after which the app ignores quit (TextEdit, Preview and Word,
  // 2026-10-16; TextEdit's sample showed NSMenuTrackingSession).
  if (api.button) return api.button(validate);
  try { api.menu(app, validate); }
  catch (error) {
    var disabled = !error.menuCleanupError && error.message === 'Fixture menu item unavailable or ambiguous';
    if (request.ownerAway !== true || !disabled) throw error;
    validate();
    api.activate(app);
    validate();
    api.menu(app, validate);
  }
}

function appDialogCategory(info) {
  var modal = ['AXDialog', 'AXSystemDialog'].indexOf(info.subrole) !== -1;
  if (info.document && !modal) return null;
  var startup = /^(?:Microsoft )?(?:Word|Excel|PowerPoint|Mail|Numbers)$/.test(info.title || '');
  var text = [info.title || ''].concat(modal || startup ? (info.buttons || []).concat(info.text || []) : []).join('\n');
  if (/(?:activate|activation|licen[cs][ei]|subscription|product key)/i.test(text)) return 'activation';
  if (/\b(?:sign[ -]?in|log[ -]?in)\b/i.test(text)) return 'sign-in';
  if (/\b(?:grant access|allow access|needs? access|permission|would like to access|don.t allow)\b/i.test(text)) return 'permission';
  if (/\b(?:welcome|what.s new|getting started|first run|get started)\b/i.test(text)) return 'first-run';
  return modal ? 'application-result' : null;
}

function appDialogInfo(info, app, refuseDialogs) {
  var category = appDialogCategory(info);
  if (!category) return null;
  return { app: app, category: category, title: info.title || '', buttons: info.buttons || [],
    stop: refuseDialogs === true || ['activation', 'sign-in', 'permission'].indexOf(category) !== -1,
    description: category + ' application dialog' };
}

function cancelFixtureMenu(menu, api, refuseDialogs) {
  if (refuseDialogs && api.role(menu) !== 'AXMenu') throw new Error('Fixture cancellation target is not an observed menu');
  if (api.cancel(menu)) return 'AXCancel';
  if (refuseDialogs) throw new Error('Fixture menu cancellation failed; Escape refused');
  api.escape();
  return 'Escape';
}

function dialogContents(element, api) {
  var result = { buttons: [], text: [] }, visited = 0;
  function visit(current, depth) {
    if (depth < 0 || ++visited > 4096) throw Object.assign(new Error('Application dialog inspection exceeded its bound (4096 elements)'),
      { code: 'FIXTURE_DIALOG_INSPECTION_INCOMPLETE' });
    api.children(current).forEach(function (child) {
      var role = api.text(child, 'AXRole');
      if (role === 'AXButton') result.buttons.push(api.text(child, 'AXTitle'));
      if (role === 'AXStaticText') result.text.push(api.text(child, 'AXValue'), api.text(child, 'AXTitle'));
      visit(child, depth - 1);
    });
  }
  visit(element, 16);
  return result;
}

function refuseFixtureDialogs(found) {
  if (!found.length) return;
  throw Object.assign(new Error('Application dialog present; fixture cleanup refused (' + found.map(function (item) {
    return item.category + ' "' + item.title + '" [' + (item.buttons || []).join(', ') + ']';
  }).join('; ') + ')'), { appDialog: found[0] });
}

var DISCARD_TITLES = ["Don't Save", 'Don’t Save'];
// Buttons a save prompt may carry besides Don't Save. Untitled buttons are icons and help; any other title keeps the refusal.
var SAVE_PROMPT_TITLES = DISCARD_TITLES.concat(['Save', 'Save…', 'Save...', 'Save As…', 'Save As...', 'Cancel', '']);

// Four Word cleanups refused the fixture's own save sheet as an app dialog (2026-10-18 claim runs), and Word answered -25205
// for a window's AXSheets at launch (2026-10-17). Where its sheet sits isn't measured, so a sheet counts as attached when
// AXSheets lists it, the window's children hold it, or the focused window is a sheet whose parent is this window. A focused
// alert (AXDialog) is marked as one, and must name the fixture file and nonce in its text.
function attachedSheets(window, app, api) {
  var sheets = api.children(window, 'AXSheets');
  if (sheets.length) return { sheets: sheets, source: 'AXSheets' };
  sheets = api.children(window).filter(function (child) { return api.text(child, 'AXRole') === 'AXSheet'; });
  if (sheets.length) return { sheets: sheets, source: 'AXChildren' };
  var focused = app && api.read ? api.read(app, 'AXFocusedWindow') : null;
  if (!focused || api.equal(focused, window)) return { sheets: [], source: null };
  var parent = function () { try { return api.read(focused, 'AXParent'); } catch (error) { if (error.code === -25205) return null; throw error; } };
  if (api.text(focused, 'AXRole') === 'AXSheet' && api.equal(parent(), window)) return { sheets: [focused], source: 'focused sheet' };
  if (api.text(focused, 'AXSubrole') === 'AXDialog') return { sheets: [focused], source: 'focused alert', alert: true };
  return { sheets: [], source: null };
}

// Only the exact fixture file's save prompt bypasses a dialog refusal. An unsupported title needs the retained AX reference,
// successful listing and setup's CG number instead. Numbers imports can lack a document URL;
// their nonce title and attached sheet still bind the discard to the retained window.
function fixtureDiscardSheet(window, request, api, app) {
  var located = fixtureDiscardPrompt(window, request, api, app);
  return located ? located.sheet : null;
}

function fixtureDiscardPrompt(window, request, api, app) {
  var token = request.runToken || request.token;
  if (!window || !token || !request.target || request.target[0] !== '/') return null;
  var rawDocument = api.text(window, 'AXDocument'), document = api.path(rawDocument), expected = api.path(request.target), title;
  try { title = api.title ? api.title(window) : api.text(window, 'AXTitle'); }
  catch (error) { if (error.code !== -25205) throw error; title = null; }
  var numbersImport = request.bundle === 'com.apple.iWork.Numbers' && request.mode === 'document' && /\.csv$/i.test(request.target);
  var unnamedImport = numbersImport && !rawDocument && typeof title === 'string' && title.indexOf(token) !== -1;
  if ((!unnamedImport && (!document || document !== expected)) || (title === null ?
      !(api.titleFree && api.titleFree(window, request, app)) : title.indexOf(token) === -1)) return null;
  var found = attachedSheets(window, app, api);
  if (found.alert && (numbersImport || request.requireAttachedSheet || title === null)) return null;
  if (found.sheets.length !== 1) return null;
  var sheet = found.sheets[0];
  if (!found.alert && api.text(sheet, 'AXRole') !== 'AXSheet') return null;
  if (request.wordFixtureDir) {
    // Word reports AXAttributeUnsupported for untitled sheets and static
    // labels. Button titles remain mandatory, including Don't Save.
    var readText = api.text;
    api = Object.assign({}, api, { text: function (node, attribute) {
      if (attribute === 'AXTitle' && (node === sheet || readText(node, 'AXRole') === 'AXStaticText')) return api.title(node) || '';
      return readText(node, attribute);
    } });
  }
  var content = dialogContents(sheet, api), buttons = content.buttons;
  if (request.wordFixtureDir && (buttons.length !== 3 || buttons.indexOf('Save') === -1 || buttons.indexOf('Cancel') === -1)) return null;
  var discardTitles = numbersImport ? DISCARD_TITLES.concat(['Delete']) : DISCARD_TITLES;
  var saveTitles = numbersImport ? SAVE_PROMPT_TITLES.concat(['Delete']) : SAVE_PROMPT_TITLES;
  if (buttons.filter(function (name) { return discardTitles.indexOf(name) !== -1; }).length !== 1 ||
      buttons.some(function (name) { return saveTitles.indexOf(name) === -1; }) ||
      appDialogCategory({ subrole: 'AXDialog', title: api.text(sheet, 'AXTitle'), text: content.text, buttons: buttons }) !== 'application-result') return null;
  if (found.alert) {
    var name = request.target.split('/').pop(), stem = name.lastIndexOf('.') > 0 ? name.slice(0, name.lastIndexOf('.')) : name;
    var said = content.text.join('\n');
    if (said.indexOf(stem) === -1 || said.indexOf(token) === -1) return null;
  }
  return { sheet: sheet, source: found.source, windowTitle: title, buttons: buttons, discardTitles: discardTitles };
}

// Bind the file window before requesting quit. Poll only its own save sheet,
// never an app-wide button search or an Apple event to Office.
function prepareOfficeQuitDiscard(request, app, api) {
  if (!request || request.mode !== 'document' || !request.target || request.target[0] !== '/' ||
      !(request.runToken || request.token)) throw new Error('Office quit fixture identity unavailable');
  var token = request.runToken || request.token, expected = api.path(request.target);
  if (!expected) throw new Error('Office quit fixture path unavailable');
  function matches(window) {
    var title = api.title ? api.title(window) : api.text(window, 'AXTitle');
    return api.path(api.text(window, 'AXDocument')) === expected && (title === null ?
      !!(api.titleFree && api.titleFree(window, request, app)) : title.indexOf(token) !== -1);
  }
  var windows = api.windows(app).filter(function (window) {
    if (api.bindRetained && request.fixtureWindow) api.bindRetained(window, request, app, request.fixtureWindow);
    return matches(window);
  });
  if (windows.length > 1) throw new Error('Ambiguous Office quit fixture window');
  var owned = windows[0], guarded = Object.assign({}, request, { refuseDialogs: true, requireAttachedSheet: true }), answered = false;
  // A modal left by the task can block ordinary quit. Refuse before quit so
  // the operator can dismiss it and resume the retained fixture.
  if (api.dialog) refuseFixtureDialogs(api.dialog(app, owned, guarded));
  return function (validateProcess) {
    if (!owned || answered || !api.exists(owned)) return;
    var validate = function () {
      var epoch;
      do {
        epoch = api.readEpoch();
        validateProcess();
        if (!matches(owned) || !api.listed(app, owned)) throw new Error('Office quit fixture window identity changed');
      } while (epoch !== api.readEpoch());
      validateProcess();
    };
    validate();
    // The existing guarded discard rechecks the exact sheet and accepts only
    // the save-prompt table's single Don't Save button.
    answered = api.discard(owned, validate, guarded, app) === true;
  };
}

function discardButtons(sheet, api, titles) {
  var result = [], visited = 0;
  (function visit(current, depth) {
    if (depth < 0 || ++visited > 512) throw new Error('Application dialog inspection exceeded its bound');
    api.children(current).forEach(function (child) {
      if (api.text(child, 'AXRole') === 'AXButton' && (titles || DISCARD_TITLES).indexOf(api.text(child, 'AXTitle')) !== -1) result.push(child);
      visit(child, depth - 1);
    });
  })(sheet, 8);
  return result;
}

function recoverFixtureApplications(request, api, clock) {
  var root = api.path(request.fixtureDir);
  if (request.fixtureMode !== 'document' || request.running !== false || request.launched !== true || !(request.startedAtMs > 0) || !request.runToken || !root || root === '/') {
    throw new Error('Owned fixture recovery identity unconfirmed');
  }
  var original;
  function inventory() {
    if (clock.check) clock.check();
    var plans = api.applications().map(function (target) {
      var pid = runningPid(target), date = target.launchDate;
      if (!(pid > 0) || runningBundle(target) !== request.bundle || !date || date.isNil() ||
          !(Number(date.timeIntervalSince1970) * 1000 >= request.startedAtMs)) throw new Error('Fixture process ownership unconfirmed');
      if (original && original.indexOf(pid) === -1) throw new Error('Fixture process identity changed during recovery');
      var app = api.app(target), excluded = [];
      if (api.cancelDialogs) api.cancelDialogs(Object.assign({}, request, { pid: pid,
        processStartedAtMs: (request.processes || []).filter(function (item) { return item.pid === pid; })
          .map(function (item) { return item.processStartedAtMs; })[0] }), function () { return api.application(pid); }, []);
      var listedWindows = api.windows(app);
      // A sheet may have its own AXWindows and CG entries. Exclude only a child
      // whose AXParent is one of this inventory's validated fixture windows.
      var documents = listedWindows.filter(function (window) {
        var parent = api.read ? api.read(window, 'AXParent') : null;
        return !parent || !listedWindows.some(function (candidate) { return api.equal(parent, candidate); });
      });
      var windows = documents.map(function (window) {
        var path = api.path(api.text(window, 'AXDocument'));
        var closeRequest = Object.assign({}, request, { mode: 'window', target: path, token: request.runToken, refuseDialogs: true });
        if (api.bindRetained) (request.fixtureWindows || []).forEach(function (receipt) {
          if (receipt.target === path) api.bindRetained(window, closeRequest, app, receipt);
        });
        var title = api.title ? api.title(window) : api.text(window, 'AXTitle');
        if (!path || path.indexOf(root + '/') !== 0 || (title === null ?
            !(api.titleFree && api.titleFree(window, closeRequest, app)) : title.indexOf(request.runToken) === -1)) {
          throw new Error('Fixture window outside owned run directory');
        }
        if (api.read && api.windowNumber) {
          var candidates = listedWindows.concat(attachedSheets(window, app, api).sheets);
          candidates.forEach(function (child) {
            var parent = api.read(child, 'AXParent');
            if (parent && api.equal(parent, window)) {
              var number = api.windowNumber(child, app);
              if (number && excluded.indexOf(number) === -1) excluded.push(number);
            }
          });
        }
        if (api.dialog(app, window, closeRequest).length) throw new Error('Application dialog present; fixture recovery refused');
        return { window: window, request: closeRequest };
      });
      if (!windows.length && (!request.pids || request.pids.indexOf(pid) === -1)) throw new Error('Empty fixture process ownership unconfirmed; recorded pid required');
      if (!windows.length && api.dialog(app, null, Object.assign({}, request, { refuseDialogs: true })).length) throw new Error('Application dialog present; fixture recovery refused');
      if (api.cgWindowCount(pid, excluded) > windows.length) throw new Error('Extra window in fixture process inventory; recovery refused');
      return { pid: pid, processStartedAtMs: Number(date.timeIntervalSince1970) * 1000, app: app, windows: windows };
    });
    return plans;
  }
  var plans = inventory();
  original = plans.map(function (plan) { return plan.pid; });
  var processes = plans.map(function (plan) { return { pid: plan.pid, processStartedAtMs: plan.processStartedAtMs }; });
  plans.forEach(function (plan) {
    plan.windows.forEach(function (item) {
      inventory();
      // Every action rechecks the whole app set as well as the retained window.
      var guarded = Object.create(api);
      guarded.closeButton = function (window, validate) {
        api.closeButton(window, function () { inventory(); validate(); });
      };
      guarded.discard = function (window, validate, closeRequest, app) {
        api.discard(window, function () { inventory(); validate(); }, closeRequest, app);
      };
      closeOwnedWindow(item.window, item.request, plan.app, guarded);
    });
  });
  inventory().forEach(function (plan) {
    quitFixtureApplication(plan.pid, request.bundle, function () { return api.application(plan.pid); }, {
      now: clock.now, wait: clock.wait, emit: clock.emit,
      check: function () {
        var remaining = inventory();
        if (remaining.some(function (item) { return item.windows.length; })) throw new Error('Owned fixture windows remain; quit refused');
      },
    });
  });
  if (inventory().length) throw new Error('Owned fixture processes still running');
  return { pids: original, processes: processes };
}

function nativeAX(state, clock) {
  var placementBound = false, retainedWindows = [], discardedWindows = [], unsupportedTitle = {}, finderCandidate = null;
  function roleValueDiagnostic(object) {
    var diagnostic = { roleNativeType: 'unavailable', roleNativeWindowEqual: 'unavailable', roleDeepWindowEqual: 'unavailable' };
    try { if (!object || (object.isNil && object.isNil())) return diagnostic; }
    catch (error) { return diagnostic; }
    try {
      var type = Number($.CFGetTypeID(object)), stringType = Number($.CFStringGetTypeID());
      if (isFinite(type) && type > 0 && isFinite(stringType) && stringType > 0)
        diagnostic.roleNativeType = type === stringType ? 'cf-string' : 'other';
    } catch (error) {}
    if (diagnostic.roleNativeType === 'cf-string') {
      try {
        var equal = Number($.CFEqual(object, $('AXWindow')));
        if (equal === 0 || equal === 1) diagnostic.roleNativeWindowEqual = equal === 1 ? 'yes' : 'no';
      } catch (error) {}
    }
    try {
      var deep = ObjC.deepUnwrap(object);
      if (typeof deep === 'string') diagnostic.roleDeepWindowEqual = deep === 'AXWindow' ? 'yes' : 'no';
    } catch (error) {}
    return diagnostic;
  }
  function refusedRoleCapture(capture) {
    if (!capture) return;
    var diagnostic = capture.roleValueProbe ? capture.roleValueProbe() : roleValueDiagnostic(null);
    delete capture.roleValueProbe;
    Object.assign(capture, diagnostic);
  }
  function read(element, attribute, titleOptional, capture) {
    var operation = function () {
      if (clock && clock.check) clock.check();
      if (state && state.officeWaiting && clock.now() >= state.officeDeadline) throw officeDeadlineError(state);
      var value = Ref();
      var code = Number($.AXUIElementCopyAttributeValue(element, $(attribute), value));
      if (capture) {
        capture.axCode = code;
        capture.roleReadCode = [0, -25212, -25202].indexOf(code) !== -1 ? code : 'other';
      }
      if (code === -25205 && attribute === 'AXTitle' && titleOptional) return unsupportedTitle;
      // These optional attributes can remain unsupported on a valid app
      // window. Their absence allows the existing nonce-title identity fallback.
      if (code === -25205 && state && (state.setup || state.cleanup || state.observation) &&
          ['AXDocument', 'AXURL', 'AXSheets', 'AXSubrole', 'AXMainWindow', 'AXWindows', 'AXChildren', 'AXValue', 'AXWindowNumber', 'AXParent', 'AXWindow', 'AXCancelButton', 'AXDefaultButton', 'AXIdentifier'].indexOf(attribute) !== -1) {
        if (state.office) state.officeLastError = { code: code, attribute: attribute };
        return null;
      }
      if (code === -25212 || (code === -25205 && !(state && (state.setup || state.cleanup || state.observation)))) return null;
      if (code !== 0) throw Object.assign(new Error('AX fixture read failed: ' + code + ' (' + attribute + ')'), { code: code, attribute: attribute });
      var nativeValue = value[0], object = ObjC.castRefToObject(nativeValue);
      if (capture) capture.roleValueProbe = function () { return roleValueDiagnostic(object); };
      return object;
    };
    var checked = function () {
      try { return operation(); }
      catch (error) {
        // A candidate read is classified by its caller after it proves this is
        // a vanished child. Parent and app reads still report failures here.
        if (!(error.code === -25202 && finderCandidate && equal(element, finderCandidate)) && clock && clock.debugFailure)
          clock.debugFailure('AX read ' + attribute, error);
        throw error;
      }
    };
    if (state && (state.cleanup || state.observation)) return cleanupRead(checked, state, clock);
    return state && state.officeWaiting ? checked() : setupRead(checked, state, clock);
  }
  function text(element, attribute, capture) {
    var value = read(element, attribute, undefined, capture), raw = value ? ObjC.unwrap(value) : value;
    // JXA can leave a CFString wrapped. Accept the exact native role, never an
    // arbitrary object's toString result, for Finder's ownership inventory.
    if (attribute === 'AXRole' && value && raw !== 'AXWindow') {
      var nativeRole = roleValueDiagnostic(value);
      if (capture) capture.roleValueProbe = function () { return nativeRole; };
      if (nativeRole.roleNativeType === 'cf-string' && nativeRole.roleNativeWindowEqual === 'yes') raw = 'AXWindow';
    }
    var result = value ? String(raw) : '';
    if (capture) {
      if (typeof raw === 'string' && ['AXApplication', 'AXSystemWide', 'AXWindow', 'AXSheet', 'AXDrawer', 'AXDialog', 'AXGroup', 'AXButton', 'AXScrollArea', 'AXUnknown'].indexOf(raw) !== -1)
        capture.roleKnown = raw;
      if (raw == null) capture.roleState = 'nil';
      else if (typeof raw !== 'string') capture.roleState = 'nonstring';
      else if (!raw) capture.roleState = 'empty';
      else if (['AXSheet', 'AXDialog', 'AXGroup', 'AXButton'].indexOf(raw) !== -1) capture.roleState = 'known-nonwindow';
      else if (raw !== 'AXWindow') capture.roleState = 'other-string';
    }
    return result;
  }
  var textOf = text;
  function children(element, attribute) {
    var values = read(element, attribute || 'AXChildren'), result = [];
    if (values) for (var index = 0; index < Number(values.count); index++) result.push(values.objectAtIndex(index));
    return result;
  }
  function press(element, beforePress, onAttempt) {
    if (clock && clock.check) clock.check();
    if (state && state.setup) { state.actionTaken = true; clock.emit({ stage: 'action', actionTaken: true }); }
    if (beforePress) beforePress();
    if (clock && clock.check) clock.check();
    if (onAttempt) onAttempt();
    var code = Number($.AXUIElementPerformAction(element, $('AXPress')));
    if (code !== 0) throw new Error('AX fixture press failed: ' + code);
  }
  function buttons(element, wanted, depth) {
    if (depth < 0) return [];
    var result = [];
    children(element).forEach(function (child) {
      var role = text(child, 'AXRole');
      if (role === 'AXButton' && wanted.indexOf(text(child, 'AXTitle')) !== -1) result.push(child);
      if (['AXGroup', 'AXSheet'].indexOf(role) !== -1) result = result.concat(buttons(child, wanted, depth - 1));
    });
    return result;
  }
  function dialog(app, owned, request) {
    if (!request.stopOnAppDialog && !request.refuseDialogs) return [];
    // Another window of the app can lack a title (Chess, 2026-10-16: -25205 on AXTitle of the focused window at cleanup). In this
    // scan a missing title reads as empty, so that window is still classified as a candidate instead of stopping the pass.
    var text = function (element, attribute) {
      try { return textOf(element, attribute); }
      catch (error) { if (error.code === -25205 && attribute === 'AXTitle') return ''; throw error; }
    };
    var matches = function (window, request) {
      try { return matchesOf(window, request); }
      catch (error) { if (error.code === -25205 && error.attribute === 'AXTitle') return false; throw error; }
    };
    // While the agent works, its own input moves focus: Finder's name editor opens and closes around a rename.
    // Two reads that disagree there are not a foreign panel (fnd2, nat2check t2 finder-rename), so this scan
    // takes one read. Setup and cleanup keep the retained Go to Folder panel's two-read check.
    var focused = state && state.observation && !state.cleanup ? read(app, 'AXFocusedWindow') : finderFolderFocus(app);
    var candidates = [];
    // A fixture window the task already closed is an invalid element (-25202, TextEdit 2026-10-16): it has no sheets left to scan.
    if (owned) { try { candidates = candidates.concat(children(owned, 'AXSheets')); } catch (error) { if (error.code !== -25202) throw error; } }
    if (focused && (!owned || !$.CFEqual(focused, owned))) {
      if (['AXDialog', 'AXSystemDialog'].indexOf(text(focused, 'AXSubrole')) !== -1 || text(focused, 'AXRole') === 'AXSheet') candidates.push(focused);
      else if (matches(focused, request)) candidates = candidates.concat(children(focused, 'AXSheets'));
      else if (!text(focused, 'AXDocument')) candidates.push(focused);
    }
    var found = [];
    function incomplete() {
      return { app: request.app, category: 'inspection-incomplete', title: '', buttons: [], stop: true,
        description: 'Application dialog inspection exceeded its bound. Dismiss the dialog, then resume cleanup.' };
    }
    var safeSheet;
    try { safeSheet = state.cleanup && owned && fixtureDiscardSheet(owned, request, promptApi, app); }
    catch (error) {
      if (error.code === 'FIXTURE_DIALOG_INSPECTION_INCOMPLETE') return [incomplete()];
      if (error.code !== -25202) throw error;
    }
    for (var index = 0; index < candidates.length; index++) {
      var candidate = candidates[index];
      if (safeSheet && $.CFEqual(candidate, safeSheet)) continue;
      // A dialog dismissed while it is read becomes an invalid element (-25202, Word's "All done" alert at cleanup,
      // 2026-10-16). It no longer exists, so it can't block cleanup.
      try {
        var info = { title: text(candidate, 'AXTitle'), subrole: text(candidate, 'AXSubrole'),
          document: text(candidate, 'AXDocument') };
        if (['AXSheet', 'AXDialog', 'AXSystemDialog'].indexOf(text(candidate, 'AXRole')) !== -1) info.subrole = 'AXDialog';
        if (['AXDialog', 'AXSystemDialog'].indexOf(info.subrole) !== -1 || /^(?:Microsoft )?(?:Word|Excel|PowerPoint|Mail|Numbers)$/.test(info.title)) {
          var content = dialogContents(candidate, { children: children, text: text });
          info.buttons = content.buttons; info.text = content.text;
        }
      } catch (error) {
        if (error.code === 'FIXTURE_DIALOG_INSPECTION_INCOMPLETE') { found.push(incomplete()); continue; }
        if (error.code === -25202) continue;
        throw error;
      }
      var record = appDialogInfo(info, request.app, request.refuseDialogs);
      if (record) found.push(record);
    }
    return found;
  }
  function equal(a, b) { return !!a && !!b && !!$.CFEqual(a, b); }
  function menu(app, name, titles, beforePress, refuseDialogs, finderBaseline, commandAttempt) {
    var bar = read(app, 'AXMenuBar');
    var files = children(bar).filter(function (item) { return text(item, 'AXTitle') === name; });
    if (files.length !== 1) throw new Error('Fixture needs the ' + name + ' menu');
    var trackedOpening = finderBaseline === true && state.bundle === 'com.apple.finder', commandGuard = trackedOpening ? beforePress : undefined;
    chooseFileMenu(files[0], titles, { tracksOpeningAttempt: trackedOpening, commandAttempt: commandAttempt,
      debugFailure: clock && clock.debugFailure,
      press: function (element, onAttempt) { press(element, commandGuard, onAttempt); }, children: children, text: text,
      beforePress: function () { commandGuard = beforePress; },
      enabled: function (item) { return Number(ObjC.unwrap(read(item, 'AXEnabled'))) === 1; }, cancel: function (menu) {
      if (clock && clock.check) clock.check();
      var method = cancelFixtureMenu(menu, { role: function (target) { return text(target, 'AXRole'); },
        cancel: function (target) { return Number($.AXUIElementPerformAction(target, $('AXCancel'))) === 0; },
        escape: function () {
        var pidRef = Ref();
        if (Number($.AXUIElementGetPid(app, pidRef)) !== 0) throw new Error('File-menu cancellation lost the app identity');
        var down = $.CGEventCreateKeyboardEvent(null, 53, true), up = $.CGEventCreateKeyboardEvent(null, 53, false);
        if (!down || !up) throw new Error('File-menu Escape could not be created');
        if (clock && clock.check) clock.check();
        $.CGEventPostToPid(Number(pidRef[0]), down); $.CGEventPostToPid(Number(pidRef[0]), up);
      } }, refuseDialogs === true || state.refuseDialogs);
      clock.emit({ stage: 'menu-cancel', menuCancelled: true, menuCancelMethod: method });
    }, inspect: function (items) {
      if (state.bundle === 'com.apple.finder') {
        clock.emit({ stage: 'menu-items', menuCommands: finderMenuDiagnostics(items, { text: text,
          enabled: function (item) { return Number(ObjC.unwrap(read(item, 'AXEnabled'))) === 1; } }) });
        return;
      }
      clock.emit({ stage: 'menu-items', menuItems: items.map(function (item) {
        var title = text(item, 'AXTitle');
        return /^New .+ Window$/.test(title) && title !== 'New Private Window' ? 'New <profile> Window' : title;
      }), menuCommands: items.map(function (item) { return { title: text(item, 'AXTitle'), enabled: Number(ObjC.unwrap(read(item, 'AXEnabled'))) === 1 }; }) });
    } });
  }
  function fileMenu(app, titles, beforePress, refuseDialogs, finderBaseline) { return menu(app, 'File', titles, beforePress, refuseDialogs, finderBaseline); }
  function path(value) {
    if (value && value[0] === '/') value = String(ObjC.unwrap($.NSURL.fileURLWithPath(value).absoluteString));
    if (!value || value.indexOf('file://') !== 0) return null;
    var url = $.NSURL.URLWithString(value);
    return url.isNil() || !url.isFileURL ? null : ObjC.unwrap(url.URLByResolvingSymlinksInPath.path);
  }
  function matchesOf(window, request, retained) { return matches(window, request, retained); }
  function matches(window, request, retained) {
    var document = text(window, 'AXDocument');
    if (document) {
      if (request.target && request.target.indexOf('http://') === 0) return document.indexOf(request.target) === 0;
      if (request.target && request.target.indexOf('https://') === 0) {
        var expected = $.NSURL.URLWithString(request.target), current = $.NSURL.URLWithString(document);
        if (expected.isNil() || current.isNil()) return false;
        var host = ObjC.unwrap(expected.host), scheme = ObjC.unwrap(expected.scheme);
        return scheme === 'https' && ObjC.unwrap(current.scheme) === 'https' && ObjC.unwrap(current.host) === host &&
          (host === 'www.target.com' || host === 'www.bestbuy.com');
      }
      var current = path(document), expected = request.target && request.target[0] === '/' ?
        path(String(ObjC.unwrap($.NSURL.fileURLWithPath(request.target).absoluteString))) : null;
      if (current && expected) {
        if (state && (state.cleanup || state.observation) && identityTitle(window) === null) return titleFree(window, request);
        return current === expected || (request.mode === 'folder' && current.indexOf(expected + '/') === 0);
      }
      return false;
    }
    var title = text(window, 'AXTitle');
    return request.mode === 'inherit' || title.indexOf(request.token) !== -1 ||
      (retained === true && request.mode === 'folder' && title === 'Archive');
  }
  function identityTitle(window) {
    var value = read(window, 'AXTitle', true);
    return value === unsupportedTitle ? null : value ? String(ObjC.unwrap(value)) : '';
  }
  function listed(app, window) {
    var values = read(app, 'AXWindows');
    if (!values) return undefined;
    for (var index = 0; index < Number(values.count); index++) if (equal(values.objectAtIndex(index), window)) return true;
    return false;
  }
  function cgWindows(pid, includeOtherLayers) {
    if (clock && clock.check) clock.check();
    var raw = $.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll, $.kCGNullWindowID);
    if (!raw || raw.isNil && raw.isNil()) throw new Error('Fixture CG window inventory unavailable');
    return ObjC.deepUnwrap(ObjC.castRefToObject(raw)).filter(function (window) {
      return Number(window.kCGWindowOwnerPID) === pid && (includeOtherLayers || Number(window.kCGWindowLayer) === 0);
    });
  }
  // Only a same-process, layer-zero pair can supply visibility for a bounds match.
  function fixtureWindows(rows, axMatch) {
    function visible(row) { return Number(row.kCGWindowIsOnscreen) === 1; }
    function valid(b) {
      return b && [b.X, b.Y, b.Width, b.Height].every(function (v) { return typeof v === 'number' && isFinite(v); }) &&
        b.Width > 0 && b.Height > 0;
    }
    function holds(host, child) {
      var a = host.kCGWindowBounds, b = child.kCGWindowBounds;
      return valid(a) && valid(b) && (a.Width > b.Width || a.Height > b.Height) &&
        a.X <= b.X && a.Y <= b.Y && a.X + a.Width >= b.X + b.Width && a.Y + a.Height >= b.Y + b.Height;
    }
    var docs = rows.filter(function (row) { return Number(row.kCGWindowLayer) === 0; });
    var hidden = docs.filter(function (row) {
      return row.kCGWindowIsOnscreen === undefined || row.kCGWindowIsOnscreen === false || row.kCGWindowIsOnscreen === 0;
    });
    var shown = docs.filter(visible);
    var shells = shown.filter(function (row) {
      return !row.kCGWindowName && (row.kCGWindowAlpha === undefined || Number(row.kCGWindowAlpha) > 0) &&
        Number(row.kCGWindowNumber) > 0;
    });
    function even(host, child) {
      var a = host.kCGWindowBounds, b = child.kCGWindowBounds;
      var dx = b.X - a.X, dy = b.Y - a.Y, right = a.Width - b.Width - dx, bottom = a.Height - b.Height - dy;
      var min = Math.min(dx, dy, right, bottom);
      return min > 0 && Math.max(dx, dy, right, bottom) - min < 0.5;
    }
    var paired = shown.slice();
    [true, false].forEach(function (centered) {
      var hosts = [], children = [];
      shells.forEach(function (host) {
        hidden.forEach(function (child) {
          if (holds(host, child) && (!centered || even(host, child))) {
            hosts.push(host); children.push(child);
          }
        });
      });
      children.forEach(function (child, index) {
        var host = hosts[index];
        if (hosts.indexOf(host) === hosts.lastIndexOf(host) && children.indexOf(child) === children.lastIndexOf(child) &&
            Number(child.kCGWindowNumber) > 0 && Number(child.kCGWindowNumber) !== Number(host.kCGWindowNumber) &&
            (centered || axMatch && axMatch(child))) paired[shown.indexOf(host)] = child;
      });
      shells = shells.filter(function (row) { return hosts.indexOf(row) < 0; });
      hidden = hidden.filter(function (row) { return children.indexOf(row) < 0; });
    });
    return paired;
  }
  function windowNumber(window, app) {
    var pid = Ref();
    if (Number($.AXUIElementGetPid(app, pid)) !== 0) throw new Error('Fixture window process unavailable');
    var now = clock && clock.now ? clock.now : Date.now, deadline = now() + 1000;
    var candidates = [], windows = [], direct = null, frame = null;
    function sameWindow() {
      return children(app, 'AXWindows').filter(function (item) { return equal(item, window); }).length === 1 &&
        text(window, 'AXRole') === 'AXWindow';
    }
    // Finder can expose an AX window before WindowServer publishes its final
    // bounds. Retry only this retained reference, within both time and poll caps.
    for (var attempt = 0; attempt < 11; attempt++) {
      if (attempt && (now() > deadline || !sameWindow())) break;
      candidates = cgWindows(Number(pid[0]), true);
      direct = read(window, 'AXWindowNumber');
      frame = null;
      if (direct && Number(ObjC.unwrap(direct)) > 0) {
        windows = candidates.filter(function (info) {
          return Number(info.kCGWindowLayer) === 0 && Number(info.kCGWindowNumber) === Number(ObjC.unwrap(direct));
        });
      } else {
        frame = api.frame(window);
        var bounds = frame && [frame.x, frame.y, frame.width, frame.height];
        var matchesFrame = function (info) {
          return bounds && bounds.every(function (value) { return typeof value === 'number' && isFinite(value); }) &&
            ['X', 'Y', 'Width', 'Height'].every(function (key, index) {
              return info.kCGWindowBounds && info.kCGWindowBounds[key] != null &&
                Math.abs(Number(info.kCGWindowBounds[key]) - bounds[index]) < 0.5;
            });
        };
        windows = fixtureWindows(candidates, matchesFrame).filter(matchesFrame);
      }
      var number = windows.length === 1 ? Number(windows[0].kCGWindowNumber) : null;
      if (number > 0 && number === Math.floor(number) && (!attempt || sameWindow())) return number;
      if (attempt === 10 || now() >= deadline || !sameWindow()) break;
      var delay = Math.min(100, deadline - now());
      if (delay <= 0) break;
      if (clock && clock.wait) clock.wait(delay);
      else $.NSThread.sleepForTimeInterval(delay / 1000);
    }
    if (clock && clock.debugFailure) {
      // Diagnostics never contain titles, paths or unfiltered CG dictionaries.
      // Failure to read diagnostic geometry must not replace the original stop.
      try {
        if (!frame) frame = api.frame(window);
      } catch (_) {}
      function numeric(value) { return value != null && isFinite(Number(value)) ? Number(value) : null; }
      var geometry = frame && { x: numeric(frame.x), y: numeric(frame.y), width: numeric(frame.width), height: numeric(frame.height) };
      try {
        clock.debugFailure('window number inputs', new Error(JSON.stringify({ axWindowNumberPresent: direct != null,
          axFrame: geometry, cgCandidateCount: candidates.length, cgCandidates: candidates.map(function (info) {
            var raw = info.kCGWindowBounds;
            return { layer: numeric(info.kCGWindowLayer), onscreen: info.kCGWindowIsOnscreen == null ? null : Number(info.kCGWindowIsOnscreen) === 1,
              bounds: raw ? { X: numeric(raw.X), Y: numeric(raw.Y), Width: numeric(raw.Width), Height: numeric(raw.Height) } : null };
          }), matchCount: windows.length })));
      } catch (_) {}
    }
    return null;
  }
  function retain(window, request, app, receipt) {
    var expected = request.target && request.target[0] === '/' ? path(request.target) : null;
    if (!expected || path(text(window, 'AXDocument')) !== expected || listed(app, window) !== true) return null;
    var number = windowNumber(window, app);
    if (!number || (receipt && (receipt.target !== expected || receipt.windowNumber !== number))) return null;
    var existing = retainedWindows.filter(function (item) { return equal(item.window, window); })[0];
    if (existing) return existing.receipt.target === expected && existing.receipt.windowNumber === number ? existing.receipt : null;
    var record = { target: expected, windowNumber: number };
    retainedWindows.push({ window: window, app: app, receipt: record });
    return record;
  }
  function titleFree(window, request, app) {
    if (!request) return false;
    var binding = retainedWindows.filter(function (item) { return equal(item.window, window); })[0];
    return !!binding && (!app || equal(app, binding.app)) && listed(binding.app, window) === true &&
      path(text(window, 'AXDocument')) === binding.receipt.target && path(request.target) === binding.receipt.target &&
      windowNumber(window, binding.app) === binding.receipt.windowNumber;
  }
  var promptApi = { text: text, title: identityTitle, titleFree: titleFree, children: children, path: path, read: read, equal: equal };
  var folderPanels = [];
  function finderPanelBinding(panel) {
    return folderPanels.filter(function (entry) { return equal(entry.reference, panel); })[0];
  }
  function finderSheetGeometry(panel) {
    var frame = null;
    try { frame = api.frame(panel); }
    catch (error) {
      // Geometry is optional only for the initial equality-only binding. A
      // bound sheet with missing geometry still fails finderSheetShape.
      if (error.code !== -25205 || ['AXPosition', 'AXSize'].indexOf(error.attribute) === -1) throw error;
    }
    var number = text(panel, 'AXWindowNumber');
    return { frame: frame && { x: frame.x, y: frame.y, width: frame.width, height: frame.height }, number: number };
  }
  function finderSheetShape(panel, receipt) {
    if (!receipt.sheetGeometry || !receipt.commandWindowConfirmed || !receipt.attempted ||
        text(panel, 'AXRole') !== 'AXSheet' || text(panel, 'AXIdentifier') !== 'GoToWindow' ||
        text(panel, 'AXSubrole') !== receipt.subrole || !equal(read(panel, 'AXParent'), receipt.window)) return false;
    var owner = read(panel, 'AXWindow');
    if (owner && !equal(owner, receipt.window)) return false;
    var current = finderSheetGeometry(panel), expected = receipt.sheetGeometry;
    return current.number === expected.number && !!current.frame && !!expected.frame &&
      ['x', 'y', 'width', 'height'].every(function (key) {
        return isFinite(current.frame[key]) && isFinite(expected.frame[key]) &&
          Math.abs(current.frame[key] - expected.frame[key]) <= 3;
      });
  }
  function finderCurrentSheet(receipt) {
    // Read the parent and app outside the candidate catch. Their invalidation
    // cannot establish that a sheet was dismissed.
    var inventories = [children(receipt.window, 'AXSheets'), children(receipt.window),
      children(receipt.app), api.windows(receipt.app)].map(function (nodes, inventory) {
      return nodes.filter(function (panel) {
        var previous = finderCandidate;
        finderCandidate = !equal(panel, receipt.window) && !equal(panel, receipt.app) ? panel : null;
        try {
          if (inventory > 0 && text(panel, 'AXRole') !== 'AXSheet') return false;
          if (inventory > 1 && !equal(read(panel, 'AXParent'), receipt.window)) return false;
          if (!finderSheetShape(panel, receipt)) throw new Error('Finder folder sheet identity changed');
          return true;
        } catch (error) {
          // A candidate can vanish between inventory and attribute reads.
          if (error.code === -25202 && finderCandidate) {
            if (clock && clock.debugTolerated) clock.debugTolerated('AX read ' + error.attribute, error);
            return false;
          }
          throw error;
        } finally { finderCandidate = previous; }
      });
    });
    // Each inventory must contain at most one sheet. Do not deduplicate distinct
    // references by their shape, which could hide a second attached sheet.
    if (inventories.some(function (panels) { return panels.length > 1; })) throw new Error('Finder folder sheet identity changed');
    var sheets = inventories[0], childSheets = inventories[1];
    if (!sheets.length && !childSheets.length && inventories.some(function (panels) { return panels.length; }))
      throw new Error('Finder folder sheet identity changed');
    return sheets[0] || childSheets[0] || null;
  }
  function finderPanelEqual(candidate, panel) {
    var receipt = finderPanelBinding(panel);
    if (!receipt || !receipt.sheetGeometry) return equal(candidate, panel);
    // Equality compares identity. Presence belongs to folderSheet/Exists and
    // the action guard. Recursively enumerating all four inventories here
    // multiplies a single guard into hundreds of AX round trips, including
    // when the candidate is the parent window rather than a sheet.
    if (!candidate || equal(candidate, receipt.window) || equal(candidate, receipt.app)) return false;
    try { return finderSheetShape(candidate, receipt); }
    catch (error) {
      // A vanished focus child is unequal. Actual parent/app inventory reads
      // remain in the presence checks and must still succeed.
      if (error.code === -25202) return false;
      throw error;
    }
  }
  function finderFocusEqual(candidate, panel) {
    // A dismissed retained reference can still appear in a final focus read.
    return equal(candidate, panel) || finderPanelEqual(candidate, panel);
  }
  function finderFolderFocus(app, previous, window, sheet, budget) {
    var now = clock && clock.now ? clock.now : Date.now, deadline = now() + 1000;
    budget = budget || { reads: 6 };
    var retained = folderPanels.filter(function (entry) {
      return equal(entry.app, app) && (!window || equal(entry.window, window)) &&
        (!sheet || equal(entry.reference, sheet));
    });
    var binding = retained.length === 1 ? retained[0] : null;
    var current = read(app, 'AXFocusedWindow');
    if (arguments.length === 1) {
      if (!binding) return current;
      previous = current;
      current = read(app, 'AXFocusedWindow');
    }
    while (true) {
      if (equal(current, previous) || (!current && !previous) ||
          (binding && finderPanelEqual(current, binding.reference) && finderPanelEqual(previous, binding.reference))) return current;
      // Only our retained window and its retained panel can trade focus during
      // an animation. A foreign or missing element fails on its first read.
      if (!binding || !((equal(previous, binding.window) && finderFocusEqual(current, binding.reference)) ||
          (finderFocusEqual(previous, binding.reference) && equal(current, binding.window))))
        throw new Error('Finder folder focus changed during validation');
      if (budget.deadline === undefined) budget.deadline = deadline;
      var remaining = budget.deadline - now();
      if (budget.reads-- <= 0 || remaining <= 0) throw new Error('Finder folder focus changed during validation');
      if (clock && clock.check) clock.check();
      if (clock && clock.wait) clock.wait(Math.min(100, remaining));
      else $.NSThread.sleepForTimeInterval(0.1);
      previous = current;
      current = read(app, 'AXFocusedWindow');
    }
  }
  function finderPanelShape(panel) {
    var role = text(panel, 'AXRole'), subrole = text(panel, 'AXSubrole');
    return (role === 'AXSheet' && ['', 'AXUnknown', 'AXDialog', 'AXSystemDialog', 'AXStandardWindow'].indexOf(subrole) !== -1) ||
      (role === 'AXWindow' && ['AXDialog', 'AXSystemDialog'].indexOf(subrole) !== -1)
      ? { role: role, subrole: subrole } : null;
  }
  function finderPanelParent(window, panel, app, receipt) {
    var owner = read(panel, 'AXWindow');
    if (owner && !equal(owner, panel) && !equal(owner, window)) return false;
    var attached = children(window, 'AXSheets').concat(children(window)).some(function (child) { return equal(child, panel); });
    for (var parent = read(panel, 'AXParent'), depth = 0; parent && depth < 12; parent = read(parent, 'AXParent'), depth++) {
      if (equal(parent, window)) return true;
      if (text(parent, 'AXRole') === 'AXWindow') return false;
      if (equal(parent, app)) break;
    }
    if (parent && !equal(parent, app)) return false;
    if (equal(owner, window) || attached) return true;
    // Standalone GoToWindow panels can name the app as parent and themselves
    // as AXWindow. Bind only after a guarded command on our new window.
    return !!receipt && receipt.attempted === true && receipt.commandWindowConfirmed === true &&
      equal(receipt.window, window) && text(panel, 'AXIdentifier') === 'GoToWindow' && equal(parent, app);
  }
  function finderPanelControls(panel) {
    var fields = [], combos = [], nodes = [], count = 0;
    function walk(node, depth) {
      if (depth > 6 || ++count > 128) throw new Error('Finder folder sheet exceeds bounded search');
      nodes.push(node);
      var role = text(node, 'AXRole');
      if (role === 'AXTextField') fields.push(node);
      if (role === 'AXComboBox') combos.push(node);
      children(node).forEach(function (child) { walk(child, depth + 1); });
    }
    walk(panel, 0);
    return { fields: fields.length ? fields : combos, nodes: nodes };
  }
  function finderPanelKey(app, window, panel, key, validate, onAttempt, expectedInput, expectedValue) {
    api.finderFolderGuard(app, window, panel);
    if (validate) validate();
    var input = read(app, 'AXFocusedUIElement'), within = false;
    for (var node = input, depth = 0; node && depth < 12; node = read(node, 'AXParent'), depth++) {
      if (finderPanelEqual(node, panel)) { within = true; break; }
      if (equal(node, app) || equal(node, window)) break;
    }
    if (!within || (expectedInput && !equal(input, expectedInput)) ||
        ['AXTextField', 'AXComboBox'].indexOf(text(input, 'AXRole')) === -1)
      throw new Error('Finder folder keyboard target unconfirmed');
    var pid = Ref();
    if (Number($.AXUIElementGetPid(api.folderSheet(window, app), pid)) !== 0 || !(Number(pid[0]) > 0))
      throw new Error('Finder folder keyboard target unconfirmed');
    var down = $.CGEventCreateKeyboardEvent(null, key, true), up = $.CGEventCreateKeyboardEvent(null, key, false);
    // CGEventRef is a C reference, without Objective-C's isNil method.
    if (!down || !up) throw new Error('Finder folder keyboard target unconfirmed');
    $.CGEventSetFlags(down, 0); $.CGEventSetFlags(up, 0);
    api.finderFolderGuard(app, window, panel);
    if (validate) validate();
    if (!equal(read(app, 'AXFocusedUIElement'), input)) throw new Error('Finder folder keyboard target unconfirmed');
    if (expectedValue !== undefined && text(input, 'AXValue') !== expectedValue) throw new Error('Finder folder path value unconfirmed');
    if (onAttempt) onAttempt();
    $.CGEventPostToPid(Number(pid[0]), down); $.CGEventPostToPid(Number(pid[0]), up);
  }
  var api = {
    emit: clock && clock.emit,
    title: identityTitle, titleFree: titleFree, retain: retain, windowNumber: windowNumber,
    processId: function (app) {
      var pid = Ref();
      if (Number($.AXUIElementGetPid(app, pid)) !== 0) throw new Error('Fixture window process unavailable');
      return Number(pid[0]);
    },
    windowNumberPresent: function (number, app) { return cgWindows(this.processId(app), true).some(function (window) {
      return Number(window.kCGWindowNumber) === number;
    }); },
    bindRetained: function (window, request, app, receipt) { return receipt ? retain(window, request, app, receipt) : null; },
    read: read, text: text, children: children, press: press, fileMenu: fileMenu, menu: menu, path: path,
    finderFolderGuard: function (app, window, sheet, receipt) {
      var self = this, focused = this.focused(app), budget = { reads: 6 };
      function refuseForeign(element) {
        // The sheet can arrive after folderSheet's poll but during this scan.
        // Adopt only through the same guarded command and parent checks.
        if (!sheet && window && receipt && receipt.attempted === true &&
            receipt.commandWindowConfirmed === true && equal(receipt.window, window))
          sheet = self.folderSheet(window, app, receipt);
        if (!sheet || !finderPanelEqual(element, sheet)) {
          if (text(element, 'AXIdentifier') === 'GoToWindow') throw new Error('Foreign Finder Go to Folder panel; setup refused');
          throw new Error('Foreign Finder dialog; folder setup refused');
        }
      }
      function inspect(element) {
        var role = text(element, 'AXRole'), subrole = text(element, 'AXSubrole');
        if (role === 'AXSheet' || ['AXDialog', 'AXSystemDialog'].indexOf(subrole) !== -1) refuseForeign(element);
        children(element, 'AXSheets').forEach(refuseForeign);
        // Some sheets are children but absent from AXSheets.
        if (role === 'AXWindow') children(element).forEach(function (child) {
          if (text(child, 'AXRole') === 'AXSheet' || ['AXDialog', 'AXSystemDialog'].indexOf(text(child, 'AXSubrole')) !== -1)
            refuseForeign(child);
        });
      }
      while (true) {
        // Resolve presence at scan boundaries. Comparisons below never recurse
        // into the inventories; the next action/wait gets a fresh scan.
        if (sheet && !this.folderSheet(window, app)) throw new Error('Finder folder sheet identity changed');
        this.windows(app).forEach(inspect);
        children(app).forEach(inspect);
        if (focused) inspect(focused);
        var node = read(app, 'AXFocusedUIElement'), depth = 0;
        for (; node && depth < 12; node = read(node, 'AXParent'), depth++) {
          inspect(node);
          if (text(node, 'AXRole') === 'AXWindow' || equal(node, app)) break;
        }
        if (node && depth === 12) throw new Error('Finder focused element ancestry unconfirmed');
        if (window) {
          if (!this.exists(window) || this.listed(app, window) !== true) throw new Error('Finder folder window vanished');
          if (sheet && !finderPanelEqual(this.folderSheet(window, app), sheet)) throw new Error('Finder folder sheet identity changed');
          // AXFocusedWindow can be the parent or its sheet. Never raise either.
          if (!equal(focused, window) && !(sheet && finderPanelEqual(focused, sheet))) throw new Error('Finder folder window lost focus');
          // Dialog inspection itself may span a focus change.
          var readsBefore = budget.reads, current = finderFolderFocus(app, focused, window, sheet, budget);
          if (sheet && budget.reads !== readsBefore && !this.folderSheet(window, app))
            throw new Error('Finder folder sheet identity changed');
          if (!equal(current, window) && !(sheet && finderPanelEqual(current, sheet))) throw new Error('Finder folder window lost focus');
          if (!equal(current, focused) && !(sheet && finderPanelEqual(current, sheet) && finderPanelEqual(focused, sheet))) {
            // Recheck the tree and ownership after waiting, within the same budget.
            focused = current;
            continue;
          }
        }
        return;
      }
    },
    finderPanelExists: function (panel) {
      var receipt = finderPanelBinding(panel);
      if (receipt && receipt.sheetGeometry) return !!finderCurrentSheet(receipt);
      // Even an invalid retained panel cannot excuse a failed parent/app read.
      var nodes = receipt ? children(receipt.window, 'AXSheets').concat(children(receipt.window),
        this.windows(receipt.app), children(receipt.app)) : [];
      var previous = finderCandidate;
      finderCandidate = receipt && !equal(panel, receipt.window) && !equal(panel, receipt.app) ? panel : null;
      try { if (!text(panel, 'AXRole')) return false; }
      catch (error) {
        if (error.code === -25202) {
          if (clock && clock.debugTolerated) clock.debugTolerated('AX read ' + error.attribute, error);
          return false;
        }
        throw error;
      } finally { finderCandidate = previous; }
      if (!receipt) return true;
      var focused = this.focused(receipt.app);
      if (focused) nodes.push(focused);
      for (var node = read(receipt.app, 'AXFocusedUIElement'), depth = 0; node && depth < 12; node = read(node, 'AXParent'), depth++) {
        nodes.push(node);
        if (equal(node, receipt.app)) break;
      }
      return nodes.some(function (item) { return equal(item, panel); });
    },
    finderPanelMatches: function (window, panel, receipt) {
      if (receipt && receipt.sheetGeometry)
        return equal(receipt.window, window) && !!finderCurrentSheet(receipt) &&
          (equal(panel, receipt.reference) || finderSheetShape(panel, receipt));
      var shape = finderPanelShape(panel);
      return !!shape && (!receipt || (receipt.attempted === true && equal(receipt.window, window) &&
        equal(receipt.reference, panel) && shape.role === receipt.role && shape.subrole === receipt.subrole &&
        (text(panel, 'AXIdentifier') === 'GoToWindow') === receipt.goToWindow)) &&
        finderPanelParent(window, panel, receipt && receipt.app, receipt);
    },
    folderSheet: function (window, app, receipt) {
      receipt = receipt || folderPanels.filter(function (entry) { return equal(entry.window, window); })[0];
      if (receipt && receipt.attempted !== true) return null;
      if (receipt && receipt.reference) {
        if (receipt.sheetGeometry) return finderCurrentSheet(receipt);
        return this.finderPanelExists(receipt.reference) && this.finderPanelMatches(window, receipt.reference, receipt) ? receipt.reference : null;
      }
      var candidates = children(window, 'AXSheets').concat(children(window));
      if (receipt) {
        candidates = candidates.concat(this.windows(app), children(app));
        var focused = this.focused(app);
        if (focused) candidates.push(focused);
        for (var node = read(app, 'AXFocusedUIElement'), depth = 0; node && depth < 12; node = read(node, 'AXParent'), depth++) {
          candidates.push(node);
          if (equal(node, app)) break;
        }
      } else {
        var hidden = this.hiddenSheet(app, window);
        if (hidden) candidates.push(hidden);
      }
      var found = [];
      var attached = children(window, 'AXSheets'), childSheets = children(window).filter(function (child) {
        return text(child, 'AXRole') === 'AXSheet';
      });
      var onlySheet = attached[0] || childSheets[0], sheetReceipt = null;
      if (receipt && receipt.commandWindowConfirmed && attached.length <= 1 && childSheets.length <= 1 && onlySheet &&
          text(onlySheet, 'AXIdentifier') === 'GoToWindow' && equal(read(onlySheet, 'AXParent'), window)) {
        sheetReceipt = Object.assign({}, receipt, { app: app, subrole: text(onlySheet, 'AXSubrole'), sheetGeometry: finderSheetGeometry(onlySheet) });
        if (!sheetReceipt.sheetGeometry.frame || !finderCurrentSheet(sheetReceipt)) sheetReceipt = null;
      }
      candidates.forEach(function (candidate) {
        if (equal(candidate, window) || found.some(function (item) {
          return equal(item, candidate) || (sheetReceipt && finderSheetShape(item, sheetReceipt) && finderSheetShape(candidate, sheetReceipt));
        })) return;
        var shape = finderPanelShape(candidate);
        if (shape && (receipt || shape.role === 'AXSheet') && finderPanelParent(window, candidate, app, receipt)) found.push(candidate);
      });
      if (found.length !== 1) return null;
      var panel = found[0];
      if (receipt) {
        var shape = finderPanelShape(panel);
        receipt.reference = panel; receipt.role = shape.role; receipt.subrole = shape.subrole; receipt.app = app;
        receipt.goToWindow = text(panel, 'AXIdentifier') === 'GoToWindow';
        if (shape.role === 'AXSheet' && receipt.goToWindow && receipt.commandWindowConfirmed &&
            equal(read(panel, 'AXParent'), window)) {
          var geometry = finderSheetGeometry(panel);
          if (geometry.frame) receipt.sheetGeometry = geometry;
        }
        folderPanels.push(receipt);
        if (clock && clock.emit) clock.emit({ stage: 'finder-panel-retained', panelRole: shape.role,
          panelSubrole: shape.subrole, panelParentConfirmed: true, referenceExported: false });
      }
      return panel;
    },
    cancelFolderPanel: function (app, window, panel, validate) {
      var self = this;
      function check() {
        if (validate) validate();
        if (!finderPanelEqual(self.folderSheet(window, app), panel)) throw new Error('Finder folder sheet identity changed');
      }
      if (clock && clock.check) clock.check();
      check();
      function dismissed() {
        for (var attempt = 0; attempt < 3 && self.finderPanelExists(panel); attempt++) self.wait();
        return !self.finderPanelExists(panel);
      }
      var goToWindow = text(self.folderSheet(window, app), 'AXIdentifier') === 'GoToWindow';
      if (goToWindow) {
        try { finderPanelKey(app, window, panel, 53, check); }
        catch (error) {
          if (clock && clock.debugFailure) clock.debugFailure('panel Escape', error);
          // Direct AX cancellation can still target our retained panel when a
          // focus change or unrelated dialog makes keyboard input unsafe.
          if (['Finder folder keyboard target unconfirmed', 'Finder folder window lost focus',
              'Finder folder focus changed during validation', 'Foreign Finder Go to Folder panel; setup refused',
              'Foreign Finder dialog; folder setup refused'].indexOf(error.message) === -1) throw error;
        }
        if (dismissed()) return;
        check();
        var closes = finderPanelControls(self.folderSheet(window, app)).nodes.filter(function (node) {
          return text(node, 'AXRole') === 'AXButton' && text(node, 'AXIdentifier') === 'CloseButton';
        });
        if (closes.length > 1) throw new Error('Finder folder sheet controls ambiguous');
        if (closes.length === 1) {
          press(closes[0], function () {
            check();
            var current = finderPanelControls(self.folderSheet(window, app)).nodes.filter(function (node) {
              return text(node, 'AXRole') === 'AXButton' && text(node, 'AXIdentifier') === 'CloseButton';
            });
            if (current.length !== 1 || !equal(current[0], closes[0])) throw new Error('Finder folder sheet identity changed');
          });
          if (dismissed()) return;
        }
      }
      check();
      var code = Number($.AXUIElementPerformAction(self.folderSheet(window, app), $('AXCancel')));
      if (code !== 0 && code !== -25206) throw new Error('Finder folder sheet cancellation failed: ' + code);
      if (dismissed()) return;
      check();
      var cancel = read(self.folderSheet(window, app), 'AXCancelButton'), explicit = !!cancel;
      if (!cancel) {
        var matches = buttons(self.folderSheet(window, app), ['Cancel'], 6);
        if (matches.length === 1) cancel = matches[0];
      }
      if (cancel && text(cancel, 'AXRole') === 'AXButton') {
        press(cancel, function () {
          check();
          var current = explicit ? read(self.folderSheet(window, app), 'AXCancelButton') : buttons(self.folderSheet(window, app), ['Cancel'], 6);
          if (explicit ? !equal(current, cancel) : current.length !== 1 || !equal(current[0], cancel))
            throw new Error('Finder folder sheet identity changed');
        });
        if (dismissed()) return;
      }
      if (!goToWindow) throw new Error('Finder folder sheet cancellation unavailable');
      var fields = finderPanelControls(self.folderSheet(window, app)).fields;
      if (fields.length === 1) {
        check();
        code = Number($.AXUIElementPerformAction(fields[0], $('AXCancel')));
        if (code !== 0 && code !== -25206) throw new Error('Finder folder sheet cancellation failed: ' + code);
        if (dismissed()) return;
      }
      throw new Error('Finder folder sheet cleanup unconfirmed');
    },
    submitFolder: function (window, sheet, target, validate, onNavigate) {
      var pidRef = Ref();
      if (Number($.AXUIElementGetPid(window, pidRef)) !== 0) throw new Error('Finder folder window process unavailable');
      var app = $.AXUIElementCreateApplication(Number(pidRef[0]));
      $.AXUIElementSetMessagingTimeout(app, 0.5);
      if (!finderPanelEqual(this.folderSheet(window, app), sheet)) throw new Error('Finder folder sheet identity changed');
      var currentSheet = this.folderSheet(window, app);
      var controls = finderPanelControls(currentSheet), fields = controls.fields;
      var go = buttons(currentSheet, ['Go'], 6);
      if (!go.length) {
        var defaultButton = read(currentSheet, 'AXDefaultButton');
        if (defaultButton && text(defaultButton, 'AXRole') === 'AXButton' &&
            controls.nodes.some(function (node) { return equal(node, defaultButton); })) go = [defaultButton];
      }
      var keyboard = go.length === 0 && text(currentSheet, 'AXIdentifier') === 'GoToWindow';
      if (fields.length !== 1 || !(go.length === 1 || keyboard) ||
          (keyboard && text(currentSheet, 'AXRole') === 'AXSheet' && !text(currentSheet, 'AXSubrole') &&
           (text(fields[0], 'AXRole') !== 'AXTextField' || text(fields[0], 'AXIdentifier') !== 'PathTextField')))
        throw new Error('Finder folder sheet controls ambiguous');
      if (clock && clock.check) clock.check();
      this.finderFolderGuard(app, window, sheet);
      if (validate) validate();
      if (clock && clock.check) clock.check();
      finderStep(clock, 'folder-path-write', function () {
        var code = Number($.AXUIElementSetAttributeValue(fields[0], $('AXValue'), $(target)));
        if (code !== 0) throw Object.assign(new Error('Finder folder AXValue failed: ' + code), { code: code, attribute: 'AXValue' });
        if (text(fields[0], 'AXValue') !== target) throw new Error('Finder folder path value unconfirmed');
      });
      var self = this;
      function beforeGo() {
        if (validate) validate();
        if (!finderPanelEqual(self.folderSheet(window, app), sheet)) throw new Error('Finder folder sheet identity changed');
        if (text(fields[0], 'AXValue') !== target) throw new Error('Finder folder path value unconfirmed');
      }
      if (keyboard) {
        finderStep(clock, 'folder-return', function () { finderPanelKey(app, window, sheet, 36, beforeGo, onNavigate, fields[0], target); });
      } else finderStep(clock, 'folder-go-button', function () {
        press(go[0], function () { self.finderFolderGuard(app, window, sheet); beforeGo(); }, onNavigate);
      });
    },
    applications: function () {
      var values = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(state.bundle), result = [];
      for (var i = 0; i < Number(values.count); i++) result.push(values.objectAtIndex(i));
      return result;
    },
    application: function (pid) {
      var value = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
      return value.isNil() || value.isTerminated ? null : value;
    },
    app: function (target) {
      var app = $.AXUIElementCreateApplication(runningPid(target));
      $.AXUIElementSetMessagingTimeout(app, 0.5);
      return app;
    },
    windows: function (app) {
      var values = read(app, 'AXWindows');
      if (!values) throw windowInventoryError('Fixture window inventory unavailable', 'malformed-list');
      var rawCount = values.count, count = Number(rawCount);
      if (rawCount == null || !isFinite(count) || count < 0 || count !== Math.floor(count))
        throw windowInventoryError('Fixture window inventory malformed', 'malformed-list', rawCount == null ? undefined : count);
      var result = [];
      for (var i = 0; i < count; i++) result.push(values.objectAtIndex(i));
      return result;
    },
    wordWindowsClear: function (pid, documentNumber, sheet) {
      return wordWindowsClear(cgWindows(pid), documentNumber, sheet, this);
    },
    cgWindowCount: function (pid, excluded, counts) {
      return cgWindows(pid).filter(function (window) {
        return (!counts || counts(window)) && (!excluded || excluded.indexOf(Number(window.kCGWindowNumber)) === -1);
      }).length;
    },
    readEpoch: function () { return state && state.readEpoch || 0; },
    wait: function () { $.NSThread.sleepForTimeInterval(0.1); },
    equal: function (a, b) { return !!a && !!b && !!$.CFEqual(a, b); },
    focused: finderFolderFocus,
    mainWindow: function (app) { return read(app, 'AXMainWindow'); },
    windowCount: function (app) { return children(app, 'AXWindows').length; },
    // true or false only when the app's window list was read; undefined when it couldn't be.
    listed: listed,
    cancelOpenMenus: function (app, request) {
      if (!request.menuAwayFile || !$.NSFileManager.defaultManager.fileExistsAtPath(request.menuAwayFile)) return 0;
      // One try per read. The ordinary cleanup read waits for a busy app, and this step may not use up the close's time.
      function once(element, attribute) {
        if (clock.check) clock.check();
        var value = Ref(), code = Number($.AXUIElementCopyAttributeValue(element, $(attribute), value));
        if (code === -25212) return null;
        if (code !== 0) throw Object.assign(new Error('AX menu read failed: ' + code + ' (' + attribute + ')'), { code: code });
        return ObjC.castRefToObject(value[0]);
      }
      return cancelOpenMenus(app, { read: once, emit: clock.emit, wait: this.wait,
        text: function (element, attribute) { return String(ObjC.unwrap(once(element, attribute))); },
        children: function (element) {
          var values = element ? once(element, 'AXChildren') : null, result = [];
          for (var i = 0; values && i < Number(values.count); i++) result.push(values.objectAtIndex(i));
          return result;
        },
        selected: function (item) { return Number(ObjC.unwrap(once(item, 'AXSelected'))) === 1; },
        cancel: function (menu) {
          if (clock.check) clock.check();
          return Number($.AXUIElementPerformAction(menu, $('AXCancel'))) === 0;
        } });
    },
    finderRole: function (window, diagnostic) {
      var capture = {};
      try {
        var role = text(window, 'AXRole', capture);
        if (diagnostic) diagnostic.role = role;
        if (capture.roleReadCode === 0 && ['AXWindow', 'AXScrollArea'].indexOf(capture.roleKnown) !== -1) return capture.roleKnown;
        refusedRoleCapture(capture);
        if (diagnostic) Object.assign(diagnostic, capture);
        return null;
      } catch (error) {
        refusedRoleCapture(capture);
        if (diagnostic) Object.assign(diagnostic, capture);
        if (error.code === -25202) { if (diagnostic) diagnostic.axCode = error.code; return null; }
        var fields = roleReadFields(capture);
        if (fields.length) error.message += ' [' + fields.join(' ') + ']';
        throw error;
      }
    },
    exists: function (window, diagnostic) {
      var capture = diagnostic ? {} : undefined;
      try {
        var role = text(window, 'AXRole', capture);
        if (diagnostic) diagnostic.role = role;
        if (role === 'AXWindow') return true;
        refusedRoleCapture(capture);
        if (diagnostic) Object.assign(diagnostic, capture);
        return false;
      }
      catch (error) {
        refusedRoleCapture(capture);
        if (diagnostic) Object.assign(diagnostic, capture);
        if (error.code === -25202) { if (diagnostic) diagnostic.axCode = error.code; return false; }
        var fields = roleReadFields(capture);
        if (fields.length) error.message += ' [' + fields.join(' ') + ']';
        throw error;
      }
    },
    matches: matches, dialog: dialog,
    cancelDialogs: function (request, application, owned) {
      if (request.launched !== true || request.running !== false) return;
      var target = application();
      if (!target) return;
      var app = this.app(target), api = this;
      try {
        var candidates = this.windows(app).filter(function (window) {
          return ['AXDialog', 'AXSystemDialog'].indexOf(text(window, 'AXRole')) !== -1 ||
            ['AXDialog', 'AXSystemDialog'].indexOf(text(window, 'AXSubrole')) !== -1;
        });
        // A quit/recovery helper has fresh references. Bind sheets only to a
        // currently matching retained fixture, never a restored owner document.
        owned = (owned || []).filter(function (item) { return item.window; });
        if (request.fixtureWindows) this.windows(app).forEach(function (window) {
          request.fixtureWindows.forEach(function (receipt) {
            var closeRequest = Object.assign({}, request, { mode: 'document', target: receipt.target, token: request.runToken, fixtureWindow: receipt });
            if (matches(window, closeRequest, true)) owned.push({ window: window, request: closeRequest });
          });
        });
        owned.forEach(function (item) {
          if (!api.exists(item.window)) return;
          candidates = candidates.concat(children(item.window, 'AXSheets'), children(item.window).filter(function (child) { return text(child, 'AXRole') === 'AXSheet'; }));
        });
      } catch (error) {
        if (clock.check) clock.check();
        clock.emit({ stage: 'fixture-dialog-read-failure', dialogReadFailure: { message: error.message, code: error.code || 'unknown' } });
        return;
      }
      if (candidates.length) {
        try { return cancelFixtureDialogs(request, application, owned, this, clock); }
        catch (error) {
          if (!error.dialogReadFailure || error.dialogCancelAttempted) throw error;
          if (clock.check) clock.check();
          clock.emit({ stage: 'fixture-dialog-read-failure', dialogReadFailure: { message: error.message, code: error.code || 'unknown' } });
        }
      }
    },
    readiness: function (app, request) {
      function describe(window) {
        if (!window) return { present: false };
        var document = text(window, 'AXDocument');
        var current = path(document), normalizedTarget = request.target && request.target[0] === '/' ?
          path(String(ObjC.unwrap($.NSURL.fileURLWithPath(request.target).absoluteString))) : null;
        return { present: true, matches: matches(window, request),
          documentKind: document.indexOf('file://') === 0 ? 'file-url' : document.indexOf('http') === 0 ? 'web-url' : document ? 'other' : 'absent',
          titleMatches: text(window, 'AXTitle').indexOf(request.token) !== -1,
          pathAvailable: !!current, pathMatchesNormalizedTarget: !!current && current === normalizedTarget };
      }
      return { focused: describe(read(app, 'AXFocusedWindow')), main: describe(read(app, 'AXMainWindow')) };
    },
    visibleFrame: function () {
      var screens = $.NSScreen.screens;
      if (!screens || Number(screens.count) < 1) throw new Error('Fixture display unavailable');
      var primary = screens.objectAtIndex(0), full = primary.frame, area = primary.visibleFrame;
      return { x: Number(area.origin.x), y: Number(full.size.height) - (Number(area.origin.y) + Number(area.size.height)),
        width: Number(area.size.width), height: Number(area.size.height) };
    },
    place: function (window, frame) {
      if (clock && clock.check) clock.check();
      if (!placementBound) {
        ObjC.bindFunction('malloc', ['void*', ['unsigned long']]);
        ObjC.bindFunction('free', ['void', ['void*']]);
        ObjC.bindFunction('AXValueCreate', ['id', ['int', 'void*']]);
        placementBound = true;
      }
      var set = function (attribute, type, boxed) {
        var bytes = $.malloc(32);
        try {
          boxed.getValue(bytes);
          if (clock && clock.check) clock.check();
          var code = Number($.AXUIElementSetAttributeValue(window, $(attribute), $.AXValueCreate(type, bytes)));
          if (code !== 0) throw Object.assign(new Error('Fixture window placement failed: ' + code + ' (' + attribute + ')'), { code: code });
        } finally { $.free(bytes); }
      };
      set('AXSize', 2, $.NSValue.valueWithSize($.NSMakeSize(frame.width, frame.height)));
      set('AXPosition', 1, $.NSValue.valueWithPoint($.NSMakePoint(frame.x, frame.y)));
    },
    // JXA's Ref('CGPoint') reads back as 0: copy the struct into bytes (plugins/sleight/lib/element-visibility.js).
    frame: function (window) {
      var pair = function (attribute, type) {
        var value = read(window, attribute);
        if (!value) return null;
        var bytes = $.NSMutableData.dataWithLength(16);
        if (!$.AXValueGetValue(value, type, bytes.mutableBytes)) return null;
        var boxed = $.NSValue.valueWithBytesObjCType(bytes.bytes, type === 1 ? '{CGPoint=dd}' : '{CGSize=dd}');
        var unwrapped = ObjC.deepUnwrap(type === 1 ? boxed.pointValue : boxed.sizeValue);
        return type === 1 ? [Number(unwrapped.x), Number(unwrapped.y)] : [Number(unwrapped.width), Number(unwrapped.height)];
      };
      var position = pair('AXPosition', 1), size = pair('AXSize', 2);
      return position && size ? { x: position[0], y: position[1], width: size[0], height: size[1] } : null;
    },
    raise: function (window) {
      if (clock && clock.check) clock.check();
      if (Number($.AXUIElementPerformAction(window, $('AXRaise'))) !== 0) throw new Error('Owned fixture window raise failed');
      if (clock && clock.check) clock.check();
      $.AXUIElementSetAttributeValue(window, $('AXMain'), $.kCFBooleanTrue);
    },
    finderInfoAllowed: function (away) {
      var files = $.NSFileManager.defaultManager;
      return files.fileExistsAtPath(away) && !files.fileExistsAtPath('/tmp/sleight-hold');
    },
    finderInfoWindow: function (window) {
      return text(window, 'AXSubrole') === 'AXStandardWindow' && text(window, 'AXIdentifier') === 'Info';
    },
    finderInfoFolder: function (window) {
      var pending = children(window), visited = 0, values = [];
      while (pending.length) {
        if (++visited > 256 || pending.length + visited > 256) return null;
        var element = pending.pop(), role = text(element, 'AXRole');
        if (role === 'AXStaticText' && text(element, 'AXIdentifier') === 'Where Value') values.push(text(element, 'AXValue'));
        if (role === 'AXScrollArea' || role === 'AXGroup') pending = pending.concat(children(element));
      }
      if (values.length !== 1) return null;
      var volume = Ref(), startup = $.NSURL.fileURLWithPath($('/'));
      if (!startup.getResourceValueForKeyError(volume, $.NSURLVolumeLocalizedNameKey, null)) return null;
      return finderInfoLocation(values[0], ObjC.unwrap(volume[0]));
    },
    finderInfoFile: function (folder, name) {
      var file = folder + '/' + name;
      if (path(file) !== file) return null;
      var attrs = $.NSFileManager.defaultManager.attributesOfItemAtPathError($(file), null);
      return attrs && ObjC.unwrap(attrs.objectForKey($.NSFileType)) === 'NSFileTypeRegular' ? file : null;
    },
    closeButton: function (window, validate, finderBaseline, checkedFinderApp) {
      var button = read(window, 'AXCloseButton');
      if (!button) throw new Error('Owned window has no close button');
      if (validate) validate();
      if (checkedFinderApp) {
        var epoch;
        do {
          epoch = api.readEpoch();
          if (text(button, 'AXRole') !== 'AXButton' || api.processId(button) !== api.processId(checkedFinderApp) ||
              !equal(read(window, 'AXCloseButton'), button)) throw new Error('Finder leftover close button identity changed');
          validate();
        } while (api.readEpoch() !== epoch);
        // Leftover cleanup must not mark the slot's new fixture as possibly open.
        if (clock && clock.check) clock.check();
        var code = Number($.AXUIElementPerformAction(button, $('AXPress')));
        if (code !== 0) throw new Error('AX fixture press failed: ' + code);
        return;
      }
      press(button, finderBaseline === true ? validate : undefined);
    },
    closesDocumentByButton: function () { return !!(state && (state.setupCase === 'cold-launch' || state.launchedByRun)); },
    closeDocument: function (app, validate, request, window) {
      var closeButton = this.closeButton;
      closeDocumentSafely(app, request, validate, {
        button: window && this.closesDocumentByButton() ? function (check) { closeButton(window, check); } : undefined,
        menu: function (target, beforePress) { fileMenu(target, ['Close Selected PDF Document', 'Close'], beforePress, request.refuseDialogs); },
        activate: function (target) {
          if (clock && clock.check) clock.check();
          var pidRef = Ref();
          if (Number($.AXUIElementGetPid(target, pidRef)) !== 0) throw new Error('Document activation lost the app identity');
          var running = $.NSRunningApplication.runningApplicationWithProcessIdentifier(Number(pidRef[0]));
          if (running.isNil() || !running.activateWithOptions(0)) throw new Error('Owned document app activation failed');
          clock.emit({ stage: 'foreground-fallback', foregroundFallback: true });
          waitForLaunch();
        },
      });
    },
    // A sheet among the window's children, or one the app's focused element sits in whose ancestry reaches this window or no
    // window at all. A sheet on another window is that window's. Single raw reads: an app that already quit has no sheet.
    hiddenSheet: function (app, window) {
      function raw(element, attribute) {
        if (clock && clock.check) clock.check();
        var value = Ref();
        return Number($.AXUIElementCopyAttributeValue(element, $(attribute), value)) === 0 ? ObjC.castRefToObject(value[0]) : null;
      }
      function role(element) { var value = raw(element, 'AXRole'); return value ? String(ObjC.unwrap(value)) : ''; }
      var kids = window && raw(window, 'AXChildren');
      if (kids) for (var index = 0; index < Number(kids.count); index++) if (role(kids.objectAtIndex(index)) === 'AXSheet') return kids.objectAtIndex(index);
      var node = raw(app, 'AXFocusedUIElement'), sheet = null;
      for (var depth = 0; node && depth < 12 && !sheet; depth++) {
        if (role(node) === 'AXSheet') sheet = node;
        else node = raw(node, 'AXParent');
      }
      if (!sheet) return null;
      for (var up = raw(sheet, 'AXParent'), level = 0; up && level < 12; up = raw(up, 'AXParent'), level++) {
        if (window && $.CFEqual(up, window)) return sheet;
        if (role(up) === 'AXWindow') return null;
      }
      return sheet;
    },
    discardable: function (window, request, app) { return fixtureDiscardSheet(window, request, promptApi, app); },
    discard: function (window, validate, request, app) {
      if (request && request.refuseDialogs) {
        if (discardedWindows.some(function (answered) { return equal(answered, window); })) return true;
        var prompt = fixtureDiscardPrompt(window, request, promptApi, app);
        if (!prompt) {
          if (!attachedSheets(window, app, promptApi).sheets.length) return;
          throw new Error('Unexpected owned fixture sheet; cleanup refused');
        }
        var discardButton = discardButtons(prompt.sheet, promptApi, prompt.discardTitles);
        if (discardButton.length !== 1) throw new Error('Unexpected owned fixture sheet; cleanup refused');
        if (validate) validate();
        var current = this.discardable(window, request, app);
        if (!current || !$.CFEqual(prompt.sheet, current)) throw new Error('Owned fixture sheet identity changed');
        var pressed = text(discardButton[0], 'AXTitle');
        if (request.wordFixtureDir) {
          var buttonsNow = discardButtons(current, promptApi, prompt.discardTitles);
          if (buttonsNow.length !== 1 || !equal(buttonsNow[0], discardButton[0]) || DISCARD_TITLES.indexOf(pressed) === -1)
            throw new Error('Word discard button changed');
          validate();
        }
        press(discardButton[0]);
        discardedWindows.push(window);
        if (clock && clock.emit) clock.emit({ stage: 'fixture-sheet', fixtureSheet: { pressed: pressed, source: prompt.source,
          windowTitle: prompt.windowTitle, buttons: prompt.buttons } });
        return true;
      }
      var sheets = children(window, 'AXSheets');
      if (!sheets.length) return;
      if (sheets.length !== 1) throw new Error('Unexpected owned fixture sheets');
      var plain = buttons(sheets[0], DISCARD_TITLES, 6);
      if (plain.length !== 1) throw new Error('Unexpected owned fixture sheet; cleanup refused');
      if (validate) validate();
      press(plain[0]);
    },
  };
  return api;
}

function hasLeftoverFixture(app, api) {
  var windows = api.windows(app);
  if (windows.length > 128) throw new Error('Fixture window inventory exceeded its bound');
  return windows.some(function (window) {
    var path = api.path(api.text(window, 'AXDocument'));
    return typeof path === 'string' && /^\/private\/tmp\/sleight-[^/]+\/.+/.test(path);
  });
}

function fixtureProcessInventory(bundle) {
  var apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(bundle), result = [];
  if (!apps || apps.isNil() || !(Number(apps.count) >= 0 && Number(apps.count) <= 32))
    throw new Error('Fixture process inventory unavailable');
  for (var i = 0; i < Number(apps.count); i++) {
    var app = apps.objectAtIndex(i);
    if (!app.isTerminated) result.push(app);
  }
  return result;
}

function cleanOfficeReporters(notBefore, applications, clock) {
  var bundle = 'com.microsoft.errorreporting';
  function born(app) {
    var date = app.launchDate;
    return date && !date.isNil() ? Number(date.timeIntervalSince1970) * 1000 : NaN;
  }
  function eligible() {
    clock.check();
    return applications().filter(function (app) {
      if (app.isTerminated || runningBundle(app) !== bundle) return false;
      var start = born(app);
      if (!isFinite(start) || !(runningPid(app) > 0)) throw new Error('Crash reporter identity unavailable');
      return start > notBefore;
    });
  }
  var candidates = eligible();
  if (!candidates.length) { clock.wait(1000); candidates = eligible(); }
  if (!candidates.length) return 0;
  if (candidates.length !== 1) throw new Error('Crash reporter identity ambiguous');
  var pid = runningPid(candidates[0]), start = born(candidates[0]);
  var current = eligible();
  if (!current.length) return 0;
  if (current.length !== 1 || runningPid(current[0]) !== pid || born(current[0]) !== start)
    throw new Error('Crash reporter identity changed');
  clock.check();
  if (!current[0].terminate) throw new Error('Crash reporter quit refused');
  for (var i = 0; i < 20; i++) {
    if (!eligible().length) return 1;
    clock.wait(200);
  }
  throw new Error('Crash reporter exit unconfirmed');
}

function run(argv) {
  var request = JSON.parse(argv[0]);
  function free() {
    if (request.stopOnLiveHold === true && $.NSFileManager.defaultManager.fileExistsAtPath('/tmp/sleight-hold'))
      throw Object.assign(new Error('Live hold exists; fixture stopped'), { liveHold: true });
    if (request.wordFixtureDir && request.menuAwayFile && !$.NSFileManager.defaultManager.fileExistsAtPath(request.menuAwayFile))
      throw new Error('OWNER_AWAY_REQUIRED');
  }
  free();
  if (request.mode === 'office-reporters') {
    function guard() {
      free();
      if (!request.ownerAwayFile || !$.NSFileManager.defaultManager.fileExistsAtPath(request.ownerAwayFile))
        throw new Error('OWNER_AWAY_REQUIRED');
    }
    if (!isFinite(request.notBefore) || !(request.notBefore > 0 && request.notBefore <= Date.now())) throw new Error('Invalid Office launch bound');
    return JSON.stringify({ quit: cleanOfficeReporters(request.notBefore, function () {
      return fixtureProcessInventory('com.microsoft.errorreporting');
    }, { check: guard, wait: function (ms) { guard(); waitForLaunch(ms / 1000); } }) });
  }
  if (request.mode === 'leftover-fixture-check') {
    if (['com.apple.TextEdit', 'com.microsoft.Word', 'com.microsoft.Excel'].indexOf(request.bundle) === -1)
      throw new Error('Invalid leftover fixture check');
    var api = nativeAX({ cleanup: true, bundle: request.bundle }, {
      check: free, now: function () { return Date.now(); }, wait: function (ms) { free(); waitForLaunch(ms / 1000); },
    });
    var apps = fixtureProcessInventory(request.bundle);
    if (apps.length && !$.AXIsProcessTrusted()) throw new Error('Accessibility unavailable for fixture inventory');
    if (apps.length > 1) throw new Error('Ambiguous fixture process');
    return JSON.stringify({ dirty: apps.length === 1 && hasLeftoverFixture(api.app(apps[0]), api) });
  }
  if (request.mode === 'finder-probe') return runFinderSetupProbe(request, free);
  if (request.mode === 'self-test') {
    var terminated = false;
    var fake = { processIdentifier: 42, bundleIdentifier: $('com.apple.Preview'),
      get terminate() { terminated = true; return true; } };
    return JSON.stringify({ quit: quitFixtureApplication(42, 'com.apple.Preview', function () {
      return terminated ? null : fake;
    }, { now: function () { return 0; }, wait: function () {}, emit: function () {} }), path: request.path ? String(ObjC.unwrap($.NSURL.fileURLWithPath(request.path).URLByResolvingSymlinksInPath.path)) : undefined });
  }
  if (request.bundle === 'com.apple.Safari' && ['quit', 'recover'].indexOf(request.mode) === -1) throw new Error('Safari setup requires the profile-proven created-window helper');
  var allowed = ['com.apple.Safari', 'com.apple.Preview', 'com.apple.finder',
    'com.apple.TextEdit', 'com.apple.calculator', 'com.apple.Chess', 'com.apple.dt.Devices', 'com.apple.iphonesimulator', 'net.imput.helium',
    'com.microsoft.Word', 'com.microsoft.Excel', 'com.microsoft.Powerpoint', 'com.apple.mail', 'com.apple.iWork.Numbers'];
  var webFixture = request.fixtureKind === 'web-page' && /^http:\/\/127\.0\.0\.1:[1-9]\d*\/[A-Za-z0-9_-]{1,80}\/$/.test(request.target || '');
  if (request.mode === 'recover') {
    if (allowed.indexOf(request.bundle) === -1 || request.bundle === 'com.apple.finder' || !$.AXIsProcessTrusted()) throw new Error('Invalid fixture recovery request');
    var recoveryClock = { check: free, now: function () { return Date.now(); }, wait: function (ms) { free(); waitForLaunch(ms / 1000); }, emit: emit };
    var recovered = recoverFixtureApplications(request, nativeAX({ cleanup: true, bundle: request.bundle }, recoveryClock), recoveryClock);
    emit({ stage: 'recovered', pids: recovered.pids, processes: recovered.processes });
    return true;
  }
  if (request.mode === 'quit') {
    if ((allowed.indexOf(request.bundle) === -1 && !webFixture) || request.bundle === 'com.apple.finder' || !(request.pid > 0)) throw new Error('Invalid launched app quit request');
    var quitClock = { check: free, now: function () { return Date.now(); }, wait: function (ms) { free(); waitForLaunch(ms / 1000); }, emit: emit,
      startedAtMs: Number(request.processStartedAtMs) || 0,
      reporterAbsent: request.ownerAway === true ? function () {
        var apps = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('com.microsoft.errorreporting');
        return !!apps && !apps.isNil() && Number(apps.count) === 0;
      } : null,
      windowless: function () { return windowlessProcess(request.pid, !!request.wordFixtureDir); },
      sameApp: function (target, bundle) {
        var url = target.bundleURL, expected = $.NSWorkspace.sharedWorkspace.URLForApplicationWithBundleIdentifier(bundle);
        if (!url || url.isNil() || !expected || expected.isNil()) return false;
        return ObjC.unwrap(url.URLByResolvingSymlinksInPath.path) === ObjC.unwrap(expected.URLByResolvingSymlinksInPath.path);
      } };
    quitClock.prepareCleanup = function (validateProcess) {
      if (request.wordFixtureDir) {
        if (!request.launched || request.running !== false || !(quitClock.startedAtMs >= request.startedAtMs) ||
            !quitClock.windowless().none) throw new Error('Word inventory unconfirmed before quit');
        validateProcess();
        return;
      }
      var quitApi = nativeAX({ cleanup: true, bundle: request.bundle }, Object.assign({}, quitClock, { check: validateProcess }));
      quitApi.cancelDialogs(request, function () { return $.NSRunningApplication.runningApplicationWithProcessIdentifier(request.pid); }, []);
    };
    if (/^com\.microsoft\.(Word|Excel)$/.test(request.bundle) && request.fixture && quitClock.startedAtMs > 0) {
      quitClock.prepareDiscard = function (validateProcess) {
        if (!$.AXIsProcessTrusted()) throw new Error('Accessibility is unavailable; Office quit sheet refused');
        var quitApi = nativeAX({ cleanup: true, bundle: request.bundle }, Object.assign({}, quitClock, { check: validateProcess }));
        return prepareOfficeQuitDiscard(request.fixture, quitApi.app({ processIdentifier: request.pid }), quitApi);
      };
    }
    return quitFixtureApplication(request.pid, request.bundle, function () {
      var value = $.NSRunningApplication.runningApplicationWithProcessIdentifier(request.pid);
      return value.isNil() || value.isTerminated ? null : value;
    }, quitClock);
  }
  if ((allowed.indexOf(request.bundle) === -1 && !webFixture) || !request.control || !request.mode || (webFixture && request.mode !== 'window')) throw new Error('Invalid fixture request');
  if (!$.AXIsProcessTrusted()) throw new Error('Accessibility is unavailable; fixture not opened');
  function emit(value) {
    if (state && value.stage === 'finder-relaunch') state.finderRecoveryPending = true;
    if (state && value.stage === 'finder-recovered') state.finderRecoveryPending = false;
    $.NSFileHandle.fileHandleWithStandardOutput.writeData($(JSON.stringify(value) + '\n').dataUsingEncoding($.NSUTF8StringEncoding));
  }
  function controlData() {
    free();
    var data = $.NSData.dataWithContentsOfFile(request.control);
    if (data.isNil()) {
      if (request.bundle === 'com.apple.finder' && state && state.setup) throw new Error('Finder setup control unavailable');
      return {};
    }
    var string = $.NSString.alloc.initWithDataEncoding(data, $.NSUTF8StringEncoding);
    var control;
    try { control = JSON.parse(ObjC.unwrap(string)); } catch (error) {}
    if (!control || typeof control.command !== 'string') {
      if (request.bundle === 'com.apple.finder' && state && state.setup) throw new Error('Finder setup control unavailable');
      return {};
    }
    return control;
  }
  function command() { return controlData().command || ''; }
  function application() {
    free();
    var matches = $.NSRunningApplication.runningApplicationsWithBundleIdentifier(request.bundle);
    // During a launch handoff the original and its successor can both be listed for a moment:
    // keep the original until it exits rather than failing setup.
    if (Number(matches.count) === 2 && state.setup && pid && !running && controlData().launched === true) {
      for (var i = 0; i < 2; i++) if (runningPid(matches.objectAtIndex(i)) === pid) return matches.objectAtIndex(i);
    }
    if (Number(matches.count) > 1) throw new Error('Ambiguous fixture process');
    return Number(matches.count) === 1 ? matches.objectAtIndex(0) : null;
  }
  var state = { bundle: request.bundle, setup: true, fresh: false, fixtureExists: false, actionTaken: false, retryWaitMs: 0, refuseDialogs: request.refuseDialogs === true };
  var clock = { check: function () { free(); if (state.setup) checkOpening(); }, now: function () { return Date.now(); }, wait: function (ms) { free(); waitForLaunch(ms / 1000); }, emit: emit,
    cleanupRequested: function () { return command() === 'close'; },
    finderObservation: function () { return controlData().finderObservation; } };
  var api = nativeAX(state, clock);
  var target, running, pid, app, previous, owned, observedDialogs = [];
  var pids = [], processHandoff, processStartedAtMs, finderBirth = null, handoffPending = false, launchStarted = clock.now();
  function processStart(value) {
    var date = value && value.launchDate;
    return date && !date.isNil() ? Number(date.timeIntervalSince1970) * 1000 : null;
  }
  function recordProcess(value) {
    var nextPid = runningPid(value);
    if (!(nextPid > 0) || pid === nextPid) return;
    if (pid) {
      if (!state.setup || running || controlData().launched !== true || processHandoff || owned || state.actionTaken ||
        String(ObjC.unwrap(value.bundleIdentifier)) !== request.bundle) throw new Error('Fixture process changed');
      var original = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
      // DeviceHub listed its successor while the original was still exiting (2026-10-10 10:31 UTC):
      // wait for the original to exit, within setup's own limits, rather than refusing the handoff.
      if (!original.isNil() && !original.isTerminated) { handoffPending = true; return; }
      // Adopt only a successor launched after this setup began, never an app someone opened before.
      var launched = value.launchDate;
      if (launched.isNil() || Number(launched.timeIntervalSince1970) * 1000 < launchStarted) throw new Error('Fixture successor predates this launch');
      processHandoff = { fromPid: pid, toPid: nextPid, elapsedMs: clock.now() - launchStarted };
      handoffPending = false;
      previous = null;
    }
    pid = nextPid;
    processStartedAtMs = processStart(value);
    // The login Finder has no AppKit launchDate, so its grade read binds this kernel birth instead.
    finderBirth = request.bundle === 'com.apple.finder' ? finderProcessBirth(pid) : null;
    // A recent launchDate alone proves nothing: only an earlier cold-launch
    // lease in this run can supply the exact process receipt.
    state.launchedByRun = processStartedAtMs > 0 && (request.launchedProcesses || []).some(function (process) {
      return process.pid === pid && process.bundle === request.bundle && runningBundle(value) === request.bundle &&
        process.processStartedAtMs === processStartedAtMs;
    });
    pids.push(pid);
    emit({ stage: processHandoff ? 'process-handoff' : 'identified-process', pid: pid,
      bundle: runningBundle(value) || request.bundle, processStartedAtMs: processStartedAtMs,
      pids: pids.slice(), processHandoff: processHandoff });
  }
  function checkOpening() {
    var control = controlData();
    if (control.command !== 'close' && control.cancelled !== true) return;
    // Ordinary cancellation may coincide with the launcher's exit. Record only
    // an eligible owned successor before ending setup, without any AX action.
    if (control.launched === true && !running) {
      var current = application();
      if (current) recordProcess(current);
    }
    throw new Error('Fixture opening interrupted before identity was recorded');
  }
  function checkAppDialog() {
    var dialogWindow = request.bundle === 'com.apple.finder' && !state.setup ? null : owned;
    var found = app && api.dialog(app, dialogWindow, request) || [];
    var blocking;
    found.forEach(function (dialog) {
      var key = JSON.stringify(dialog);
      if (observedDialogs.indexOf(key) === -1) {
        observedDialogs.push(key);
        emit({ stage: 'app-dialog', appDialog: dialog, pid: pid, running: running });
      }
      if (dialog.stop) blocking = dialog;
    });
    if (blocking) throw Object.assign(new Error(blocking.app + ' ' + blocking.category + ' dialog: stopped'), { appDialog: blocking });
  }
  function launchFacts() {
    return Object.assign({}, request, { pid: pid, processStartedAtMs: processStartedAtMs,
      launched: state.launchedByRun || !running && controlData().launched === true, running: state.launchedByRun ? false : running });
  }
  function cancelOwnedDialogs() {
    if (api.cancelDialogs) api.cancelDialogs(launchFacts(), application, [{ window: owned, request: request }]);
  }
  try {
  target = application();
  running = !!target;
  if (request.wordFixtureDir && running) throw new Error('Word cold launch required');
  state.fresh = !target || !!(target.launchDate && !target.launchDate.isNil() &&
    Number(target.launchDate.timeIntervalSince1970) * 1000 >= request.startedAtMs);
  state.setupCase = running ? 'already-running' : 'cold-launch';
  state.office = ['com.microsoft.Word', 'com.microsoft.Excel', 'com.microsoft.Powerpoint'].indexOf(request.bundle) !== -1;
  if (request.bundle === 'com.apple.finder') {
    target = ensureFinderAX({ application: application, probe: probeFinderAX }, Object.assign({}, clock, { check: checkOpening }));
    running = true;
    state.setupCase = 'already-running';
  }
  if (webFixture || request.bundle === 'com.apple.Safari') {
    emit({ stage: 'launch', running: running });
    target = waitForApplication(application, waitForLaunch);
  }
  if (target) {
    recordProcess(target); app = $.AXUIElementCreateApplication(pid);
    $.AXUIElementSetMessagingTimeout(app, 0.5);
    if (!state.office || running) previous = api.focused(app);
  }
  emit({ stage: 'identified', running: running, pid: pid, setupCase: state.setupCase });
  if (!state.office || running) checkAppDialog();
  checkOpening();
  if (webFixture || request.bundle === 'com.apple.Safari') {
    if (!target) {
      emit({ stage: 'untouched' });
      throw new Error('Browser process did not finish launching within ten seconds');
    }
    api.fileMenu(app, ['New Window']);
    for (var newTry = 0; newTry < 30; newTry++) {
      owned = api.focused(app);
      if (owned && !api.equal(owned, previous)) { state.fixtureExists = true; break; }
      owned = null; api.wait();
    }
    if (!owned) throw new Error('New browser fixture window unconfirmed');
  }
  emit({ stage: 'armed', running: running, pid: pid });
  var inherited = request.mode === 'inherit';
  while (command() !== 'opened') {
    checkOpening();
    // A launch can open the app, then fail before its remaining setup finishes.
    // Record that process while launch is pending, before cleanup can interrupt it.
    if (command() === 'launching') {
      target = application();
      if (target) recordProcess(target);
    }
    waitForLaunch();
  }
  if (request.bundle === 'com.apple.finder' && request.mode === 'folder') {
    owned = openFinderFolder(request, app, previous, api, Object.assign({}, clock, { check: checkOpening }), function (window) {
      owned = window;
      state.fixtureExists = true;
      bindFinderWindowNumber(window, request, app, api);
    });
  }
  function probeReadiness(attempt) {
    checkOpening();
    target = application();
    if (!target) return false;
    recordProcess(target);
    if (handoffPending) return false; // the original is still exiting: not ready, and never ready on it
    app = $.AXUIElementCreateApplication(pid);
    $.AXUIElementSetMessagingTimeout(app, 0.5);
    checkAppDialog();
    if (inherited) {
      var control = controlData();
      var condition = inheritReadyCondition(target, app, api, control);
      if (attempt === 0 || attempt === 199) emit({ stage: 'readiness', readiness: {
        finished: !!target.isFinishedLaunching,
        simulatorBooted: !!(control && control.simulatorBooted === true),
        pid: pid, inheritReady: condition || null,
      } });
      if (condition) { state.inheritReady = condition; return true; }
      return false;
    }
    if (attempt === 0 || attempt === 199) emit({ stage: 'readiness', readiness: api.readiness(app, request) });
    var current = owned || api.focused(app);
    if (!current) return false;
    if (request.mode === 'folder' && api.equal(current, previous)) {
      return false;
    }
    if (request.bundle === 'com.apple.finder' && request.mode === 'folder') {
      finderOwnedWindow(current, request, app, api);
      var navigation = finderNavigationLocation(current, request, api);
      finderOwnedWindow(current, request, app, api);
      return navigation.matched;
    }
    if (api.matches(current, request)) { owned = current; state.fixtureExists = true; return true; }
    return false;
  }
  var applicationReady = false;
  if (state.office) {
    var officeAttempt = 0;
    applicationReady = waitForOfficeFixture(function () { return probeReadiness(officeAttempt++); }, state, clock);
  } else {
    for (var attempt = 0; attempt < 200; attempt++) {
      if (probeReadiness(attempt)) { applicationReady = true; break; }
      if (inherited && target) waitForLaunch();
      else api.wait();
    }
  }
  if (!applicationReady) throw new Error(request.bundle === 'com.apple.finder' && request.mode === 'folder'
    ? 'Finder fixture navigation unconfirmed' : 'Fixture application readiness unconfirmed');
  if (!inherited && !owned) throw new Error('Fixture identity could not be established without a window inventory');
  if (!inherited && !api.matches(owned, request)) throw new Error('Fixture document identity unconfirmed');
  if (request.placement && !inherited) {
    var placement = placeFixtureWindow(owned, request.placement, api);
    if (!api.matches(owned, request)) throw new Error('Fixture document identity unconfirmed');
    emit({ stage: 'placement', placement: placement });
  }
  var fixtureWindow = !inherited && request.mode === 'document' && api.retain ? api.retain(owned, request, app) : null;
  if (request.wordFixtureDir) {
    request.fixtureWindow = fixtureWindow;
    wordInventory(owned, launchFacts(), app, api, application, 'ready');
    // Recovery can appear just after the requested document. Check again
    // before releasing the slot to its driver.
    waitForLaunch(1);
    checkOpening();
    wordInventory(owned, launchFacts(), app, api, application, 'ready');
  }
  emit({ stage: 'ready', pid: pid, pids: pids.slice(), processHandoff: processHandoff, fixtureWindow: fixtureWindow,
    finderCreatedAtMs: request.finderOwnership && request.finderOwnership.createdAtMs,
    processStartedAtMs: processStartedAtMs,
    inheritReady: state.inheritReady, bundle: runningBundle(target) || request.bundle,
    fresh: state.fresh, totalWaitMs: state.retryWaitMs, setupCase: state.setupCase,
    scrollAreasBaseline: request.finderScrollAreas && request.finderScrollAreas.scrollAreasBaseline,
    scrollAreasMatched: request.finderScrollAreas && request.finderScrollAreas.scrollAreasMatched });
  state.setup = false;
  var endReported = false, observationFailed = false;
  while (command() !== 'close') {
    state.observation = {};
    try {
      try { checkAppDialog(); }
      catch (error) {
        // A dialog stop or a live hold still ends the helper. Any other failed read while the agent works keeps
        // the lease: the grade still reads, and cleanup validates the window again before it closes it (fnd2).
        if (error.appDialog || error.liveHold) throw error;
        if (!observationFailed) {
          observationFailed = true;
          emit({ stage: 'observation-failure', observationFailure: finderStaticFailure(error) });
        }
      }
      if (!endReported && command() === 'grade') {
        endReported = true;
        var endState = 'unobserved';
        try {
          var current = application();
          var sameProcess = request.bundle === 'com.apple.finder'
            ? finderBirthParts(finderBirth) !== null && finderProcessBirth(pid) === finderBirth
            : processStartedAtMs > 0 && processStart(current) === processStartedAtMs;
          if (current && runningPid(current) === pid && sameProcess)
            endState = fixtureEndState(owned, request, app, api, fixtureWindow);
        } catch (error) { /* An unavailable read gives no credit. Keep the lease for cleanup. */ }
        emit({ stage: 'grade', endState: endState });
      }
    } finally {
      if (clock.cleanupRequested()) beginCleanup(state);
      state.observation = null;
    }
    api.wait();
  }
  beginCleanup(state);
  if (request.finderAdoption) request.finderObservation = controlData().finderObservation;
  target = cleanupTarget(application(), pid, request.bundle, function (value) {
    var found = $.NSRunningApplication.runningApplicationWithProcessIdentifier(value);
    return found.isNil() || found.isTerminated ? null : found;
  });
  if (target && runningPid(target) !== pid && runningPid(target) !== -1) throw new Error('Fixture process changed before cleanup');
  if (target && state.launchedByRun && processStart(target) !== processStartedAtMs) throw new Error('Fixture process changed before cleanup');
  if (request.wordFixtureDir) {
    if (target) closeWordFixture(owned, launchFacts(), app, api, application);
  } else {
    checkAppDialog();
    if (target) cancelOwnedDialogs();
    if (target && !inherited) closeOwnedWindow(owned, launchFacts(), app, api);
  }
  emit(target || inherited ? { stage: 'closed' } : { stage: 'closed', appAbsent: true, pid: pid });
  } catch (error) {
    var finderFailure = request.bundle === 'com.apple.finder' ? finderStaticFailure(error) : undefined;
    if (state.setup) {
      state.setup = false;
      state.cleanup = true;
      var cleanup, cleanupError = error.menuCleanupError, finderCleanupFailure = request.bundle === 'com.apple.finder' ? {} : undefined;
      try {
        if (request.wordFixtureDir) throw new Error('Word setup unconfirmed, retained cleanup refused');
        if (!error.appDialog) {
          try { checkAppDialog(); cancelOwnedDialogs(); }
          catch (cancelError) {
            cleanupError = [cleanupError, cancelError.message].filter(Boolean).join('; ');
            if (cancelError.appDialog) error.appDialog = cancelError.appDialog;
          }
        }
        cleanup = error.appDialog ? 'unconfirmed' : request.bundle === 'com.apple.finder' && !state.finderRecoveryPending && !state.actionTaken && !owned && !error.finderWindowRequested
          ? 'nothing created' : recoverSetup(owned, request, api, app, finderCleanupFailure);
      } catch (failure) {
        if (finderCleanupFailure) finderCleanupFailure = finderStaticFailure(failure);
        cleanupError = [cleanupError, failure.message].filter(Boolean).join('; ');
      }
      emit({ stage: 'setup-failure', fresh: state.fresh, running: running, setupCase: state.setupCase, actionTaken: state.actionTaken, pid: pid,
        pids: pids.slice(), processHandoff: processHandoff, cleanup: cleanup, cleanupError: cleanupError,
        finderFailure: finderFailure, finderCleanupFailure: finderCleanupFailure && finderCleanupFailure.failureReason ? finderCleanupFailure : undefined,
        finderMenuCleanupFailure: request.bundle === 'com.apple.finder' ? error.finderMenuCleanupFailure : undefined,
        finderAXError: request.bundle === 'com.apple.finder' && (error.finderAX || [-25204, -25205].indexOf(error.code) !== -1)
          ? { code: error.code, attribute: error.attribute, identityReason: error.identityReason } : undefined,
        totalWaitMs: state.retryWaitMs, readWait: state.readWait, launchWait: state.launchWait });
    } else if (finderFailure) emit({ stage: 'finder-failure', finderFailure: finderFailure,
      finderCleanupFailure: state.cleanup ? finderFailure : undefined,
      finderMenuCleanupFailure: error.finderMenuCleanupFailure });
    throw error;
  }
}
