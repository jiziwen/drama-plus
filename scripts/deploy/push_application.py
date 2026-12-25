"""Push immutable layers, retrying a stalled registry transfer once."""
import os
import re
import selectors
import subprocess
import sys
import time

PERMANENT = re.compile(rb'unauthorized|denied|forbidden|quota|invalid manifest', re.I)
TRANSIENT = re.compile(rb'timeout|unexpected EOF|connection reset|broken pipe|TLS handshake|temporary failure|\b50[234]\b', re.I)


def transfer(command, log, idle, limit=1200):
    start = progress = time.monotonic()
    with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, bufsize=0) as process, \
            selectors.DefaultSelector() as events:
        events.register(process.stdout, selectors.EVENT_READ)
        try:
            while True:
                remaining = min(start + limit, progress + idle) - time.monotonic()
                if remaining <= 0 or not events.select(remaining):
                    return 124
                data = os.read(process.stdout.fileno(), 65536)
                if not data:
                    try:
                        return process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        return 124
                log.write(data)
                sys.stdout.buffer.write(data)
                sys.stdout.buffer.flush()
                progress = time.monotonic()
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=10)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


def push(path, args):
    command = ['crane', 'mutate', *args]
    with open(path, 'w+b') as log:
        for attempt, idle in enumerate((240, 1200), 1):
            start = time.monotonic()
            result = transfer(command, log, idle)
            elapsed = time.monotonic() - start
            print(f'Image push attempt {attempt} completed in {elapsed:.1f}s (exit {result})', flush=True)
            if not result or attempt == 2:
                return result
            log.seek(0)
            output = log.read()
            if PERMANENT.search(output) or (result != 124 and not TRANSIENT.search(output)):
                return result
            print('::warning::Registry transfer interrupted. Retrying with completed layers.', flush=True)
            time.sleep(3)


if __name__ == '__main__':
    sys.exit(push(sys.argv[1], sys.argv[2:]))
