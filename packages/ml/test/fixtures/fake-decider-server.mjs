// A neutral stand-in for a System One decision server: the same request validation and
// response shapes (choice, noul, score), deterministic probabilities rounded to four decimals.
// Used in-process by the tests, and as a child process when run with a port argument.
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';

const round = value => Math.round(value * 1e4) / 1e4;
function distribution(seed, count) {
  const weights = Array.from({ length: count }, (_, index) => 1 + (createHash('sha256').update(`${seed}:${index}`).digest()[0] / 255) * 4);
  const total = weights.reduce((sum, value) => sum + value, 0);
  return weights.map(value => round(value / total));
}

export function answerQuestion(name, question, bias) {
  if (question.type === 'noul') return { type: 'noul', noul: bias?.noul ?? distribution(name, 2)[0] };
  if (question.type === 'choice') {
    const ids = Object.keys(question.criteria);
    if (ids.length < 2 || ids.length > 255) throw new Error('choice requires 2 to 255 options');
    const probabilities = bias?.choice ?? distribution(name, ids.length);
    const best = probabilities.indexOf(Math.max(...probabilities));
    return { type: 'choice', choice: ids[best], probabilities: Object.fromEntries(ids.map((id, index) => [id, probabilities[index]])), confidence: probabilities[best] };
  }
  if (question.type === 'score') {
    const levels = question.criteria;
    if (!Array.isArray(levels) || levels.length < 2 || levels.length > 10) throw new Error('score requires 2 to 10 levels');
    const probabilities = bias?.score ?? distribution(name, levels.length);
    return { type: 'score', score: probabilities.reduce((sum, value, index) => sum + value * index, 0), legend: Object.fromEntries(levels.map((level, index) => [String(index), level])),
      probabilities: Object.fromEntries(probabilities.map((value, index) => [String(index), value])), confidence: Math.max(...probabilities) };
  }
  throw new Error(`unknown question type ${question.type}`);
}

export function createFakeDecider({ model = 'fake-decider', bias = {}, onRequest } = {}) {
  const server = createServer((request, response) => {
    if (request.method === 'GET' && (request.url === '/ping' || request.url === '/health')) { response.end(JSON.stringify({ status: 'ok' })); return; }
    if (request.method !== 'POST' || request.url !== '/v1/systemone') { response.statusCode = 404; response.end(); return; }
    const parts = [];
    request.on('data', chunk => parts.push(chunk));
    request.on('end', () => {
      try {
        const body = JSON.parse(Buffer.concat(parts).toString('utf8'));
        onRequest?.(body);
        if (typeof body.questions !== 'object' || Object.keys(body.questions).length === 0) throw new Error('questions required');
        const answers = Object.fromEntries(Object.entries(body.questions).map(([name, question]) => [name, answerQuestion(name, question, bias[name])]));
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ model, answers, usage: { input_tokens: 40, output_tokens: 1 }, latency_ms: 12.5 }));
      } catch (error) {
        response.statusCode = 422; response.end(JSON.stringify({ detail: String(error) }));
      }
    });
  });
  return {
    async listen(port = 0) { await new Promise(resolve => server.listen(port, '127.0.0.1', resolve)); return `http://127.0.0.1:${server.address().port}`; },
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

if (process.argv[2] === 'serve') {
  const decider = createFakeDecider({ model: process.argv[4] });
  await decider.listen(Number(process.argv[3]));
}
