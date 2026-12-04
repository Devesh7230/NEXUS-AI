import {ProviderError} from './provider-errors.mjs';

async function* readEvents(body) {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of body) {
    pending += decoder.decode(chunk, {stream: true});
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(pending))) {
      const event = pending.slice(0, boundary.index);
      pending = pending.slice(boundary.index + boundary[0].length);
      const data = event.split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trimStart())
        .join('\n');
      if (data) yield data;
    }
  }
}

export function createNvidiaProvider(config, request = fetch) {
  const {provider, model, getNvidiaApiKey} = config;

  const adapter = {
    provider,
    model,
    async probe(observer) {
      const messages = [{role: 'user', content: 'Reply with one word.'}];
      for await (const _text of adapter.stream(messages, observer)) {
        // Consume the stream to validate its completion marker.
      }
    },
    async *stream(messages, {signal, onStatus, onModel, onStreamStart, onUsage} = {}) {
      const key = getNvidiaApiKey();
      if (!key) throw new ProviderError('credentials_missing');
      const timeout = AbortSignal.timeout(provider.timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let status = null;
      let isStreaming = false;

      try {
        const upstream = await request(`${provider.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'},
          redirect: 'error',
          body: JSON.stringify({
            model: model.id, messages,
            max_tokens: model.maxTokens, stream: true,
            chat_template_kwargs: {enable_thinking: model.enableThinking},
          }),
          signal: requestSignal,
        });
        status = upstream.status;
        onStatus?.(status);

        if (!upstream.ok || !upstream.headers.get('content-type')?.startsWith('text/event-stream') || !upstream.body) {
          const code = status === 429 ? 'rate_limited'
            : status === 401 || status === 403 ? 'access_denied' : 'unexpected_response';
          await upstream.body?.cancel().catch(() => {});
          throw new ProviderError(code, status);
        }

        isStreaming = true;
        onStreamStart?.();
        let receivedContent = false;
        for await (const data of readEvents(upstream.body)) {
          if (data === '[DONE]') {
            if (receivedContent) return;
            break;
          }
          const event = JSON.parse(data);
          if (event.error) break;
          if (event.usage && typeof event.usage === 'object') onUsage?.(event.usage);
          if (typeof event.model === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._/-]{0,199}$/.test(event.model) &&
              !event.model.includes(key)) {
            onModel?.(event.model);
          }
          const text = event.choices?.[0]?.delta?.content;
          if (typeof text !== 'string' || !text) continue;
          receivedContent ||= Boolean(text.trim());
          yield text;
        }
        throw new ProviderError('invalid_stream', status);
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        const code = timeout.aborted ? 'timed_out' : isStreaming ? 'invalid_stream' : 'connection_failed';
        throw new ProviderError(code, status);
      }
    },
  };
  return adapter;
}
