import {logProviderError, ProviderError} from './provider-errors.mjs';

export function chatHandler(adapter) {
  return async (req, res) => {
    const {messages} = req.body ?? {};
    if (!Array.isArray(messages) || messages.length < 1 || messages.length > 41 ||
        messages.length % 2 !== 1 || messages.some((message, index) =>
          message?.role !== (index % 2 ? 'assistant' : 'user') ||
          typeof message.content !== 'string' || !message.content.trim())) {
      return res.status(400).json({error: 'Invalid chat messages.'});
    }

    const normalized = messages.map(({role, content}) => ({role, content}));
    return sendChat(adapter, normalized, res);
  };
}

export async function sendChat(adapter, messages, res, saveResult) {
  const disconnect = new AbortController();
  const abort = () => disconnect.abort();
  res.once('close', abort);
  let reply = '';
  let saved = false;
  function startStream() {
    if (res.headersSent || disconnect.signal.aborted) return;
    res.set({'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store'});
    res.flushHeaders();
  }
  try {
    for await (const text of adapter.stream(messages, {
      signal: disconnect.signal,
      onStreamStart: startStream,
      onActivity(activity) {
        if (disconnect.signal.aborted) return;
        startStream();
        res.write(JSON.stringify({activity}) + '\n');
      },
    })) {
      if (disconnect.signal.aborted) break;
      if (saveResult) reply += text;
      res.write(JSON.stringify({text}) + '\n');
    }
    if (disconnect.signal.aborted) return;
    saveResult?.(reply, 'complete');
    saved = true;
    res.end('{"done":true}\n');
  } catch (error) {
    if (disconnect.signal.aborted) return;
    const safe = error instanceof ProviderError ? error : new ProviderError('connection_failed');
    logProviderError(adapter.provider.id, 'chat', safe);
    if (res.headersSent) res.end(JSON.stringify({error: safe.message}) + '\n');
    else res.status(safe.localHttpStatus).json({error: safe.message});
  } finally {
    res.off('close', abort);
    if (saveResult && !saved) {
      try { saveResult(reply, 'interrupted'); }
      catch { console.warn('[chat] Unable to save interrupted conversation turn.'); }
    }
  }
}
