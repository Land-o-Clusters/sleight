import assert from 'node:assert/strict';
import test from 'node:test';
import { DRIVER_CODES } from '../plugins/sleight/lib/mac-driver/protocol.mjs';
import { WAIT_PERSON_FAULT_IDS } from '../plugins/sleight/lib/mac-driver/wait-person-fault-ids.mjs';

// gpto4 replayed waitFor's person poll before its read (gint34-glide-r3 checkout stop). D157 deleted that poll from
// reads (protection 2 pauses input, not reads), so the replay, its trace receipts and the recorded fixture use went.
// The fault ID table the poll trace used stays pinned.

test('every native fault has its own stable poll ID outside the legacy index range', () => {
  const publishedCodes = `
    ACCESSIBILITY_REQUIRED ACTION_UNCONFIRMED ACTION_UNSUPPORTED AMBIGUOUS_APP AMBIGUOUS_ELEMENT
    APP_NOT_FOUND AX_TIMEOUT AX_UNAVAILABLE CAPTURE_ENCODING_FAILED CAPTURE_GEOMETRY_CHANGED
    CAPTURE_SCALE_INVALID CAPTURE_SIZE_LIMIT CAPTURE_TARGET_INVALID CAPTURE_UNAVAILABLE CAPTURE_UNSUPPORTED
    CLIPBOARD_CHANGED CLIPBOARD_RESTORE_FAILED DEADLINE_EXCEEDED DRIVER_INTERNAL DRIVER_PROTOCOL
    DRIVER_VERSION_MISMATCH ELEMENT_DISABLED IDENTITY_CHANGED IDENTITY_UNVERIFIED INVALID_PARAMS
    LAUNCH_FAILED METHOD_NOT_FOUND NO_WINDOWS_AVAILABLE MENU_BELIEF_UNAVAILABLE OUTPUT_LIMIT
    PASTE_UNCONFIRMED_CLIPBOARD_HELD PERSON_TOOK_OVER PERSON_HOLDS_MODIFIER SECURE_INPUT_ACTIVE KEY_FOCUS_UNAVAILABLE
    SCREEN_LOCKED SCREEN_RECORDING_REQUIRED SECURE_FIELD STALE_ELEMENT STALE_READ TARGET_CHANGED READ_FIRST_REQUIRED
    USER_STOPPED VALUE_NOT_SETTABLE VALUE_UNREADABLE WINDOW_NOT_FOUND
  `.trim().split(/\s+/);
  assert.deepEqual(Object.entries(WAIT_PERSON_FAULT_IDS).slice(0, publishedCodes.length),
    publishedCodes.map((code, index) => [code, 1001 + index]));
  assert.ok(Object.values(WAIT_PERSON_FAULT_IDS).slice(publishedCodes.length).every(id => id > 1046));
  for (const code of Object.keys(DRIVER_CODES))
    assert.ok(Object.hasOwn(WAIT_PERSON_FAULT_IDS, code), `missing stable ID for ${code}`);
  const ids = Object.values(WAIT_PERSON_FAULT_IDS);
  assert.ok(ids.every(id => Number.isSafeInteger(id) && id >= 1000));
  assert.equal(new Set(ids).size, ids.length);
});
