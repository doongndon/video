// Claude (Anthropic) for the AI features, with the person's own API key. The browser talks to
// api.anthropic.com directly through the official SDK (vendored, loaded only when Claude is used);
// there is no server of ours in between.
//
// The editors build Gemini-shaped requests (contents with user/model turns and text / inlineData /
// functionCall / functionResponse parts, systemInstruction, tools.functionDeclarations,
// generationConfig.responseSchema). claudeGenerate() turns such a body into a Messages API request
// and the answer back into a Gemini-shaped response (candidates[0].content.parts with text /
// functionCall). The model turn also carries the raw Claude content (_claude), so the next request
// of a tool loop replays it unchanged (thinking blocks included).

export const CLAUDE_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5 (가장 똑똑함, 기본)' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5 (더 빠르고 저렴함)' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5 (가장 빠르고 저렴함)' },
];
export const DEFAULT_CLAUDE_MODEL = 'claude-opus-5-5';
export const CLAUDE_KEY_PAGE = 'https://console.anthropic.com/settings/keys';

// server-side retry on another model when a safety classifier declines (not offered for Haiku)
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'];

const NETWORK = 'Claude 서버(api.anthropic.com)에 연결하지 못했습니다. 인터넷 연결을 확인하세요. claude.ai 아티팩트 보기 화면에서는 외부 연결이 막혀 있어 쓸 수 없습니다. GitHub Pages 주소나 내 컴퓨터에서 여세요.';
export const REFUSED = 'Claude가 이 요청에는 답하지 않았습니다(안전 정책에 걸림). 요청을 다르게 적어 다시 해 보세요.';

let sdk = null;
let client = null;
let clientKey = '';

async function getClient(key) {
  if (!sdk) {
    try {
      sdk = await import('../vendor/anthropic/anthropic.min.mjs');
    } catch {
      throw new Error('Claude 연결 모듈을 불러오지 못했습니다. 인터넷 연결을 확인하고 페이지를 새로 고치세요.');
    }
  }
  if (!client || clientKey !== key) {
    // a bring-your-own-key app: the key is the person's own and stays in their browser
    client = new sdk.default({ apiKey: key, dangerouslyAllowBrowser: true });
    clientKey = key;
  }
  return client;
}

const abortError = () => Object.assign(new Error('멈춤'), { name: 'AbortError' });

/** The SDK's typed errors as plain Korean messages. */
function friendly(err, signal) {
  if (signal?.aborted || err?.name === 'AbortError' || (sdk && err instanceof sdk.APIUserAbortError)) return abortError();
  if (!sdk || !(err instanceof sdk.AnthropicError)) return err;
  const msg = err.error?.error?.message || err.message || '';
  if (err instanceof sdk.AuthenticationError) return new Error('Claude API 키가 올바르지 않습니다. console.anthropic.com에서 받은 키를 다시 확인하세요.');
  if (err instanceof sdk.PermissionDeniedError) return new Error(`이 Claude API 키로는 쓸 수 없습니다: ${msg}`);
  if (err instanceof sdk.NotFoundError) return new Error(`Claude 모델을 찾을 수 없습니다. 설정에서 다른 모델을 고르세요. (${msg})`);
  if (err instanceof sdk.RateLimitError) return new Error(`Claude 사용 한도를 넘었습니다. 잠시 뒤 다시 하거나 설정에서 다른 모델을 고르세요. (${msg})`);
  if (err instanceof sdk.APIConnectionError) return new Error(NETWORK);
  if (err instanceof sdk.BadRequestError) return new Error(`Claude가 요청을 받지 않았습니다: ${msg}`);
  if (err instanceof sdk.APIError && (err.status === 529 || err.status >= 500)) return new Error(`Claude 서버가 지금 바쁘거나 문제가 있습니다. 잠시 뒤 다시 해 보세요. (${err.status})`);
  if (err instanceof sdk.APIError) return new Error(`Claude 오류 (${err.status}): ${msg}`);
  return new Error(`Claude 오류: ${msg}`);
}

// ---------------------------------------------------------------- Gemini shapes → Messages API

/** A Gemini schema (OBJECT, STRING, ...) as JSON Schema; strict: every key required, no extras. */
export function toJsonSchema(s, strict = false) {
  if (!s || typeof s !== 'object') return {};
  const out = {};
  if (s.type) out.type = String(s.type).toLowerCase();
  if (s.description) out.description = s.description;
  if (Array.isArray(s.enum)) out.enum = s.enum;
  if (s.items) out.items = toJsonSchema(s.items, strict);
  if (out.type === 'object' || s.properties) {
    out.type = 'object';
    out.properties = Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, toJsonSchema(v, strict)]));
    const keys = Object.keys(out.properties);
    const required = strict ? keys : (s.required || []).filter((k) => keys.includes(k));
    if (required.length) out.required = required;
    if (strict) out.additionalProperties = false;
  }
  return out;
}

/**
 * What of a Claude answer goes back in the next request: everything as returned, except that
 * after a mid-answer fallback the declined model's thinking and tool calls before the last
 * fallback block are left out (the API's rule for echoing fallback turns).
 */
function replayable(blocks) {
  const cut = blocks.map((b) => b.type).lastIndexOf('fallback');
  if (cut < 0) return blocks;
  const drop = new Set(['thinking', 'redacted_thinking', 'tool_use', 'server_tool_use']);
  return blocks.filter((b, i) => i >= cut || !drop.has(b.type));
}

function partToBlock(p, pending) {
  if (typeof p.text === 'string') return p.thought || !p.text.trim() ? null : { type: 'text', text: p.text };
  if (p.inlineData) {
    const mt = p.inlineData.mimeType;
    if (!IMAGE_TYPES.includes(mt)) throw new Error('Claude는 그림 말고 다른 자료(소리 등)는 받지 못합니다');
    return { type: 'image', source: { type: 'base64', media_type: mt, data: p.inlineData.data } };
  }
  if (p.functionCall) {
    const fc = p.functionCall;
    return { type: 'tool_use', id: fc.id || `toolu_${Math.random().toString(36).slice(2, 14)}`, name: fc.name, input: fc.args || {} };
  }
  if (p.functionResponse) {
    const fr = p.functionResponse;
    // answer the matching call of the previous turn (by id; by name and order when there is none)
    let i = pending.findIndex((t) => (fr.id ? t.id === fr.id : t.name === fr.name));
    if (i < 0 && !fr.id) i = 0;
    const id = fr.id || pending[i]?.id;
    if (i >= 0) pending.splice(i, 1);
    const r = fr.response ?? {};
    const failed = r && typeof r === 'object' && 'error' in r && !('result' in r);
    return { type: 'tool_result', tool_use_id: id, content: JSON.stringify(r), ...(failed ? { is_error: true } : {}) };
  }
  return null;
}

/** Gemini contents → Messages API messages (model → assistant; same-role turns merged). */
export function toMessages(contents) {
  const out = [];
  let pending = [];
  for (const c of contents || []) {
    const role = c.role === 'model' ? 'assistant' : 'user';
    const content = role === 'assistant' && Array.isArray(c._claude)
      ? c._claude
      : (c.parts || []).map((p) => partToBlock(p, pending)).filter(Boolean);
    if (!content.length) continue;
    if (role === 'assistant') pending = content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, name: b.name }));
    const last = out[out.length - 1];
    if (last?.role === role) last.content = [...last.content, ...content];
    else if (out.length || role === 'user') out.push({ role, content });
  }
  return out;
}

/** A Claude message as a Gemini generateContent response. */
function toGemini(msg) {
  const blocks = msg.content || [];
  const cut = blocks.map((b) => b.type).lastIndexOf('fallback');
  const parts = [];
  blocks.forEach((b, i) => {
    if (b.type === 'text' && b.text) parts.push({ text: b.text });
    else if (b.type === 'tool_use' && i > cut) parts.push({ functionCall: { id: b.id, name: b.name, args: b.input || {} } });
  });
  return { candidates: [{ content: { role: 'model', parts, _claude: replayable(blocks) }, finishReason: msg.stop_reason }], modelVersion: msg.model };
}

/**
 * Send a Gemini-shaped generateContent body to Claude; returns a Gemini-shaped response.
 * effort: 'low' for quick one-shot answers, 'medium' (the default) for the assistants.
 */
export async function claudeGenerate(body, { key, model = DEFAULT_CLAUDE_MODEL, signal, effort = 'medium' } = {}) {
  if (!key) throw new Error('Claude API 키를 먼저 넣으세요 (AI 편집 패널 ▸ 설정)');
  const gc = body.generationConfig || {};
  if (gc.responseModalities?.includes('IMAGE')) throw new Error('Claude는 그림을 그리지 못합니다. 이 기능에는 Gemini 키가 필요합니다.');
  const tools = (body.tools || []).flatMap((t) => t.functionDeclarations || []).map((d) => ({
    name: d.name,
    description: d.description || '',
    input_schema: toJsonSchema(d.parameters || { type: 'OBJECT', properties: {} }),
  }));
  const system = (body.systemInstruction?.parts || []).map((p) => p.text || '').join('\n').trim();
  const req = {
    model,
    // thinking counts toward max_tokens; tool loops stream, so they can have more room
    max_tokens: tools.length ? 64000 : 16000,
    thinking: { type: 'adaptive' },
    output_config: {
      effort,
      ...(gc.responseSchema ? { format: { type: 'json_schema', schema: toJsonSchema(gc.responseSchema, true) } } : {}),
    },
    messages: toMessages(body.contents),
  };
  if (system) req.system = system;
  if (tools.length) {
    req.tools = tools;
    // tool loops resend the same prefix (and scene photos) every round: cache it
    req.cache_control = { type: 'ephemeral' };
  }
  if (!/haiku/.test(model)) {
    req.betas = [FALLBACK_BETA];
    req.fallbacks = 'default';
  }
  if (!req.messages.length) throw new Error('보낼 내용이 없습니다');
  const c = await getClient(key);
  let msg;
  try {
    msg = tools.length
      ? await c.beta.messages.stream(req, { signal }).finalMessage()
      : await c.beta.messages.create(req, { signal });
  } catch (err) {
    throw friendly(err, signal);
  }
  if (msg.stop_reason === 'refusal') throw new Error(REFUSED);
  if (msg.stop_reason === 'max_tokens' && (gc.responseSchema || msg.content.some((b) => b.type === 'tool_use'))) {
    throw new Error('Claude의 답이 너무 길어 중간에 끊겼습니다. 요청을 나눠서 다시 해 보세요.');
  }
  return toGemini(msg);
}

/** Check a key and model (no tokens used). Returns the model's display name. */
export async function checkClaude(key, model = DEFAULT_CLAUDE_MODEL, signal) {
  if (!key) throw new Error('Claude API 키를 먼저 넣으세요');
  const c = await getClient(key);
  try {
    const m = await c.models.retrieve(model, { signal });
    return m.display_name || model;
  } catch (err) {
    throw friendly(err, signal);
  }
}
