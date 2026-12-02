// Run by `osascript -l JavaScript focus.js <pid> [url]`.
// Brings one specific Claude instance to the front and, when a URL is given, hands the deep link
// to that same process. Addressing by process id is what keeps two accounts apart: `open` would
// either start a duplicate instance (-n) or pick whichever instance macOS likes.
ObjC.import('AppKit');

function run(argv) {
  const pid = parseInt(argv[0], 10);
  const app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(pid);
  // The process id is remembered between clicks: make sure it is still Claude, not another app that got the number since.
  if (app.isNil() || !/\/Claude\.app\/Contents\/MacOS\/Claude$/.test(ObjC.unwrap(app.executableURL.path))) return 'not-running';
  let sent = 'none';
  if (argv[1]) {
    const GURL = 0x4755524c; // 'GURL': the "open this URL" Apple event
    const target = $.NSAppleEventDescriptor.descriptorWithProcessIdentifier(pid);
    const ev = $.NSAppleEventDescriptor.appleEventWithEventClassEventIDTargetDescriptorReturnIDTransactionID(GURL, GURL, target, -1, 0);
    ev.setParamDescriptorForKeyword($.NSAppleEventDescriptor.descriptorWithString(argv[1]), 0x2d2d2d2d); // '----'
    const err = Ref();
    ev.sendEventWithOptionsTimeoutError(1 /* no reply */, 5, err);
    sent = err[0] && !err[0].isNil() ? 'error ' + err[0].code : 'sent';
  }
  app.activateWithOptions($.NSApplicationActivateIgnoringOtherApps);
  return sent;
}
