# The PC's half of a Strata session (bin/workshop-strata.mjs is the Mac's). The relay sends this file over
# SSH to Strata's own Python, with one JSON line of settings, then a "beat" every few seconds. It starts
# Strata on the PC's loopback and ends it on "stop", or when the beats stop: closing SSH alone leaves a
# Windows process running, so a Mac that slept, crashed or left the network would keep the GPU for nothing.
# Everything it starts is in one Windows job that the kernel ends with this process, however it ends.
# It answers in lines of "@strata {json}": loading, ready, busy, unsure, failed, ollama.
import ctypes, json, os, socket, subprocess, sys, threading, time, urllib.error, urllib.request
from ctypes import wintypes

SILENT_S = 45
LOAD_S = 240
# A bad profile or engine ends Strata within about 2 s: "loading" is said only once it has outlived this.
SETTLE_S = 4
cfg = json.loads(sys.stdin.readline())
base = 'http://127.0.0.1:%d' % cfg['port']
heard = [time.time(), '']


def say(state, **more):
    try:
        sys.stdout.write('@strata ' + json.dumps(dict(more, state=state)) + '\n')
        sys.stdout.flush()
    except OSError:
        heard[1] = 'closed'


def end(state=None, **more):
    if state:
        say(state, **more)
    os._exit(0)  # closes the job's last handle: Strata ends with us


def listen():
    for line in iter(sys.stdin.readline, ''):
        heard[0] = time.time()
        if line.strip() == 'stop':
            heard[1] = 'stop'
            return
    heard[1] = 'closed'


def gone():
    return heard[1] or time.time() - heard[0] > SILENT_S


def get(url):
    with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(url, timeout=4) as r:
        return json.load(r)


def ollama():
    """The models Ollama holds in memory now: none if nothing listens there, None if it did not say."""
    try:
        return [m.get('name', '?') for m in get('http://127.0.0.1:%d/api/ps' % cfg.get('ollama', 11434))['models'] or []]
    except urllib.error.URLError as e:
        return [] if isinstance(e.reason, ConnectionRefusedError) else None
    except Exception:
        return None


def taken():
    with socket.socket() as s:
        s.settimeout(1)
        return s.connect_ex(('127.0.0.1', cfg['port'])) == 0


def served():
    """Whether the server on the port is the model and window this session was promised."""
    try:
        return any(m.get('id') == cfg['model'] and m.get('context_length') == cfg['context'] and (m.get('status') or {}).get('value', 'loaded') == 'loaded' for m in get(base + '/v1/models')['data'])
    except Exception:
        return False


def die_together():
    class Basic(ctypes.Structure):
        _fields_ = [('a', ctypes.c_int64), ('b', ctypes.c_int64), ('flags', wintypes.DWORD), ('c', ctypes.c_size_t), ('d', ctypes.c_size_t), ('e', wintypes.DWORD), ('f', ctypes.c_size_t), ('g', wintypes.DWORD), ('h', wintypes.DWORD)]

    class Extended(ctypes.Structure):
        _fields_ = [('basic', Basic), ('io', ctypes.c_uint64 * 6), ('memory', ctypes.c_size_t * 4)]

    k = ctypes.WinDLL('kernel32', use_last_error=True)
    k.CreateJobObjectW.restype = k.GetCurrentProcess.restype = wintypes.HANDLE
    k.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
    k.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
    job = k.CreateJobObjectW(None, None)
    x = Extended()
    x.basic.flags = 0x2000  # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if not (k.SetInformationJobObject(job, 9, ctypes.byref(x), ctypes.sizeof(x)) and k.AssignProcessToJobObject(job, k.GetCurrentProcess())):
        end('failed', message='Windows refused the job that ends Strata with its session')


if os.environ.get('COMPUTERNAME', '').upper() != cfg['computer'].upper():
    end('failed', message='that address is %s, not %s' % (os.environ.get('COMPUTERNAME'), cfg['computer']))
threading.Thread(target=listen, daemon=True).start()

# A host that lost its Mac ends within SILENT_S and frees the port. Its marker file, touched while it
# lives, tells that server from one a person started by hand, which is used as it is and never stopped.
marker = os.path.join('config', 'workshop-strata.alive')
ours = lambda: os.path.exists(marker) and time.time() - os.path.getmtime(marker) < 10
until = time.time() + SILENT_S + 15
while taken() and ours() and time.time() < until and not gone():
    time.sleep(1)
if gone():
    end()

child = None
if taken():
    if not served():
        end('failed', message='port %d on %s is in use by something else' % (cfg['port'], cfg['computer']))
else:
    for _ in range(3):
        held = ollama()
        if held is not None:
            break
        time.sleep(1)
    if held is None:
        end('unsure')  # never guess that the GPU is free
    if held:
        end('busy', models=held)
    die_together()
    log = open(os.path.join('config', 'workshop-strata.log'), 'w')
    # A call naming a tool Codex does not have ("exec" for exec_command) goes to Codex as a call, which runs
    # nothing and tells the model. By default Strata sends it as text, and Codex takes that for the last answer.
    child = subprocess.Popen([os.path.join('bin', 'strata.cmd'), 'serve', '--config', cfg['profile'], '--host', '127.0.0.1', '--port', str(cfg['port']), '--parallel', '1', '--max-queue', '8', '--queue-timeout', '600', '--offline'],
                             stdin=subprocess.DEVNULL, stdout=log, stderr=log, env=dict(os.environ, PYTHONUTF8='1', STRATA_UNDECLARED_TOOL_CALLS='call'))


def alive():
    if child:
        open(marker, 'w').close()
        return child.poll() is None
    return True


settled, until = time.time() + SETTLE_S, time.time() + LOAD_S
while not served():
    if gone():
        end()
    if not alive():
        end('failed', message='Strata stopped while loading; see config\\workshop-strata.log in its folder on %s' % cfg['computer'])
    if settled and time.time() > settled:
        settled = None
        say('loading')
    if time.time() > until:
        end('failed', message='Strata did not finish loading in %d s' % LOAD_S)
    time.sleep(0.5)
say('ready', owned=bool(child))

held, checked, silent = [], 0, 0
while not gone():
    if not alive() or (not child and not taken()):
        end('failed', message='Strata stopped on %s' % cfg['computer'])
    if time.time() - checked > 10:
        checked = time.time()
        now = ollama()
        silent = silent + 1 if now is None else 0
        if now is None:  # one miss is nothing; three in a row may be Ollama fighting for memory
            now = ['not answering'] if silent >= 3 else held
        if now != held:
            held = now
            say('ollama', models=held)
    time.sleep(0.5)
end()
