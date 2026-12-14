import fs from 'node:fs';
import Fastify, { type FastifyInstance } from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { createBilling, type Billing } from './lib/billing.js';
import { promotionRoutes } from './routes/promotions.js';
import { config } from './config.js';
import { registerAuth } from './auth.js';
import { HttpError } from './lib/errors.js';
import { authRoutes } from './routes/auth.js';
import { feedRoutes } from './routes/feed.js';
import { videoRoutes } from './routes/videos.js';
import { commentRoutes } from './routes/comments.js';
import { userRoutes } from './routes/users.js';
import { socialRoutes } from './routes/social.js';
import { uploadRoutes } from './routes/upload.js';
import { shareRoutes } from './routes/share.js';
import { discoverRoutes } from './routes/discover.js';
import { configRoutes } from './routes/config.js';
import { pool } from './db.js';
import { privateMediaDir } from './lib/private-media.js';
import { reactionRoutes, reactionAudioRoutes } from './routes/reactions.js';
import { directMessageRoutes } from './routes/direct-messages.js';
import { conversationMediaRoutes, conversationAudioRoutes } from './routes/conversation-media.js';
import { revealRoutes } from './routes/reveal.js';
import { studioRoutes } from './routes/studio.js';
import { videoMediaRoutes } from './routes/video-media.js';

export async function buildApp(opts: { logger?: boolean; billing?: Billing } = {}): Promise<FastifyInstance> {
  const billing = opts.billing ?? createBilling();
  const app = Fastify({
    logger: opts.logger === false ? false : { level: config.logLevel },
    trustProxy: true,
  });

  await app.register(cors, { origin: true });
  await app.register(multipart, {
    limits: { fileSize: config.maxUploadMb * 1024 * 1024, files: 1, fields: 10 },
  });

  fs.mkdirSync(privateMediaDir, { recursive: true });
  await app.register(fastifyStatic, { root: config.seedMediaDir, prefix: '/media/seed/' });
  await app.register(fastifyStatic, {
    root: config.uploadDir,
    prefix: '/media/uploads/',
    decorateReply: false,
    allowedPath: (pathname) => !pathname.toLowerCase().split(/[\\/]/).includes('private'),
  });

  registerAuth(app);

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send({ error: err.message });
    }
    const e = err as { statusCode?: number; code?: string; message?: string };
    if (e.code === 'FST_REQ_FILE_TOO_LARGE') {
      return reply.status(413).send({ error: `File is larger than ${config.maxUploadMb} MB` });
    }
    if (e.statusCode && e.statusCode < 500) {
      return reply.status(e.statusCode).send({ error: e.message });
    }
    req.log.error(err);
    return reply.status(500).send({ error: 'Internal server error' });
  });

  app.get('/health', async () => {
    await pool.query('SELECT 1');
    return { ok: true };
  });

  await app.register(
    async (api) => {
      await api.register(authRoutes);
      await api.register(feedRoutes, { environment: billing.environment });
      await api.register(videoRoutes, { environment: billing.environment });
      await api.register(promotionRoutes, { billing });
      await api.register(commentRoutes);
      await api.register(userRoutes);
      await api.register(socialRoutes);
      await api.register(uploadRoutes);
      await api.register(discoverRoutes);
      await api.register(configRoutes);
      await api.register(studioRoutes);
      await api.register(revealRoutes);
      await api.register(directMessageRoutes);
      await api.register(conversationMediaRoutes);
      await api.register(reactionRoutes);
    },
    { prefix: '/api' },
  );
  await app.register(shareRoutes);
  await app.register(videoMediaRoutes);
  await app.register(conversationAudioRoutes);
  await app.register(reactionAudioRoutes);

  return app;
}
