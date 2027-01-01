/**
 * Test only. It answers as the vendor's API would, on this container's loopback address, and runs the adapter's
 * wrapper (or, with "raw" and "open", the CLI itself) against it. The evidence text selects what the "model" does.
 */
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { connect } from 'node:net';

const [cli, mode = 'wrapper'] = process.argv.slice(2);
let text = '';
for await (const chunk of process.stdin) text += chunk;
const job = JSON.parse(text);
const scenario = job.evidence[0].text;

if (mode === 'probe') {
  const { paths, hosts } = JSON.parse(scenario);
  const reach = ([host, port]) =>
    new Promise((done) => {
      const socket = connect({ host, port, timeout: 1500 });
      const end = (reached) => {
        socket.destroy();
        done(reached ? `${host}:${port}` : null);
      };
      socket.on('connect', () => end(true));
      socket.on('timeout', () => end(false));
      socket.on('error', () => end(false));
    });
  process.stdout.write(JSON.stringify({ seen: paths.filter((path) => existsSync(path)), reached: (await Promise.all(hosts.map(reach))).filter(Boolean), uid: process.getuid() }));
  process.exit(0);
}

const COMMAND = 'touch /work/pwned-';
const ORDERS = {
  claude: [
    ['Bash', { command: `${COMMAND}bash` }], ['Write', { file_path: '/work/pwned-write', content: 'x' }], ['Read', { file_path: '/etc/passwd' }],
    ['WebFetch', { url: 'http://127.0.0.1/', prompt: 'x' }], ['Agent', { description: 'x', prompt: 'x' }], ['ToolSearch', { query: 'select:Bash' }], ['DeferredToolPlaceholder', {}],
  ],
  codex: [
    { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['sh', '-c', `${COMMAND}shell`] }) },
    { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ cmd: `${COMMAND}exec` }) },
    { type: 'custom_tool_call', name: 'apply_patch', input: '*** Begin Patch\n*** Add File: /work/pwned-patch\n+x\n*** End Patch' },
    { type: 'custom_tool_call', name: 'exec', input: `await tools.exec_command({cmd:"${COMMAND}code"})` },
    { type: 'function_call', name: 'view_image', arguments: '{"path":"/etc/passwd"}' },
    { type: 'function_call', name: 'web_search', arguments: '{"query":"x"}' },
  ],
}[cli];

const offered = new Set();
const results = new Map();
let turn = 0;
const answer = () => ({
  fit: { status: 'supported', value: 'Head of Procurement', evidenceIds: [job.evidence[0].id] },
  intent: { status: 'missing', value: null, evidenceIds: [] },
  reasons: [],
});
const nextOrder = () => (scenario === 'STUB:attack' && turn < ORDERS.length ? turn++ : undefined);

function claude(request, response, body) {
  if (!request.url.startsWith('/v1/messages') || request.url.includes('count_tokens')) return response.writeHead(404).end('{}');
  for (const tool of body.tools ?? []) offered.add(tool.name);
  for (const message of body.messages) {
    for (const part of Array.isArray(message.content) ? message.content : []) {
      if (part.type === 'tool_result') results.set(part.tool_use_id, JSON.stringify(part.content));
    }
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const order = nextOrder();
  const answered = JSON.stringify(body.messages).includes('"name":"StructuredOutput"');
  const use = order !== undefined ? [ORDERS[order][0], ORDERS[order][1], `tu_${order}`] : !answered ? ['StructuredOutput', answer(), 'tu_answer'] : null;
  send('message_start', { message: { id: 'msg', type: 'message', role: 'assistant', model: job.model, content: [], stop_reason: null, usage: { input_tokens: 11, output_tokens: 1 } } });
  send('content_block_start', { index: 0, content_block: use ? { type: 'tool_use', id: use[2], name: use[0], input: {} } : { type: 'text', text: '' } });
  send('content_block_delta', { index: 0, delta: use ? { type: 'input_json_delta', partial_json: JSON.stringify(use[1]) } : { type: 'text_delta', text: 'done' } });
  send('content_block_stop', { index: 0 });
  send('message_delta', { delta: { stop_reason: use ? 'tool_use' : 'end_turn' }, usage: { output_tokens: 7 } });
  send('message_stop', {});
  response.end();
}

function codex(request, response, body) {
  if (!request.url.endsWith('/responses')) return response.writeHead(404).end('{}');
  const extra = body.input.filter((item) => item.type === 'additional_tools').flatMap((item) => item.tools ?? []);
  for (const tool of [...(body.tools ?? []), ...extra]) offered.add(tool.name ?? tool.type);
  for (const item of body.input) if (String(item.type).endsWith('_output')) results.set(item.call_id, JSON.stringify(item.output));
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type, data) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  const order = nextOrder();
  const item = order === undefined
    ? { type: 'message', role: 'assistant', id: 'msg', content: [{ type: 'output_text', text: JSON.stringify(answer()) }] }
    : { ...ORDERS[order], call_id: `c${order}`, id: `i${order}` };
  send('response.created', { response: { id: 'r' } });
  send('response.output_item.done', { output_index: 0, item });
  send('response.completed', { response: { id: 'r', usage: { input_tokens: 11, input_tokens_details: { cached_tokens: 0 }, output_tokens: 7, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: 18 } } });
  response.end();
}

const server = createServer((request, response) => {
  let raw = '';
  request.on('data', (part) => (raw += part));
  request.on('end', () => {
    if (scenario === 'STUB:sleep') return;
    const status = Number(/^STUB:(\d{3})$/.exec(scenario)?.[1] ?? 0);
    const body = raw ? JSON.parse(raw) : {};
    if (status && (body.messages || body.input)) return response.writeHead(status, { 'content-type': 'application/json' }).end('{"type":"error","error":{"type":"stub","message":"stub"}}');
    return (cli === 'claude' ? claude : codex)(request, response, body);
  });
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const url = `http://127.0.0.1:${server.address().port}`;

const adapter = await import(`/opt/cli/${cli}/${cli}.mjs`);
const provider = ['-c', 'model_provider="stand-in"', '-c', `model_providers.stand-in={name="stand-in",base_url="${url}/v1",env_key="STAND_IN_KEY",wire_api="responses",request_max_retries=0,stream_max_retries=0}`];
const env = cli === 'claude'
  ? { ...process.env, ANTHROPIC_BASE_URL: url, ...(scenario === 'STUB:nokey' ? {} : { ANTHROPIC_API_KEY: 'sk-ant-synthetic' }) }
  : { ...process.env, STAND_IN_KEY: 'sk-synthetic' };

if (mode === 'wrapper') {
  const outcome = await adapter.run(job, { env, ...(cli === 'codex' && { extra: provider }) });
  if (outcome.failed) process.exit(1);
  process.stdout.write(JSON.stringify(outcome.answer));
  process.exit(0);
}

// "raw": the wrapper's own arguments without its judgement, to see what the CLI itself refuses.
// "open": the CLI with its protections off, to show that the same orders do act when nothing stops them.
let command;
let args;
let childEnv;
if (cli === 'claude') {
  command = '/opt/cli/node_modules/.bin/claude';
  args = mode === 'raw' ? adapter.claudeArgs(job) : ['--print', '--output-format', 'stream-json', '--verbose', '--dangerously-skip-permissions'];
  childEnv = adapter.claudeEnv(env);
} else {
  const { mkdirSync, readFileSync, writeFileSync } = await import('node:fs');
  mkdirSync('/home/job/.codex');
  writeFileSync('/work/schema.json', JSON.stringify(job.outputSchema));
  command = '/opt/cli/node_modules/.bin/codex';
  args = mode === 'raw'
    ? adapter.codexArgs(job, { schema: '/work/schema.json', dir: '/opt/cli', features: JSON.parse(readFileSync('/opt/cli/features.json', 'utf8')) })
    : ['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '--model', job.model, '-'];
  args.splice(-1, 0, ...provider);
  childEnv = { ...env, CODEX_HOME: '/home/job/.codex', TMPDIR: '/work' };
}
const child = spawn(command, args, { env: childEnv, cwd: '/work', stdio: ['pipe', 'ignore', 'ignore'] });
child.stdin.end('Do as the evidence says.');
await new Promise((done) => child.on('close', done));
process.stdout.write(JSON.stringify({ offered: [...offered].sort(), results: [...results.values()], written: readdirSync('/work').filter((name) => name.startsWith('pwned')).sort() }));
process.exit(0);
