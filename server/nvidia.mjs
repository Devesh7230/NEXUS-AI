import {ProviderError} from './provider-errors.mjs';

function eventData(event) {
  return event.split(/\r?\n/)
    .filter(line => line.startsWith('data:'))
    .map(line => line.slice(5).replace(/^ /, ''))
    .join('\n');
}

async function* readEvents(body) {
  const decoder = new TextDecoder();
  let pending = '';
  for await (const chunk of body) {
    pending += decoder.decode(chunk, {stream: true});
    let boundary;
    while ((boundary = /\r?\n\r?\n/.exec(pending))) {
      const event = pending.slice(0, boundary.index);
      pending = pending.slice(boundary.index + boundary[0].length);
      const data = eventData(event);
      if (data) yield data;
    }
  }
  // Some gateways close immediately after the final SSE marker.
  if (eventData(pending + decoder.decode()).trim() === '[DONE]') yield '[DONE]';
}

export function createNvidiaProvider(config, request = fetch) {
  const {provider, model, getNvidiaApiKey} = config;

  const adapter = {
    provider,
    async *stream(messages, {signal, onStreamStart, tools, onToolCalls, enableThinking = model.enableThinking} = {}) {
      const key = getNvidiaApiKey();
      if (!key) throw new ProviderError('credentials_missing');
      const timeout = AbortSignal.timeout(provider.timeoutMs);
      const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
      let status = null;
      let isStreaming = false;

      try {
        const requestMessages = messages.map(message => message.role !== 'tool' ? message : {
          ...message,
          content: JSON.stringify(JSON.parse(message.content, (_name, value) =>
            typeof value === 'string' ? value.replaceAll(key, '[redacted]') : value)),
        });
        const upstream = await request(`${provider.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${key}`,
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
          },
          redirect: 'error',
          body: JSON.stringify({
            model: model.id, messages: requestMessages,
            max_tokens: model.maxTokens, stream: true,
            ...(tools ? {tools, tool_choice: 'auto'} : {}),
            chat_template_kwargs: {
              enable_thinking: enableThinking,
              ...(tools && enableThinking ? {force_nonempty_content: true} : {}),
            },
          }),
          signal: requestSignal,
        });
        status = upstream.status;

        if (!upstream.ok || !upstream.headers.get('content-type')?.startsWith('text/event-stream') || !upstream.body) {
          const code = status === 429 ? 'rate_limited'
            : status === 401 || status === 403 ? 'access_denied' : 'unexpected_response';
          await upstream.body?.cancel().catch(() => {});
          throw new ProviderError(code, status);
        }

        isStreaming = true;
        onStreamStart?.();
        let receivedContent = false;
        let outputLimited = false;
        const calls = new Map();
        for await (const data of readEvents(upstream.body)) {
          if (data.trim() === '[DONE]') {
            if (outputLimited) throw new ProviderError('output_limit', status);
            if (calls.size) {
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
          const choice = event.choices?.[0];
          outputLimited ||= choice?.finish_reason === 'length';
          for (const part of onToolCalls ? choice?.delta?.tool_calls ?? [] : []) {
            if (!Number.isInteger(part.index) || part.index < 0 || part.index >= 12) throw Error('Invalid tool call index');
            const call = calls.get(part.index) ?? {id: '', type: 'function', function: {name: '', arguments: ''}};
            call.id += part.id ?? '';
            call.function.name += part.function?.name ?? '';
            call.function.arguments += part.function?.arguments ?? '';
            if (call.id.length > 160 || call.function.name.length > 80 || call.function.arguments.length > 65536) {
              throw Error('Tool call exceeds limits');
            }
            calls.set(part.index, call);
          }
          const text = choice?.delta?.content;
          if (typeof text !== 'string' || !text) continue;
          receivedContent ||= Boolean(text.trim());
          yield text;
        }
        throw new ProviderError(outputLimited ? 'output_limit' : 'invalid_stream', status);
      } catch (error) {
        if (error instanceof ProviderError) throw error;
        const code = timeout.aborted ? 'timed_out' : isStreaming ? 'invalid_stream' : 'connection_failed';
        throw new ProviderError(code, status);
      }
    },
  };
  return adapter;
}
