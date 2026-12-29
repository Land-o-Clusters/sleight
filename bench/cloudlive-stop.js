// JXA. Re-read the exact cloud launch identity immediately before signaling.
// No dialog handling or application scripting.
ObjC.import('AppKit');
ObjC.bindFunction('kill', ['int', ['int', 'int']]);

function run(argv) {
  var pid = Number(argv[0]), started = Number(argv[1]);
  if (!(pid > 1 && pid <= 2147483647 && Math.floor(pid) === pid && started > 0 && isFinite(started)))
    throw Error('Invalid TextEdit launch identity');
  var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  if (app.isNil() || app.isTerminated) return;
  if (ObjC.unwrap(app.bundleIdentifier) !== 'com.apple.TextEdit' ||
      Number(app.processIdentifier) !== pid || app.launchDate.isNil() ||
      Number(app.launchDate.timeIntervalSince1970) * 1000 !== started)
    throw Error('TextEdit launch identity changed');
  if ($.kill(pid, 15) !== 0) throw Error('TextEdit SIGTERM failed');
}
