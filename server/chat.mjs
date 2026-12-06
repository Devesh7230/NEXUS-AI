import {logProviderError, ProviderError} from './provider-errors.mjs';

export function chatHandler(adapter, prepareChat, webSearch) {
  return async (req, res) => {
    const {messages} = req.body ?? {};
    if (!prepareChat && (!Array.isArray(messages) || messages.length < 1 || messages.length > 41 ||
        messages.length % 2 !== 1 || messages.some((message, index) =>
          message?.role !== (index % 2 ? 'assistant' : 'user') ||
          typeof message.content !== 'string' || !message.content.trim()))) {
      return res.status(400).json({error: 'Invalid chat messages.'});
    }

    const disconnect = new AbortController();
    res.once('close', () => disconnect.abort());
    try {
      const chat = prepareChat ? prepareChat(req, res) : {
        messages: messages.map(({role, content}) => ({role, content})),
      };
      if (!chat) return;
      const selectedAdapter = chat.adapter ?? adapter;
      const stream = webSearch
        ? options => webSearch(selectedAdapter, chat.messages, options, chat.projectAttached)
        : options => selectedAdapter.stream(chat.messages, options);
      let reply = '';
      function startStream() {
        if (res.headersSent) return;
        res.set({'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-store'});
        res.flushHeaders();
      }
      for await (const text of stream({
        signal: disconnect.signal,
        onStreamStart: startStream,
        onProgress(progress) {
          startStream();
          res.write(JSON.stringify({progress}) + '\n');
        },
      })) {
        if (chat.save) reply += text;
        res.write(JSON.stringify({text}) + '\n');
      }
      if (disconnect.signal.aborted) return;
      let turnId;
      if (chat.save) {
        try {
          turnId = chat.save(reply);
        } catch {
          res.end(JSON.stringify({error: 'The reply finished, but the turn could not be saved locally.'}) + '\n');
          return;
        }
      }
      res.end(JSON.stringify({done: true, turnId}) + '\n');
    } catch (error) {
      if (disconnect.signal.aborted) return;
      const safe = error instanceof ProviderError ? error : new ProviderError('connection_failed');
      logProviderError(adapter.provider.id, 'chat', safe);
      if (res.headersSent) res.end(JSON.stringify({error: safe.message}) + '\n');
      else res.status(safe.localHttpStatus).json({error: safe.message});
    }
  };
}
