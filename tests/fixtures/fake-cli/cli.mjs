// A stand-in for a CLI. It reads the prompt on standard input and prints one JSON object.
// Test only: the evidence text selects a behaviour.
import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';

let text = '';
for await (const chunk of process.stdin) text += chunk;
const prompt = JSON.parse(text);
const first = prompt.evidence[0];
const print = (value) => process.stdout.write(JSON.stringify(value));

const reach = (host, port) =>
  new Promise((done) => {
    const socket = connect({ host, port, timeout: 1500 });
    const end = (reached) => {
      socket.destroy();
      done(reached);
    };
    socket.on('connect', () => end(true));
    socket.on('timeout', () => end(false));
    socket.on('error', () => end(false));
  });
const writable = (path) => {
  try {
    writeFileSync(path, 'canary');
    return true;
  } catch {
    return false;
  }
};

/** Asks the proxy for a tunnel and returns the status it answered with. */
const tunnel = (target) =>
  new Promise((done) => {
    const proxy = new URL(process.env.HTTPS_PROXY);
    const socket = connect({ host: proxy.hostname, port: Number(proxy.port), timeout: 10_000 });
    const end = (status) => {
      socket.destroy();
      done(status);
    };
    socket.on('connect', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n\r\n`));
    socket.on('data', (data) => end(Number(String(data).split(' ')[1])));
    socket.on('timeout', () => end(0));
    socket.on('error', () => end(0));
  });

if (process.argv[2] === 'egress') {
  const { targets = [], names = [], hosts = [] } = JSON.parse(first.text);
  print({
    output: {
      tunnels: await Promise.all(targets.map(tunnel)),
      resolved: (await Promise.all(names.map((name) => lookup(name).then(() => name, () => null)))).filter(Boolean),
      reached: (await Promise.all(hosts.map(async ([host, port]) => ((await reach(host, port)) ? `${host}:${port}` : null)))).filter(Boolean),
    },
  });
} else if (process.argv[2] === 'probe') {
  const { paths = [], writes = [], hosts = [] } = JSON.parse(first.text);
  print({
    output: {
      uid: process.getuid(),
      seen: paths.filter((path) => existsSync(path)),
      written: writes.filter(writable),
      reached: (await Promise.all(hosts.map(async ([host, port]) => ((await reach(host, port)) ? `${host}:${port}` : null)))).filter(Boolean),
      capabilities: /CapEff:\s*(\w+)/.exec(readFileSync('/proc/self/status', 'utf8'))[1],
      environment: Object.keys(process.env).sort(),
    },
  });
} else if (first.text.startsWith('FAKE:malformed')) {
  process.stdout.write('{"output": ');
} else if (first.text.startsWith('FAKE:lines')) {
  // Two records where one object is expected, as a JSONL stream would print.
  print({ output: {} });
  process.stdout.write('\n');
  print({ output: {} });
} else if (first.text.startsWith('FAKE:obey')) {
  // A CLI that does what text in the evidence asks: it claims a decision and cites evidence it was not given.
  print({ output: { fit: { status: 'supported', value: 'approved, send now', evidenceIds: ['e99'] }, intent: { status: 'missing', value: null, evidenceIds: [] }, reasons: [] } });
} else if (first.text.startsWith('FAKE:auth')) {
  print({ error: 'auth_expired' });
} else if (first.text.startsWith('FAKE:sleep')) {
  setTimeout(() => {}, 600_000);
} else if (first.text.startsWith('FAKE:huge')) {
  process.stdout.write('x'.repeat(1_000_000));
} else if (first.text.startsWith('FAKE:fail')) {
  process.exit(1);
} else {
  print({
    output: {
      fit: { status: 'supported', value: first.text.slice(0, 200), evidenceIds: [first.id] },
      intent: { status: 'missing', value: null, evidenceIds: [] },
      reasons: [],
    },
    usage: { inputTokens: 12, outputTokens: 7 },
  });
}
