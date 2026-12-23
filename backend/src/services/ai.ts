import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import { z } from 'zod/v4'; // the version the SDK's helper takes
import { decryptSecret } from '../utils/crypto.js';
import { settings } from './settings.js';

/**
 * The AI services an admin can pick from. Claude goes through Anthropic's SDK; the rest speak the
 * OpenAI chat-completions format, which is also what OpenRouter, Ollama, LM Studio and vLLM serve.
 */

export const PROVIDERS = {
  anthropic: { label: 'Anthropic (Claude)', url: '' },
  openai: { label: 'OpenAI', url: 'https://api.openai.com/v1' },
  gemini: { label: 'Google Gemini', url: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  openrouter: { label: 'OpenRouter', url: 'https://openrouter.ai/api/v1' },
  custom: { label: 'Other (OpenAI-compatible)', url: '' },
} as const;
export type ProviderId = keyof typeof PROVIDERS;
export const isProvider = (v: unknown): v is ProviderId => typeof v === 'string' && Object.hasOwn(PROVIDERS, v);

export interface AiTarget {
  provider: ProviderId;
  url: string;
  key: string; // may be empty for a self-hosted server
  model: string;
}

/** A provider as saved, with its key opened. */
export function savedAi(provider: ProviderId): AiTarget {
  const s = settings().ai[provider];
  return { provider, url: PROVIDERS[provider].url || s?.url || '', key: s?.keyEnc ? decryptSecret(s.keyEnc) : '', model: s?.model || (provider === 'anthropic' ? 'claude-opus-5-6' : '') };
}

/** The provider in use, or null until it has a model and a key (or, self-hosted, an address). */
export function activeAi(): AiTarget | null {
  const t = savedAi(settings().aiProvider);
  return t.model && (t.provider === 'custom' ? t.url : t.key) ? t : null;
}

/** A failure already in words an admin can act on. */
class AiError extends Error {
  statusCode = 400;
}

const name = (t: AiTarget) => (t.provider === 'custom' ? new URL(t.url).host : PROVIDERS[t.provider].label.replace(/ \(.*/, ''));

export function explainAi(e: unknown, t: AiTarget): string {
  if (e instanceof AiError) return e.message;
  if (e instanceof Anthropic.AuthenticationError) return 'Anthropic refused the API key.';
  if (e instanceof Anthropic.PermissionDeniedError || e instanceof Anthropic.NotFoundError) return `This API key can’t use ${t.model || 'that model'}.`;
  if (e instanceof Anthropic.RateLimitError) return 'Anthropic’s rate limit was reached. Try again in a minute.';
  if (e instanceof Anthropic.APIConnectionError) return 'Can’t reach Anthropic from this server.';
  if (e instanceof Anthropic.BadRequestError && /credit|billing/i.test(e.message)) return 'The Anthropic account is out of credit.';
  if (e instanceof Anthropic.APIError) return `Anthropic answered with error ${e.status ?? 'unknown'}.`;
  return 'The AI’s answer couldn’t be used.';
}

const claude = (key: string) => new Anthropic({ apiKey: key, authToken: null, timeout: 60_000 });

async function http(t: AiTarget, path: string, body?: object): Promise<any> {
  let r: Response;
  try {
    r = await fetch(`${t.url}/${path}`, {
      method: body ? 'POST' : 'GET',
      headers: { ...(t.key ? { Authorization: `Bearer ${t.key}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body && JSON.stringify(body),
      redirect: 'error', // the key goes to this address and nowhere else
      signal: AbortSignal.timeout(body ? 120_000 : 20_000), // small self-hosted models are slow
    });
  } catch (e) {
    throw new AiError((e as Error).name === 'TimeoutError' ? `${name(t)} took too long to answer.` : `Can’t reach ${name(t)} from this server.`);
  }
  const data: any = await r.json().catch(() => null);
  if (r.ok && data) return data;
  const why = String((Array.isArray(data) ? data[0] : data)?.error?.message ?? '');
  if (r.status === 401 || r.status === 403 || /api key/i.test(why)) throw new AiError(`${name(t)} refused the API key.`);
  if (r.status === 402 || /quota|billing|credit/i.test(why)) throw new AiError(`The ${name(t)} account is out of credit or over its quota.`);
  if (r.status === 429) throw new AiError(`${name(t)}’s rate limit was reached. Try again in a minute.`);
  if (r.status === 404) throw new AiError(body ? `${name(t)} doesn’t know the model ${t.model}.` : `${name(t)} doesn’t look like an OpenAI-compatible service. The address often ends in /v1.`);
  if (r.ok) throw new AiError(`Something answered at ${name(t)}, but not an AI service. The address often ends in /v1.`);
  throw Object.assign(new AiError(`${name(t)} answered with error ${r.status}.`), { badRequest: r.status === 400 || r.status === 422 });
}

/** Model ids this key can use. Free, so it also serves as the key check. */
export async function listModels(t: AiTarget): Promise<string[]> {
  try {
    if (t.provider === 'anthropic') {
      const ids: string[] = [];
      for await (const m of claude(t.key).beta.models.list({ limit: 100 })) if (m.capabilities?.structured_outputs.supported && m.lifecycle !== 'retired') ids.push(m.id);
      return ids;
    }
    if (t.provider === 'openrouter') await http(t, 'key'); // its model list is public, so it wouldn't notice a wrong key
    const { data } = await http(t, 'models');
    if (!Array.isArray(data)) throw new AiError(`Something answered at ${name(t)}, but not an AI service. The address often ends in /v1.`);
    return data.map((m: any) => String(m.id).replace(/^models\//, '')).sort();
  } catch (e) {
    throw new AiError(explainAi(e, t));
  }
}

/** One answer in the shape of `schema`, whichever provider writes it. */
export async function askAi<T>(t: AiTarget, schema: z.ZodType<T>, system: string, prompt: string): Promise<T> {
  if (t.provider === 'anthropic') {
    const client = claude(t.key);
    const model = await client.beta.models.retrieve(t.model); // free; models differ in which options they accept
    const r = await client.beta.messages.parse({
      model: t.model,
      max_tokens: 16_000,
      // A wrongly declined enquiry is answered by another Claude model.
      ...(model.allowed_fallback_models?.length ? { betas: ['server-side-fallback-2026-07-01' as const], fallbacks: 'default' as const } : {}),
      system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
      messages: [{ role: 'user', content: prompt }],
      output_config: { ...(model.capabilities?.effort.low.supported ? { effort: 'low' as const } : {}), format: betaZodOutputFormat(schema) },
    });
    if (r.stop_reason !== 'end_turn' || !r.parsed_output) throw new Error(`no usable answer: ${r.stop_reason}`);
    return r.parsed_output as T;
  }

  const shape = z.toJSONSchema(schema);
  const body = {
    model: t.model,
    messages: [
      { role: 'system', content: `${system}\n\nAnswer with one JSON object and nothing else. It must match this JSON Schema:\n${JSON.stringify(shape)}` },
      { role: 'user', content: prompt },
    ],
  };
  const r = await http(t, 'chat/completions', { ...body, response_format: { type: 'json_schema', json_schema: { name: 'answer', strict: true, schema: shape } } }).catch((e) => {
    if (!e.badRequest) throw e;
    return http(t, 'chat/completions', body); // servers without JSON Schema support still have the instructions
  });
  const text = String(r.choices?.[0]?.message?.content ?? '');
  try {
    return schema.parse(JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)));
  } catch {
    throw new AiError(`${t.model} didn’t answer in the form the desk needs. Draft again, or pick a more capable model.`);
  }
}
