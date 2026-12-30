import { createHash } from 'node:crypto';
import express from 'express';
import type { PrismaClient } from '@osp/database';
import { DEMO_SENDER } from '@osp/shared';
import { ClientRateWindow } from './http.js';

const page = (main: string) => `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Unsubscribe</title><main>${main}</main></html>`;

/** Capability only. This route never resolves a user or delegates to a session handler. */
export function mountUnsubscribe(server: express.Express, db: PrismaClient) {
  const rate = new ClientRateWindow(60);
  const path = '/api/v1/unsubscribe/:token';
  const raw = express.raw({ type: () => true, limit: 2048, inflate: false });
  const invalid = (res: express.Response) => res.status(404).type('html').send(page('Invalid link'));
  const handle = async (req: express.Request, res: express.Response) => {
    res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'" });
    try { rate.take(req); } catch { res.sendStatus(429); return; }
    const token = req.params.token;
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) { invalid(res); return; }
    const post = req.method === 'POST';
    if (post) {
      const body = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
      const boundary = /^multipart\/form-data;\s*boundary="?([A-Za-z0-9._-]{1,70})"?$/i.exec(req.get('content-type') ?? '')?.[1];
      const ok = boundary ? body.trimEnd() === `--${boundary}\r\nContent-Disposition: form-data; name="List-Unsubscribe"\r\n\r\nOne-Click\r\n--${boundary}--` :
        req.is('application/x-www-form-urlencoded') && body === 'List-Unsubscribe=One-Click';
      if (!ok) { res.sendStatus(400); return; }
    }
    try {
      const hash = createHash('sha256').update(token).digest('hex');
      const [row] = await db.$queryRaw<{ ok: boolean }[]>`SELECT outreach_optout(${hash},${post}) AS ok`;
      if (!row?.ok) { invalid(res); return; }
      res.type('html').send(page(post ? 'You have unsubscribed.' :
        `<h1>DEMO · Stop future emails from ${DEMO_SENDER.company}</h1><form method="post" action="/api/v1/unsubscribe/${token}"><button name="List-Unsubscribe" value="One-Click">Unsubscribe</button></form>`));
    } catch { res.sendStatus(503); }
  };
  server.get(path, handle);
  server.post(path, (req, res) => raw(req, res, (error: unknown) => error ? res.sendStatus(400) : void handle(req, res)));
}
