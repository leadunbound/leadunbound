// DEMO ONLY: not an AI. It answers the platform's structured tasks with fixed, synthetic text so that the AI screens
// can be tried without a provider or a model. It listens inside the demo's private network and calls nothing.
import { Buffer } from 'node:buffer';
import { createServer } from 'node:http';

const inferred = (value) => ({ status: 'inferred', value, evidenceIds: [] });
const missing = { status: 'missing', value: null, evidenceIds: [] };
// A verbatim piece of the evidence, which is what a supported claim has to be.
const quoted = (item) => (item ? { status: 'supported', value: item.text.trim().slice(0, 120).trim(), evidenceIds: [item.id] } : inferred('DEMO: nothing to quote'));

function reply(task, evidence) {
  const first = evidence[0];
  const text = evidence.map((item) => item.text).join(' ').toLowerCase();
  const fact = quoted(first);
  const message = `Hello,\n\nWe noticed this: ${first ? `"${fact.value}"` : 'your work'}.\nWould a short demonstration be useful?`;
  switch (task) {
    case 'analyzeBusiness': return { summary: fact, offering: fact, targetMarket: inferred('DEMO water utilities'), valueProposition: missing };
    case 'suggestICP': return { industries: [inferred('DEMO water utilities')], companySizes: [], regions: [inferred('DE')], roles: [inferred('Operations manager')], exclusions: [] };
    case 'classifySignal': return { signalType: inferred('public_tender'), relevance: inferred('DEMO: looks relevant') };
    case 'qualifyLead': return { fit: inferred('DEMO: fits the profile'), intent: missing, reasons: [fact] };
    case 'generateMessage': return { subject: 'DEMO: a short question', body: message, claims: first ? [fact] : [] };
    case 'classifyReply': {
      const label = /unsubscribe|remove me|stop/.test(text) ? 'unsubscribe' : /not interested|no thanks/.test(text) ? 'not_interested' : 'interested';
      return { category: inferred(label) };
    }
    case 'draftReply': return { body: message, claims: first ? [fact] : [] };
    case 'syntheticTest': return { status: 'ok', echo: 'synthetic' };
    default: return null;
  }
}

createServer((request, response) => {
  const chunks = [];
  request.on('data', (chunk) => chunks.push(chunk));
  request.on('end', () => {
    try {
      if (request.method === 'GET') return void response.writeHead(200).end('ok');
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      const { evidence = [] } = JSON.parse(body.messages.at(-1).content);
      const output = reply(body.response_format.json_schema.name, evidence);
      response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: JSON.stringify(output) } }],
        usage: { prompt_tokens: 10, completion_tokens: 10 },
      }));
    } catch {
      response.writeHead(400).end();
    }
  });
}).listen(8089, '0.0.0.0');
