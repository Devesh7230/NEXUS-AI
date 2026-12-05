const sessionLifetime = 6 * 60 * 60 * 1000;
const warningWindow = 5 * 60 * 1000;
const outputLimit = 160;
const historyLimit = 20;
const demos = {
  version: {command: '$PSVersionTable.PSVersion', result: 'Completed', lines: ['Major  Minor', '5      1']},
  error: {command: 'Get-Item (demo only)', result: 'Failed', lines: ['Get-Item: Demo target was not found.']},
};

export function terminalPreview({
  now = Date.now, schedule = setTimeout, unschedule = clearTimeout, onChange = () => {},
} = {}) {
  let session = null;
  let run = null;
  let sessionTimer;
  let outputTimer;
  let output = [];
  const history = [];

  function append(text, error = false) {
    output.push({text, error});
    if (output.length > outputLimit) output.shift();
  }

  function finish(state) {
    unschedule(outputTimer);
    history.unshift({...run, state, finishedAt: now()});
    if (history.length > historyLimit) history.pop();
    run = null;
    session.state = state;
    append(state, state === 'Failed');
  }

  function sync() {
    unschedule(sessionTimer);
    if (!session || session.expired) return;
    const remaining = session.expiresAt - now();
    if (remaining <= 0) {
      session.expired = true;
      if (run) finish('Expired');
    } else {
      session.warning = remaining <= warningWindow;
      sessionTimer = schedule(sync, session.warning ? remaining : remaining - warningWindow);
    }
    onChange();
  }

  return {
    get session() { return session; },
    get running() { return run !== null; },
    get output() { return output; },
    get history() { return history; },
    sync,
    start(project) {
      if (run) return false;
      session = {project, expiresAt: now() + sessionLifetime, warning: false, expired: false, state: 'Ready'};
      output = [];
      sync();
      return true;
    },
    run(demo) {
      sync();
      if (!session || session.expired || run || !Object.hasOwn(demos, demo)) return false;
      const {command, lines, result} = demos[demo];
      run = {command, startedAt: now(), directory: session.project?.root ?? null};
      session.state = 'Demo running';
      append(`PS> ${command}`);
      onChange();
      let index = 0;
      function nextLine() {
        sync();
        if (!run) return;
        if (index < lines.length) {
          append(lines[index++], result === 'Failed');
          outputTimer = schedule(nextLine, 450);
        } else finish(result);
        onChange();
      }
      outputTimer = schedule(nextLine, 450);
      return true;
    },
    cancel() {
      sync();
      if (!run) return;
      finish('Cancelled');
      onChange();
    },
    clear() {
      output = [];
      onChange();
    },
    reset() {
      unschedule(sessionTimer);
      unschedule(outputTimer);
      session = null;
      run = null;
      output = [];
      history.length = 0;
      onChange();
    },
  };
}
