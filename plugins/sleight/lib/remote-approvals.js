// Read-only CoreGraphics, Foundation and LaunchServices metadata. No AX API, event tap, Apple event or permission request.
// Standalone JXA helpers share this read (checked by presence-clocks). Quartz HID answers unless it is stuck: over 5 s
// older than both HIDIdleTime and the session. sleight's typing restarts HIDIdleTime but not the session, and other
// software's posts do the opposite (live, 2026-12-22), so a stuck Mac takes the older of the two.
function deviceIdleSeconds(type = 0xFFFFFFFF) {
  const age = (state, of = 0xFFFFFFFF) => $.CGEventSourceSecondsSinceLastEventType(state, of);
  const hid = age(1), session = age(0), own = type === 0xFFFFFFFF ? hid : age(1, type);
  const seen = type === 0xFFFFFFFF ? session : age(0, type);
  let device; // left unread, the answer is 0: input now
  try {
    ObjC.import('IOKit');
    const service = $.IOServiceGetMatchingService(0, $.IOServiceMatching('IOHIDSystem'));
    if (service) try { device = (ObjC.unwrap($.IORegistryEntryCreateCFProperty(service, $('HIDIdleTime'), null, 0)) ?? NaN) / 1e9; }
    finally { $.IOObjectRelease(service); }
  } catch (_) {}
  if (![hid, session, device, own, seen].every(n => Number.isFinite(n) && n >= 0)) return 0;
  return hid > session + 5 && hid > device + 5 ? Math.max(device, seen) : own;
}

function readPresence(api) {
  var session = api.session(), idle = api.idle();
  if (!session || !isFinite(idle) || idle < 0) return {};
  return { idleSeconds: idle, locked: session.kCGSSessionOnConsoleKey !== true ||
    session.kCGSessionLoginDoneKey !== true || session.CGSSessionScreenIsLocked === true || session.CGSSessionScreenIsLocked === 1 };
}
function readCatalog(api) {
  var apps = api.applications(), defaults = {};
  ['mailto:', '.docx', '.xlsx', '.pptx', '.ics', 'https:'].forEach(function (key) {
    try { var id = api.defaultApp(key); if (typeof id === 'string' && id) defaults[key] = id; } catch (_) {}
  });
  return { apps: apps, defaults: defaults };
}
function nativeMetadata() {
  ObjC.import('AppKit'); ObjC.import('CoreGraphics'); ObjC.import('CoreServices');
  var unwrap = function (value) { return value ? ObjC.deepUnwrap(ObjC.castRefToObject(value)) : null; };
  var fm = $.NSFileManager.defaultManager;
  return {
    idle: deviceIdleSeconds,
    session: function () { return unwrap($.CGSessionCopyCurrentDictionary()); },
    applications: function () {
      var result = [], seen = {}, count = 0;
      function visit(path, depth) {
        if (depth > 5 || count > 20000) return;
        var entries = ObjC.deepUnwrap(fm.contentsOfDirectoryAtPathError($(path), null)) || [];
        entries.forEach(function (entry) {
          count++;
          if (entry[0] === '.') return;
          var full = path + '/' + entry;
          // Do not follow aliases or symlinks out of the ordinary app directories.
          var attrs = fm.attributesOfItemAtPathError($(full), null);
          if (!attrs || ObjC.unwrap(attrs.objectForKey($.NSFileType)) !== 'NSFileTypeDirectory') return;
          if (/\.app$/i.test(entry)) {
            var bundle = $.NSBundle.bundleWithPath($(full)); if (!bundle) return;
            var id = ObjC.unwrap(bundle.bundleIdentifier); if (!id) return;
            var info = ObjC.deepUnwrap(bundle.infoDictionary) || {}, local = ObjC.deepUnwrap(bundle.localizedInfoDictionary) || {};
            var filename = entry.replace(/\.app$/i, ''), display = local.CFBundleDisplayName || info.CFBundleDisplayName ||
              local.CFBundleName || info.CFBundleName || filename;
            // Canonicalize a path, but keep distinct installed copies ambiguous even when their bundle IDs match.
            var real = ObjC.unwrap($(full).stringByResolvingSymlinksInPath);
            if (seen[real]) return; seen[real] = true;
            result.push({ id: id, name: display, names: [display, info.CFBundleName, local.CFBundleName, filename].filter(Boolean), path: real });
          } else visit(full, depth + 1);
        });
      }
      // macOS keeps Safari in its app Cryptex and only links to it from /Applications.
      ['/Applications', '/System/Applications', '/System/Cryptexes/App/System/Applications', ObjC.unwrap($.NSHomeDirectory()) + '/Applications'].forEach(function (root) { visit(root, 0); });
      return result;
    },
    defaultApp: function (key) {
      if (key.slice(-1) === ':') return unwrap($.LSCopyDefaultHandlerForURLScheme($(key.slice(0, -1))));
      var uti = $.UTTypeCreatePreferredIdentifierForTag($.kUTTagClassFilenameExtension, $(key.slice(1)), null);
      return uti ? unwrap($.LSCopyDefaultRoleHandlerForContentType(uti, $.kLSRolesAll)) : null;
    }
  };
}
function run(argv) {
  try {
    var request = JSON.parse(argv[0] || '{}'), api = nativeMetadata();
    if (request.operation === 'presence') return JSON.stringify(readPresence(api));
    if (request.operation === 'catalog') return JSON.stringify(readCatalog(api));
    return JSON.stringify({ error: 'Unknown metadata operation' });
  } catch (_) { return JSON.stringify({ error: 'Mac presence or app metadata unavailable' }); }
}
