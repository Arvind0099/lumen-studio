export const ACCT = 'a'.repeat(32);
export const ACCT2 = '0123456789abcdef'.repeat(2);

export const quietConsole = (t) => {
  for (const m of ['warn', 'error']) t.mock.method(console, m, () => {});
};

export const fakeCtx = () => {
  const pending = [];
  return { pending, waitUntil: (p) => pending.push(p) };
};

export const pngBytes = (len = 200) => {
  const b = new Uint8Array(len);
  b.set([0x89, 0x50, 0x4e, 0x47]);
  return b;
};

export const b64 = (bytes) => Buffer.from(bytes).toString('base64');

export const streamOf = (chunks) => {
  const enc = new TextEncoder();
  return new ReadableStream({
    start(c) { for (const ch of chunks) c.enqueue(enc.encode(ch)); c.close(); },
  });
};

export async function collect(gen) {
  const out = [];
  for await (const x of gen) out.push(x);
  return out;
}
