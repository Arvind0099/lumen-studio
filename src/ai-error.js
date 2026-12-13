// Maps Workers AI / engine-pool failures to friendly HttpErrors.
import { HttpError } from './http.js';
import { PoolError } from './pool.js';

function untilReset(resetAt) {
  const mins = Math.max(1, Math.round((resetAt - Date.now()) / 60000));
  const h = Math.floor(mins / 60);
  return h ? `${h}h ${mins % 60}m` : `${mins}m`;
}

export function aiError(err, modelId) {
  if (err instanceof HttpError) return err;
  if (err instanceof PoolError) {
    if (err.kind === 'exhausted') {
      return new HttpError(429, `Every engine has used today’s free allocation. They refill at 00:00 UTC (in ${untilReset(err.resetAt)}).`, 'quota_exceeded');
    }
    if (err.kind === 'empty') return new HttpError(503, 'No AI engines are configured on this server.', 'no_engines');
    return new HttpError(503, 'The model is busy right now — try again in a few seconds.', 'model_busy');
  }

  const msg = String(err?.message || err || 'Unknown error');
  console.error(`AI error (${modelId}):`, msg);
  if (/nsfw|safety|flagged|moderation|content policy/i.test(msg)) {
    return new HttpError(400, 'The prompt was blocked by the model safety filter. Try rephrasing it.', 'content_blocked');
  }
  if (err?.status === 410 || err?.code === 5028 || /deprecated/i.test(msg)) {
    return new HttpError(400, `Model "${modelId}" has been retired by Cloudflare. Pick another model.`, 'unknown_model');
  }
  if (err?.code === 5006 || /validation|invalid input|bad input|required properties|must be/i.test(msg)) {
    return new HttpError(400, `The model rejected these settings: ${msg.replace(/^.*?:\s*/, '').slice(0, 200)}`, 'invalid_input');
  }
  if (err?.code === 5007 || /no such model|unknown model|not found/i.test(msg)) {
    return new HttpError(400, `Model "${modelId}" is not available.`, 'unknown_model');
  }
  if (/paid plan|upgrade/i.test(msg)) return new HttpError(402, `Model "${modelId}" needs a paid Workers plan.`, 'requires_paid_plan');
  return new HttpError(502, `Generation failed: ${msg.slice(0, 200)}`, 'upstream_error');
}
