const labels = {
  reachability: 'API reachability',
  authentication: 'Authentication',
  modelIdentifier: 'Model identifier',
  streamingCompletion: 'Streaming completion',
};
const date = value => value ? new Date(value).toLocaleString() : 'Unavailable';
const count = value => value == null ? 'Unavailable' : Number(value).toLocaleString();
const percent = value => value == null ? 'Unavailable' : `${value}%`;
const millis = value => value == null ? 'Unavailable' : `${value} ms`;
const gib = value => `${(value / 2 ** 30).toFixed(1)} GiB`;
const capacity = value => value ? `${gib(value.used)} of ${gib(value.total)} (${percent(value.percent)})` : 'Unavailable';

function section(parent, title, {element}) {
  const root = element('section', '', {class: 'monitor-section'});
  root.append(element('h3', title));
  parent.append(root);
  return root;
}

function metrics(parent, items, {element}) {
  const list = element('dl', '', {class: 'monitor-metrics'});
  for (const [label, value] of items) {
    const metric = element('div');
    metric.append(element('dt', label), element('dd', value));
    list.append(metric);
  }
  parent.append(list);
}

function table(parent, headers, rows, empty, {element}) {
  if (!rows.length) return parent.append(element('p', empty));
  const frame = element('div', '', {class: 'monitor-table'});
  const list = element('table');
  const head = element('thead');
  const headings = element('tr');
  for (const name of headers) headings.append(element('th', name, {scope: 'col'}));
  head.append(headings);
  const body = element('tbody');
  for (const cells of rows) {
    const row = element('tr');
    for (const value of cells) row.append(element('td', value));
    body.append(row);
  }
  list.append(head, body);
  frame.append(list);
  parent.append(frame);
}

function showReview(parent, review, controls, refresh) {
  const {element, api, field, submitForm, status} = controls;
  const root = section(parent, 'Configuration review required', controls);
  root.classList.add('monitor-warning');
  root.append(element('p', `Changed fields: ${review.fields.join(', ')}. Chat and provider tests are paused. Review the provider details below before approving the current configuration.`));
  const form = element('form');
  const password = field(form, 'password', 'Administrator password', 'password',
    {required: '', maxlength: '256', autocomplete: 'current-password'});
  root.append(form);
  submitForm(form, 'Approve configuration and resume', async () => {
    const value = password.value;
    form.reset();
    await api('usage/review', 'POST', {password: value, revision: review.revision});
    await refresh();
    status.textContent = 'Configuration reviewed. Provider operations resumed.';
  }, false);
}

export function usagePage(panel, data, controls, refresh) {
  const {element, button, api, status} = controls;
  const {provider, usage, quota, infrastructure, diagnostics, configurationReview} = data;
  panel.append(button('Refresh', refresh));
  if (configurationReview.paused) showReview(panel, configurationReview, controls, refresh);
  const upstream = section(panel, 'AI provider status', controls);
  metrics(upstream, [
    ['Provider', provider.name], ['Active model', provider.model], ['API endpoint', provider.endpoint],
    ['Last observed status', provider.status], ['Credential', provider.credentialConfigured ? 'Configured' : 'Unconfigured'],
    ['Last successful request', date(provider.lastSuccess?.finishedAt)], ['Last failed request', date(provider.lastFailure?.finishedAt)],
    ['Latest connection test', date(diagnostics.lastVerification?.checkedAt)], ['Latest error', provider.latestError ?? 'None recorded'],
  ], controls);

  const tokens = section(panel, 'Token usage', controls);
  tokens.append(element('p', 'Counts are provider-reported. Requests without token data are excluded from totals. Usage periods use UTC.'));
  table(tokens, ['Period', 'Input tokens', 'Output tokens', 'Total tokens', 'Requests reporting totals'], [
    ['Today', usage.daily], ['This month', usage.monthly],
  ].map(([period, values]) => [period, count(values.inputTokens), count(values.outputTokens), count(values.totalTokens),
    `${values.reportedTotals} of ${values.requests}`]), '', controls);
  table(tokens, ['Time', 'Operation', 'Result', 'HTTP', 'Latency', 'Input', 'Output', 'Total'], usage.history.map(row =>
    [date(row.finishedAt), row.operation, row.outcome, count(row.httpStatus), millis(row.latencyMs),
      count(row.inputTokens), count(row.outputTokens), count(row.totalTokens)]), 'No requests have been recorded.', controls);

  const limits = section(panel, 'Quota and rate limits', controls);
  limits.append(element('p', 'Provider quota, remaining quota, rate limits, reset time, and expiration: Unavailable from provider API.'));
  metrics(limits, [['Local monthly token limit', quota.localMonthlyLimit == null ? 'Unconfigured' : count(quota.localMonthlyLimit)],
    ['Confirmed usage of local limit', percent(quota.localPercent)]], controls);

  const local = section(panel, 'Local infrastructure', controls);
  const {sample} = infrastructure;
  metrics(local, [
    ['Monitoring', infrastructure.enabled ? 'Enabled' : 'Disabled'],
    ['Backend health', sample?.health ?? 'API responding'], ['Last sample', date(sample?.sampledAt)],
    ['Host CPU', percent(sample?.cpuPercent)], ['Host RAM', capacity(sample?.ram)], ['Database disk', capacity(sample?.disk)],
    ['Process uptime', `${count(infrastructure.uptimeSeconds)} s`], ['Mean request latency', millis(infrastructure.meanLatencyMs)],
    ['Recorded request failures', count(infrastructure.failures)],
  ], controls);

  const checks = section(panel, 'Connection diagnostics', controls);
  const test = button('Test connection', async () => {
    status.textContent = 'Verifying the provider connection…';
    await api('usage/test', 'POST');
    await refresh();
    status.textContent = 'Connection test recorded.';
  });
  test.disabled = configurationReview.paused;
  checks.append(test);
  metrics(checks, [
    ...Object.entries(labels).map(([key, label]) => [label, diagnostics.checks[key]]),
    ['Latest provider HTTP status', count(diagnostics.lastVerification?.providerHttpStatus)],
    ['Latest test', date(diagnostics.lastVerification?.checkedAt)],
    ['Last fully verified', date(diagnostics.lastSuccessfulVerification?.checkedAt)],
    ['Latest diagnostic error', diagnostics.lastVerification?.error?.message ?? 'None reported'],
  ], controls);
  table(checks, ['Test time', 'HTTP', ...Object.values(labels), 'Error'], diagnostics.history.map(row =>
    [date(row.checkedAt), count(row.providerHttpStatus), ...Object.keys(labels).map(key => row.checks[key]),
      row.error?.message ?? 'None reported']), 'No connection tests have been recorded.', controls);
}

export function notificationsPage(panel, notices, controls, refresh) {
  const {element, button, api} = controls;
  const actions = element('div', '', {class: 'settings-actions'});
  actions.append(button('Refresh', refresh));
  if (notices.length) {
    actions.append(
      button('Mark all as read', async () => { await api('notifications/read-all', 'POST'); await refresh(); }),
      button('Clear history', async () => {
        if (!confirm('Clear notification history? This cannot be undone.')) return;
        await api('notifications', 'DELETE', {confirm: true});
        await refresh();
      }),
    );
  }
  panel.append(actions);
  if (!notices.length) panel.append(element('p', 'No notifications yet.'));
  for (const notice of notices) {
    const row = element('article', '', {class: 'monitor-section'});
    row.append(element('strong', notice.message), element('p',
      `${notice.severity === 'high' ? 'High' : 'Warning'} · ${date(notice.createdAt)} · ${notice.readAt ? 'Read' : 'Unread'}`));
    if (!notice.readAt) row.append(button('Mark as read', async () => {
      await api(`notifications/${notice.id}/read`, 'POST');
      await refresh();
    }));
    panel.append(row);
  }
}

export function monitoringForm(panel, settings, controls) {
  const {element, field, submitForm, api, status} = controls;
  const form = element('form');
  const checkbox = (key, label, checked) => { field(form, key, label, 'checkbox').checked = checked; };
  const number = (key, label, min, max) => {
    const input = field(form, key, label, 'number', {min, max, step: 1});
    input.value = settings[key] ?? '';
    input.required = key !== 'monthlyTokenLimit';
  };
  checkbox('enabled', 'Enable monitoring', settings.enabled);
  number('intervalSeconds', 'Infrastructure sample interval (seconds)', 15, 3600);
  number('monthlyTokenLimit', 'Local monthly token limit (optional)', 1, Number.MAX_SAFE_INTEGER);
  field(form, 'usageThresholds', 'Usage thresholds (%)', 'text', {required: '', maxlength: '399'}).value = settings.usageThresholds.join(', ');
  number('cpuThreshold', 'CPU warning (%)', 1, 100);
  number('ramThreshold', 'RAM warning (%)', 1, 100);
  number('diskThreshold', 'Disk used warning (%)', 1, 100);
  form.append(element('p', 'Separate usage thresholds with commas. Security review alerts are always enabled.'));
  for (const [key, value] of Object.entries(settings.preferences)) checkbox(key, `Notify about ${key} events`, value);
  panel.append(form);
  submitForm(form, 'Save monitoring settings', async () => {
    const values = form.elements;
    await api('monitoring', 'PUT', {
      enabled: values.enabled.checked,
      intervalSeconds: values.intervalSeconds.valueAsNumber,
      monthlyTokenLimit: values.monthlyTokenLimit.value === '' ? null : values.monthlyTokenLimit.valueAsNumber,
      usageThresholds: values.usageThresholds.value.split(',').map(value => Number(value.trim())),
      cpuThreshold: values.cpuThreshold.valueAsNumber, ramThreshold: values.ramThreshold.valueAsNumber,
      diskThreshold: values.diskThreshold.valueAsNumber,
      preferences: Object.fromEntries(Object.keys(settings.preferences).map(key => [key, values[key].checked])),
    });
    status.textContent = 'Monitoring settings saved.';
  }, false);
}
