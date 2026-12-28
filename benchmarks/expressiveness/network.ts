import type { SessionCommand } from '@anyswarm/core/sessions';

// Linux UAPI, Landlock ABI 4. Apply only to the native process tree in this
// experiment. A Docker internal bridge can still reach its host-side gateway.
// Network rules match TCP ports. They do not match IP addresses or cover UDP.
const restrict = `
import ctypes, os, platform, struct, sys
if platform.machine() not in ('x86_64', 'aarch64'):
    raise RuntimeError('Unsupported Landlock syscall architecture')
libc = ctypes.CDLL(None, use_errno=True)
def checked(value):
    if value < 0:
        code = ctypes.get_errno()
        raise OSError(code, os.strerror(code))
    return value
create, add, enter = 444, 445, 446
if checked(libc.syscall(create, 0, 0, 1)) < 4:
    raise RuntimeError('Landlock ABI 4 is required')
bind_tcp, connect_tcp, net_port = 1, 2, 2
rules = struct.pack('=QQ', 0, bind_tcp | connect_tcp)
fd = checked(libc.syscall(create, rules, len(rules), 0))
try:
    for value in sys.argv[1].split(','):
        rule = struct.pack('=QQ', connect_tcp, int(value))
        checked(libc.syscall(add, fd, net_port, rule, 0))
    checked(libc.prctl(38, 1, 0, 0, 0)) # PR_SET_NO_NEW_PRIVS
    checked(libc.syscall(enter, fd, 0))
finally:
    os.close(fd)
os.execv(sys.argv[2], sys.argv[2:])
`;

export function restrictTcp(command: SessionCommand, ports: number[]): SessionCommand {
  if (!ports.length || ports.some(p => !Number.isInteger(p) || p <= 0 || p > 65535) || !command.command.startsWith('/'))
    throw Error('Require explicit TCP destination ports and an absolute command');
  return { ...command, command: '/usr/bin/python3', args: [
    '-I', '-B', '-c', restrict, [...new Set(ports)].join(','), command.command, ...command.args ?? [],
  ] };
}
