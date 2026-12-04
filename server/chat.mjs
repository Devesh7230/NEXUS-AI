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

    const disconnect = new AbortController();
    res.once('close', () => disconnect.abort());
    const normalized = messages.map(({role, content}) => ({role, content}));
    try {
      for await (const text of adapter.stream(normalized, {
        signal: disconnect.signal,
        onStreamStart() {
          res.set({'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store'});
          res.flushHeaders();
        },
      })) {
        res.write(JSON.stringify({text}) + '\n');
      }
      res.end('{"done":true}\n');
    } catch (error) {
      if (disconnect.signal.aborted) return;
      const safe = error instanceof ProviderError ? error : new ProviderError('connection_failed');
      logProviderError(adapter.provider.id, 'chat', safe);
      if (res.headersSent) res.end(JSON.stringify({error: safe.message}) + '\n');
      else res.status(safe.localHttpStatus).json({error: safe.message});
    }
  };
}
