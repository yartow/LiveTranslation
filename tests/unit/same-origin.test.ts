import { describe, it, expect } from 'vitest';
import express from 'express';
import request from 'supertest';
import { isForeignOrigin, refuseForeignChanges } from '../../server/lib/same-origin.js';

describe('isForeignOrigin', () => {
  it('accepts the app itself, on this Mac or from a phone, and non-browsers', () => {
    expect(isForeignOrigin({ origin: 'http://localhost:3000', host: 'localhost:3000' })).toBe(false);
    expect(isForeignOrigin({ origin: 'http://192.168.1.5:3000', host: '192.168.1.5:3000' })).toBe(false);
    expect(isForeignOrigin({ host: 'localhost:3000' })).toBe(false);
  });
  it('refuses other sites, other ports and "null"', () => {
    for (const origin of ['http://evil.example', 'http://localhost:5002', 'null']) {
      expect(isForeignOrigin({ origin, host: 'localhost:3000' })).toBe(true);
    }
  });
});

describe('refuseForeignChanges', () => {
  const app = express();
  app.use(refuseForeignChanges);
  app.all('/x', (_req, res) => { res.json({ ok: true }); });

  it('blocks a change from another site but not a read', async () => {
    await request(app).post('/x').set('Origin', 'http://evil.example').expect(403);
    await request(app).get('/x').set('Origin', 'http://evil.example').expect(200);
    await request(app).post('/x').expect(200);
  });
});
