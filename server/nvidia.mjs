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
    async *stream(messages, {signal, onStatus, onModel, onStreamStart, onUsage, tools, onToolCalls} = {}) {
      const key = getNvidiaApiKey();
      if (!key) throw new ProviderError('credentials_missing');
      const timeout = AbortSignal.timeout(provider.timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let status = null;
      let isStreaming = false;

      try {
        const requestMessages = messages.map(message => {
          if (message.role !== 'tool') return message;
          const result = JSON.parse(message.content, (_name, value) =>
            typeof value === 'string' ? value.replaceAll(key, '[redacted]') : value);
          return {...message, content: JSON.stringify(result)};
        });
        const upstream = await request(`${provider.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'},
          redirect: 'error',
          body: JSON.stringify({
            model: model.id, messages: requestMessages,
            max_tokens: model.maxTokens, stream: true,
            ...(tools ? {tools, tool_choice: 'auto'} : {}),
            chat_template_kwargs: {enable_thinking: model.enableThinking,
              ...(tools && model.enableThinking ? {force_nonempty_content: true} : {})},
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
        const calls = new Map();
        for await (const data of readEvents(upstream.body)) {
          if (data === '[DONE]') {
            if (calls.size && onToolCalls) {
              const result = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call);
              if (result.some(call => !/^[\w-]{1,160}$/.test(call.id) || !/^\w{1,80}$/.test(call.function.name)) ||
                  new Set(result.map(call => call.id)).size !== result.length) break;
              onToolCalls(result);
              return;
            }
            if (receivedContent) return;
            break;
          }
          const event = JSON.parse(data);
          if (event.error) break;
          for (const part of onToolCalls ? event.choices?.[0]?.delta?.tool_calls ?? [] : []) {
            if (!Number.isInteger(part.index) || part.index < 0 || part.index >= 12) throw new Error('Invalid tool call index');
            const call = calls.get(part.index) ?? {id: '', type: 'function', function: {name: '', arguments: ''}};
            call.id += part.id ?? '';
            call.function.name += part.function?.name ?? '';
            call.function.arguments += part.function?.arguments ?? '';
            if (call.id.length > 160 || call.function.name.length > 80 || call.function.arguments.length > 8192) {
              throw new Error('Tool call exceeds limits');
            }
            calls.set(part.index, call);
          }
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
