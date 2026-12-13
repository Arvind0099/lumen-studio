// Lumen Studio — AI image + text studio and developer API on Cloudflare Workers.
// UI: ./public (Workers Static Assets). API: /api/* (native) and /v1/* (OpenAI-compatible).
// Generation is spread across several Workers AI accounts (see pool.js), with FLUX.2 Pro on Azure.
import { IMAGE_MODELS, TEXT_MODELS, catalog } from './models.js';
import { engineStatus, listEngines } from './pool.js';
import { azureConfigured, azureStatus } from './azure.js';
import { authState } from './auth.js';
import { handleImage, handleImagesGenerations } from './image.js';
import { handleText, handleEnhance, handleChatCompletions } from './text.js';
import { HttpError, json, errorResponse, cors, preflight } from './http.js';

const VERSION = '2.0.0';
const OPEN_ROUTES = new Set(['/api', '/api/health', '/api/status', '/api/models', '/v1/models']);
const GENERATION_ROUTES = ['/api/image', '/api/text', '/api/enhance', '/v1/chat/completions', '/v1/images/generations'];

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const isApi = path === '/api' || path === '/v1' || path.startsWith('/api/') || path.startsWith('/v1/');
    if (!isApi) return env.ASSETS.fetch(request);
    if (request.method === 'OPTIONS') return preflight();
    try {
      return cors(await route(request, env, ctx, url, path));
    } catch (err) {
      return cors(errorResponse(err));
    }
  },
};

async function route(request, env, ctx, url, path) {
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const auth = await authState(request, env, url);
  if (!OPEN_ROUTES.has(path) && !auth.allowed) {
    throw new HttpError(401, auth.studioPublic
      ? 'API key required. Send it as "Authorization: Bearer <key>", "x-api-key: <key>" or "?key=<key>".'
      : 'This studio is private. Enter the access key to continue.', 'unauthorized');
  }

  switch (`${method} ${path}`) {
    case 'GET /api':
    case 'GET /api/health':
      return json({
        ok: true, name: 'Lumen Studio API', version: VERSION, docs: `${url.origin}/docs`,
        engines: listEngines(env).length, flux2Pro: azureConfigured(env),
      });

    case 'GET /api/status':
      return json({ ...(await engineStatus(env)), flux2Pro: await azureStatus(env) }, 200, { 'cache-control': 'no-store' });

    case 'GET /api/models':
      return json({ ...catalog(env), auth: { required: auth.required, studioPublic: auth.studioPublic, keyValid: auth.valid } });

    case 'GET /api/image':
    case 'POST /api/image':
      return handleImage(request, env, ctx, url, auth, method);

    case 'GET /api/text':
    case 'POST /api/text':
      return handleText(request, env, ctx, url, auth, method);

    case 'GET /api/enhance':
    case 'POST /api/enhance':
      return handleEnhance(request, env, ctx, url, auth);

    case 'GET /v1/models':
      return json({
        object: 'list',
        data: [...TEXT_MODELS, ...IMAGE_MODELS.filter((m) => m.kind !== 'azure' || azureConfigured(env))]
          .map((m) => ({ id: m.id, object: 'model', created: 1735689600, owned_by: m.kind === 'azure' ? 'azure' : 'workers-ai', upstream: m.model })),
      });

    case 'POST /v1/chat/completions':
      return handleChatCompletions(request, env, ctx, url, auth);

    case 'POST /v1/images/generations':
      return handleImagesGenerations(request, env, ctx, url, auth);

    default:
      if (GENERATION_ROUTES.includes(path)) throw new HttpError(405, `Method ${request.method} not allowed on ${path}.`, 'method_not_allowed');
      throw new HttpError(404, `No API route at ${path}. See ${url.origin}/docs`, 'not_found');
  }
}
