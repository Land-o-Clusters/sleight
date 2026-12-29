#!/usr/bin/env python3
"""Hold a kernel lock until the runner closes its private control pipe."""
import fcntl
import json
import os
import stat
import sys
import time

path = sys.argv[1]
fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
s = os.fstat(fd)
if not stat.S_ISREG(s.st_mode) or s.st_uid != os.getuid() or stat.S_IMODE(s.st_mode) != 0o600 or s.st_nlink != 1:
    sys.exit(65)
try:
    fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
except BlockingIOError:
    print('BUSY', flush=True)
    sys.exit(73)
print('LOCKED', flush=True)
# A live job's group must stay excluded if the runner dies. Only liveness is read.
record = None
for line in sys.stdin:
    record = json.loads(line)
if record:
    def alive(pid):
        try:
            os.kill(pid, 0)
            return True
        except ProcessLookupError:
            return False
        except PermissionError:
            return True
    while alive(record['pid']) or alive(-record['pgid']):
        time.sleep(0.25)
os.close(fd)
