import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  handleClarifyRequest,
  handleGuardedExecuteRequest,
  handleQueryRequest,
  isGeminiReady,
} from './server/pipeline.ts';
import {
  checkPreviewDbReady,
  connectCustomDatabase,
  DatabaseConnectionRequest,
  disconnectCustomDatabase,
  getActiveSchema,
  getDatabaseStatus,
  testCustomConnection,
} from './server/previewDb.ts';

const PORT = 3000;

function extractSessionId(req: express.Request): string | null {
  const fromQuery = typeof req.query?.session_id === 'string' ? req.query.session_id : null;
  const fromBody = typeof req.body?.session_id === 'string' ? req.body.session_id : null;
  const fromHeader = typeof req.headers['x-session-id'] === 'string' ? req.headers['x-session-id'] : null;
  return (fromBody || fromQuery || fromHeader || '').trim() || null;
}

function parseConnectionRequest(body: Record<string, unknown>): DatabaseConnectionRequest {
  const host = typeof body?.host === 'string' ? body.host.trim() : '';
  const database_name = typeof body?.database_name === 'string' ? body.database_name.trim() : '';
  const username = typeof body?.username === 'string' ? body.username.trim() : '';
  const password = typeof body?.password === 'string' ? body.password : '';
  const port = Number(body?.port ?? 5432);

  if (!host || !database_name || !username) {
    throw new Error('Host, database_name, and username are required.');
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Port must be an integer between 1 and 65535.');
  }

  return {
    session_id: typeof body?.session_id === 'string' ? body.session_id.trim() || null : null,
    connection_name: typeof body?.connection_name === 'string' ? body.connection_name.trim() || null : null,
    db_type: 'postgresql',
    host,
    port,
    database_name,
    username,
    password,
  };
}

async function startServer() {
  const app = express();
  app.use(express.json());

  app.get('/health', (_req, res) => {
    const dbOk = checkPreviewDbReady();
    const llmOk = isGeminiReady();
    res.json({
      status: dbOk && llmOk ? 'ok' : 'degraded',
      app_name: 'QueryGuard',
      database_connected: dbOk,
      llm_configured: llmOk,
      message: dbOk && llmOk ? 'All preview systems operational.' : 'Check database or Gemini API configuration.',
    });
  });

  app.get('/schema', (req, res) => {
    res.json(getActiveSchema(extractSessionId(req)));
  });

  app.post('/api/database/test-connection', async (req, res) => {
    try {
      const payload = parseConnectionRequest(req.body ?? {});
      const result = await testCustomConnection(payload);
      res.json(result);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Connection test failed.' });
    }
  });

  app.post('/api/database/connect', async (req, res) => {
    try {
      const payload = parseConnectionRequest(req.body ?? {});
      const result = await connectCustomDatabase(payload);
      res.json(result);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Failed to connect to PostgreSQL.' });
    }
  });

  app.post('/api/database/disconnect', async (req, res) => {
    try {
      const result = await disconnectCustomDatabase(extractSessionId(req));
      res.json(result);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Failed to disconnect.' });
    }
  });

  app.get('/api/database/schema', (req, res) => {
    res.json(getActiveSchema(extractSessionId(req)));
  });

  app.get('/api/database/status', (req, res) => {
    res.json(getDatabaseStatus(extractSessionId(req)));
  });

  app.post('/query', async (req, res) => {
    const rawQuestion = typeof req.body?.question === 'string' ? req.body.question.trim().replace(/\s+/g, ' ') : '';
    if (rawQuestion.length < 3 || rawQuestion.length > 600) {
      res.status(422).json({ detail: 'Please enter a valid natural-language question (3 to 600 characters).' });
      return;
    }

    try {
      const result = await handleQueryRequest(rawQuestion, extractSessionId(req));
      res.json(result);
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : 'Unexpected server error.' });
    }
  });

  app.post('/clarify', async (req, res) => {
    const { session_id, clarification_id, selected_option_id, selected_option_label, custom_clarification } =
      req.body ?? {};
    if (!session_id || !clarification_id) {
      res.status(400).json({ detail: 'Missing session_id or clarification_id.' });
      return;
    }

    try {
      const result = await handleClarifyRequest({
        session_id: String(session_id),
        clarification_id: String(clarification_id),
        selected_option_id: selected_option_id ? String(selected_option_id) : undefined,
        selected_option_label: selected_option_label ? String(selected_option_label) : undefined,
        custom_clarification: custom_clarification ? String(custom_clarification) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ detail: err instanceof Error ? err.message : 'Clarification failed.' });
    }
  });

  app.post('/execute', async (req, res) => {
    const sql = typeof req.body?.sql === 'string' ? req.body.sql : '';
    const clarifiedIntent = typeof req.body?.clarified_intent === 'string' ? req.body.clarified_intent : '';
    if (sql.trim().length < 6 || clarifiedIntent.trim().length < 3) {
      res.status(422).json({ detail: 'Valid sql and clarified_intent are required.' });
      return;
    }

    try {
      const result = await handleGuardedExecuteRequest(sql, clarifiedIntent, extractSessionId(req));
      res.json(result);
    } catch (err) {
      res.status(500).json({ detail: err instanceof Error ? err.message : 'Execution failed.' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`QueryGuard preview server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
