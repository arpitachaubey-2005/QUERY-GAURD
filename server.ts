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
import { checkPreviewDbReady, SCHEMA_METADATA } from './server/previewDb.ts';

const PORT = 3000;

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

  app.get('/schema', (_req, res) => {
    res.json(SCHEMA_METADATA);
  });

  app.post('/query', async (req, res) => {
    const rawQuestion = typeof req.body?.question === 'string' ? req.body.question.trim().replace(/\s+/g, ' ') : '';
    if (rawQuestion.length < 3 || rawQuestion.length > 600) {
      res.status(422).json({ detail: 'Please enter a valid natural-language question (3 to 600 characters).' });
      return;
    }

    try {
      const result = await handleQueryRequest(rawQuestion, req.body?.session_id ?? null);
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
      const result = await handleGuardedExecuteRequest(sql, clarifiedIntent);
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
