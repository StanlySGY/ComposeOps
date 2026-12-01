"""Pin an existing process with pidfd, verify identity, then send SIGTERM. Never kill by numeric PID."""
import os, signal, sys
pid, boot, ticks, uid = int(sys.argv[1]), sys.argv[2], sys.argv[3], int(sys.argv[4])
if pid <= 1 or pid == os.getpid() or uid != os.getuid(): raise PermissionError('process identity not authorized')
fd = os.pidfd_open(pid)
try:
    if open('/proc/sys/kernel/random/boot_id').read().strip() != boot: raise RuntimeError('boot identity changed')
    text = open('/proc/%d/stat' % pid).read()
    if text[text.rfind(')')+2:].split()[19] != ticks: raise RuntimeError('PID identity changed')
    if os.stat('/proc/%d' % pid).st_uid != uid: raise PermissionError('owner changed')
    signal.pidfd_send_signal(fd, signal.SIGTERM)
finally:
    os.close(fd)
