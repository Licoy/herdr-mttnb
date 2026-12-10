import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { setImmediate } from 'node:timers/promises';

function load(file, bindings, names) {
  const code = readFileSync(new URL(`../mods/${file}/main.js`, import.meta.url), 'utf8')
    .replace(/^import[\s\S]*?from "[^"]+";\n/gm, '')
    .replace(/export default class /g, 'class ')
    .replace(/export function /g, 'function ');
  return vm.runInNewContext(`${code}\n;({${names.join(',')}})`, { View: class {}, ...bindings });
}

function fixture(program = { shell: true }, cached) {
  const space = { id: 'space', folder: '/project', tabs: [{ id: 'tab' }, { id: 'other' }] };
  const ps = [{ pane: 'pane', terminal: 't1', tab: 'tab', program, cwd: '/foreground' }];
  const state = { 'mttnb-spaces.shells': cached ? { pane: cached } : {} };
  const calls = [];
  let root = '/project';
  const bindings = {
    panes: () => ps, spaces: () => [space], home: () => '/home',
    shared: key => state[key], setShared: (key, value) => { state[key] = value; },
    notify: value => calls.push(['notify', value]),
    exec: async (command, args, options) => {
      calls.push([command, args, options]);
      if (command === 'hc') return { code: 0, stdout: JSON.stringify(args[0] === 'get' ? { pid: 123 } : { address: space.machine ? 'remote/desk' : 'desk' }) };
      if (args[1].includes('"$SHELL"')) return { code: 0, stdout: options?.on ? '/bin/bash' : '/bin/zsh' };
      return { code: 0, stdout: root };
    },
    hc: async args => bindings.exec('hc', args),
  };
  return { space, ps, state, calls, bindings, setRoot: value => { root = value; } };
}

test('new desk ignores foreground child shell cwd with a cold cache', async () => {
  const f = fixture();
  const desk = load('mttnb-desk', f.bindings, ['startDesk', 'folderOf']);
  await desk.startDesk({ space: f.space, tab: f.space.tabs[0] }, { installed: true, key: 'test', name: 'Test', run: ['test-agent'] });
  const run = f.calls.find(([command, args]) => command === 'hc' && args[0] === 'run')[1];
  assert.equal(run[run.indexOf('--cwd') + 1], '/project');
});

for (const program of [{ agent: true }, { shell: true }, {}]) {
  test(`launch refreshes polluted cache for ${JSON.stringify(program)}`, async () => {
    const f = fixture(program, '/polluted');
    const desk = load('mttnb-desk', f.bindings, ['startDesk', 'folderOf']);
    const place = { space: f.space, tab: f.space.tabs[0] };
    await desk.startDesk(place, { installed: true, key: 'test', name: 'Test', run: ['test-agent'] });
    const run = f.calls.find(([command, args]) => command === 'hc' && args[0] === 'run')[1];
    assert.equal(run[run.indexOf('--cwd') + 1], '/project');
    assert.equal(desk.folderOf(place), '/project');
  });
}

test('tabs without a resolved terminal use their own space folder', () => {
  const f = fixture();
  f.state['mttnb-spaces.places'] = { space: JSON.stringify([null, '/other-tab']) };
  f.state['mttnb-spaces.shells'] = { pane: '/first-tab' };
  const desk = load('mttnb-desk', f.bindings, ['folderOf']);
  assert.equal(desk.folderOf({ space: f.space, tab: f.space.tabs[1] }), '/project');
  assert.equal(desk.folderOf({ space: f.space, tab: f.space.tabs[0] }), '/first-tab');
});

const testAgent = { installed: true, key: 'test', name: 'Test', run: ['test-agent'] };

function remoteFixture() {
  const f = fixture();
  f.space.machine = 'remote';
  f.space.id = 'remote/space';
  f.space.tabs = [{ id: 'remote/tab' }, { id: 'remote/other' }];
  f.ps[0] = { pane: 'remote/pane', terminal: 'remote/t1', tab: 'remote/tab', cwd: '/foreground' };
  const local = { id: 'space', machine: null, tabs: [{ id: 'tab' }, { id: 'other' }] };
  const spaces = [local, f.space];
  const machines = [{ name: null, layout: 'ready' }, { name: 'remote', layout: 'ready' }];
  const term = (address, space, tab) => ({ address, state: 'live', labels: { 'mttnb.role': 'desk', 'mttnb.space': space, 'mttnb.tab': tab } });
  const terminals = [term('desk', 'space', 'tab'), term('remote/t7', 'space', 'tab'),
    term('remote/t8', 'remote/space', 'remote/tab'), term('remote/t9', 'space'),
    term('remote/t10', 'space', 'another/tab'), term('remote/t11', 'unknown'), term('remote/t12', 'space', 'unknown')];
  let focus = { space: 'space', tab: 'tab' };
  const stack = { id: 'desk-stack', active: 'picker', children: [{ id: 'picker' }] };
  Object.assign(f.bindings, {
    spaces: () => spaces, machines: () => machines, terminals: () => terminals,
    focused: () => focus, layout: () => stack,
    appHome: () => '/app-home', readTextFile: async () => JSON.stringify(stack), console,
    run: (command, args) => f.calls.push([command, args]),
  });
  const mod = load('mttnb-desk', f.bindings, ['MttnbDesk', 'startDesk', 'desksOf', 'placeOfTerminal']);
  const view = Object.assign(Object.create(mod.MttnbDesk.prototype), { lastDesk: new Map(), recent: new Map() });
  return { ...f, ...mod, view, spaces, machines, terminals, stack, setFocus: value => { focus = value; }, place: { space: f.space, tab: f.space.tabs[0] } };
}

test('remote desk labels resolve on their own machine and the sidebar command selects and focuses there', async () => {
  const f = remoteFixture();
  assert.equal(f.placeOfTerminal('remote/t7').tab.id, 'remote/tab');
  assert.equal(f.placeOfTerminal('remote/t8').tab.id, 'remote/tab');
  assert.equal(f.placeOfTerminal('remote/t9').tab.id, 'remote/tab');
  assert.equal(f.placeOfTerminal('remote/t10'), null);
  assert.equal(f.desksOf('tab').length, 1);
  assert.equal(f.desksOf('remote/tab').length, 3);
  await f.view.command('agent:remote/t7');
  assert.deepEqual(f.calls.map(([cmd, args]) => [cmd, args.id]), [['space.select', 'remote/space'], ['tab.select', 'remote/tab']]);
  assert.equal(f.state['mttnb.desk.focus'], 'remote/t7');
  f.stack.active = 'desk-remote/t7';
  f.stack.children.push({ id: f.stack.active, content: { terminal: 'remote/t7' } });
  f.setFocus({ space: 'remote/space', tab: 'remote/tab' });
  f.view.sync(f.place);
  assert.equal(f.calls.at(-1)[0], 'pane.focus');
  assert.equal(f.calls.at(-1)[1].terminal, 'remote/t7');
});

test('remote orphans are ended only when their own layout is ready and their tab or space was seen', () => {
  const f = remoteFixture();
  const ready = f.machines[1];
  f.view.endOrphans();
  ready.layout = 'unavailable';
  f.spaces.pop();
  f.view.endOrphans();
  assert.deepEqual(f.calls, []);
  ready.layout = 'ready';
  f.view.endOrphans();
  assert.deepEqual(f.calls.map(([cmd, args]) => [cmd, args.terminal]),
    [['terminal.kill', 'remote/t7'], ['terminal.kill', 'remote/t8'], ['terminal.kill', 'remote/t9']]);
});

test('remote launch queries its root folder and shell, then starts on that machine with core-local labels', async () => {
  const f = remoteFixture();
  f.setRoot('/remote-project');
  await f.startDesk(f.place, testAgent);
  const [get, cwd, shell, launch] = f.calls;
  assert.deepEqual(Array.from(get[1]), ['get', 'remote/t1', '--json']);
  assert.equal(get[2], undefined);
  assert.equal(cwd[1].at(-1), '123');
  assert.equal(cwd[2].on, 'remote');
  assert.equal(shell[2].on, 'remote');
  const argv = launch[1];
  assert.equal(argv[argv.indexOf('--on') + 1], 'remote');
  assert.equal(argv[argv.indexOf('--cwd') + 1], '/remote-project');
  assert.ok(argv.includes('mttnb.space=space'));
  assert.ok(argv.includes('mttnb.tab=tab'));
  assert.ok(argv.includes('/bin/bash'));
  assert.equal(f.state['mttnb.desk.chosen']['remote/tab'], 'remote/desk');
});

test('remote launch without a folder uses the machine default and reports shell lookup failure', async () => {
  const f = remoteFixture();
  f.ps.length = 0;
  f.space.folder = '';
  await f.startDesk(f.place, testAgent);
  assert.equal(f.calls.at(-1)[1].includes('--cwd'), false);
  f.calls.length = 0;
  f.bindings.exec = async () => ({ code: 1, stdout: '', stderr: 'unknown remote shell' });
  const mod = load('mttnb-desk', f.bindings, ['startDesk']);
  await mod.startDesk(f.place, testAgent);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0][0], 'notify');
  assert.match(f.calls[0][1].body, /unknown remote shell/);
});

function spawnQueue() {
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  return { cx, async flush() { await Promise.all(pending.splice(0)); } };
}

test('layout rewrites retain offline remote blocks and restore a dropped block after reconnect', async () => {
  const f = remoteFixture();
  const q = spawnQueue();
  const address = 'remote/t7';
  f.view.added = new Set([address]);
  f.stack.children.push({ id: `desk-${address}`, content: { terminal: address } });
  const remote = f.terminals.splice(1);
  f.machines[1].layout = 'unavailable';
  f.view.sync({ space: f.spaces[0], tab: f.spaces[0].tabs[0] }, q.cx);
  await q.flush();
  assert.equal(f.calls.at(-1)[0], 'layout.set');
  assert.ok(f.calls.at(-1)[1].layout.children.some(c => c.content?.terminal === address));

  f.stack.children.pop();
  f.terminals.push(...remote);
  f.machines[1].layout = 'ready';
  f.setFocus({ space: 'remote/space', tab: 'remote/tab' });
  f.view.sync(f.place, q.cx);
  await q.flush();
  assert.equal(f.calls.at(-1)[0], 'layout.set');
  const stack = f.calls.at(-1)[1].layout;
  assert.equal(stack.active, `desk-${address}`);
  assert.ok(stack.children.some(c => c.content?.terminal === address));
});

function pickerHarness(f, requests, actions) {
  const element = () => {
    let id;
    const el = new Proxy({}, { get: (_target, key) => (...args) => {
      if (key === 'id') id = args[0];
      if (key === 'when' && args[0]) args[1](el);
      if (key === 'on_key_down' || key === 'on_click') actions.set(`${id}/${key}`, args[0]);
      return el;
    } });
    return el;
  };
  const { MttnbDesk } = load('mttnb-desk', {
    ...f.bindings, div: element, svg: element, h_flex: element, v_flex: element,
    theme: () => ({}), window: () => ({}),
    knownAgents: ({ on }) => new Promise(resolve => requests.push({ on, resolve })),
  }, ['MttnbDesk']);
  return Object.assign(Object.create(MttnbDesk.prototype), { agents: null });
}

test('picker availability follows the selected machine and stale hotkeys or replies cannot start an agent', async () => {
  const f = remoteFixture();
  const requests = [];
  const actions = new Map();
  const q = spawnQueue();
  const picker = pickerHarness(f, requests, actions);
  picker.renderPicker(q.cx);
  requests[0].resolve([testAgent]);
  await q.flush();
  picker.renderPicker(q.cx);
  const localHotkey = actions.get('picker/on_key_down');
  const key = { key: '1', modifiers: {} };
  picker.loadAgents(q.cx);
  f.setFocus({ space: 'remote/space', tab: 'remote/tab' });
  localHotkey(key, q.cx);
  assert.deepEqual(f.calls, []);
  picker.renderPicker(q.cx);
  assert.deepEqual(requests.map(({ on }) => on), [null, null, 'remote']);
  requests[1].resolve([testAgent]);
  await setImmediate();
  assert.equal(picker.agents, null);
  picker.renderPicker(q.cx);
  actions.get('picker/on_key_down')(key, q.cx);
  assert.deepEqual(f.calls, []);
  requests[2].resolve([{ ...testAgent, key: 'remote-agent', run: ['remote-agent'] }]);
  await q.flush();
  picker.renderPicker(q.cx);
  actions.get('agent-remote-agent/on_click')({}, q.cx);
  await q.flush();
  const [command, args] = f.calls.at(-1);
  assert.equal(command, 'hc');
  assert.equal(args[args.indexOf('--on') + 1], 'remote');
  assert.equal(args.at(-1), 'remote-agent');
});

function spacesFixture(f) {
  const mod = load('mttnb-spaces', { ...f.bindings, machines: () => [], terminals: () => f.terminals ?? [], window: () => ({ active: false }), console }, ['Spaces', 'folder', 'CWD_OF']);
  const view = Object.assign(Object.create(mod.Spaces.prototype), {
    asked: new Map(), git: {}, at: {}, shells: {}, busy: {}, ready: {},
  });
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  return { ...mod, view, async poll() {
    view.askShells([f.space], f.ps, cx);
    await Promise.all(pending.splice(0));
    view.due(Date.now(), [f.space], f.ps);
  } };
}

test('spaces query cold child shells and agents, then follow normal shell cd', async () => {
  for (const program of [{ shell: true }, { agent: true }]) {
    const f = fixture(program);
    const s = spacesFixture(f);
    await s.poll();
    assert.equal(f.state['mttnb-spaces.shells'].pane, '/project');
    f.ps[0] = { ...f.ps[0], cwd: '/next', program: { shell: true } };
    f.setRoot('/next');
    await s.poll();
    assert.equal(f.state['mttnb-spaces.shells'].pane, '/next');
    f.ps[0] = { ...f.ps[0], cwd: '/foreground', program: { shell: true, name: 'child-shell' } };
    await s.poll();
    assert.equal(f.state['mttnb-spaces.shells'].pane, '/next');
    assert.equal(JSON.parse(f.state['mttnb-spaces.places'].space)[1], '/next');
  }
});

test('root cwd read errors prevent launching an agent and remain visible', async () => {
  const f = fixture();
  const original = f.bindings.exec;
  f.bindings.exec = async (command, args) => command === 'sh' ? { code: 1, stdout: '', stderr: 'cwd read denied' } : original(command, args);
  const desk = load('mttnb-desk', f.bindings, ['startDesk']);
  await desk.startDesk({ space: f.space, tab: f.space.tabs[0] }, { installed: true, key: 'test', name: 'Test', run: ['test-agent'] });
  assert.equal(f.calls.some(([command, args]) => command === 'hc' && args[0] === 'run'), false);
  assert.match(f.calls.find(([command]) => command === 'notify')[1].body, /cwd read denied/);
});

test('header shows the same root folder used by launch', async () => {
  const f = fixture();
  const values = [];
  const element = new Proxy({}, { get: (_target, key) => (...args) => {
    if (key === 'when') { if (args[0]) args[1](element); }
    if (key === 'child' && typeof args[0] === 'string') values.push(args[0]);
    return element;
  } });
  const desk = load('mttnb-desk', { ...f.bindings, div: () => element, svg: () => element, h_flex: () => element,
    theme: () => ({}), focused: () => ({ space: 'space', tab: 'tab' }),
  }, ['startDesk', 'MttnbDesk']);
  await desk.startDesk({ space: f.space, tab: f.space.tabs[0] }, { installed: true, key: 'test', name: 'Test', run: ['test-agent'] });
  const header = Object.assign(Object.create(desk.MttnbDesk.prototype), { sync: () => ({ desks: [], desk: null }) });
  header.renderHeader({});
  assert.ok(values.includes('/project'));
  assert.ok(!values.includes('/foreground'));
});

test('late sidebar reads cannot overwrite a newer desk root read', async () => {
  const f = fixture();
  let resolve;
  let deferred = false;
  const original = f.bindings.exec;
  f.bindings.exec = async (...args) => deferred && args[0] === 'sh' ? new Promise(done => { resolve = done; }) : original(...args);
  const s = spacesFixture(f);
  await s.poll();
  deferred = true;
  f.ps[0] = { ...f.ps[0], cwd: '/changed' };
  const pending = s.poll();
  await setImmediate();
  f.state['mttnb-spaces.shells'] = { pane: '/newer-root' };
  resolve({ code: 0, stdout: '/older-root' });
  await pending;
  assert.equal(f.state['mttnb-spaces.shells'].pane, '/newer-root');
  await s.poll();
  assert.equal(f.state['mttnb-spaces.shells'].pane, '/newer-root');
});

test('a result from an older foreground signature cannot overwrite the current one', async () => {
  const f = fixture();
  const waiting = [];
  const original = f.bindings.exec;
  f.bindings.exec = async (...args) => args[0] === 'sh' ? new Promise(resolve => waiting.push(resolve)) : original(...args);
  const s = spacesFixture(f);
  const first = s.poll();
  await setImmediate();
  f.ps[0] = { ...f.ps[0], cwd: '/changed' };
  const second = s.poll();
  await setImmediate();
  waiting[1]({ code: 0, stdout: '/current-root' });
  await second;
  waiting[0]({ code: 0, stdout: '/obsolete-root' });
  await first;
  assert.equal(f.state['mttnb-spaces.shells'].pane, '/current-root');
});

test('spaces report lookup failure once per observed state without retrying', async () => {
  const f = fixture();
  let reads = 0;
  f.bindings.hc = async () => { reads++; throw new Error('offline'); };
  const s = spacesFixture(f);
  await s.poll();
  await s.poll();
  assert.equal(reads, 1);
});

test('a saved root folder dropped by the sidebar\'s own rewrite does not leave the terminal unresolved', async () => {
  const f = fixture({ shell: true }, '/saved');
  f.ps.push({ pane: 'pane2', terminal: 't2', tab: 'other', program: { shell: true }, cwd: '/elsewhere' });
  f.setRoot('/other-root'); // pane2's; pane's own read is held back below
  const waiting = [];
  const original = f.bindings.exec;
  f.bindings.exec = async (...args) => args[0] === 'sh' && !waiting.length ? new Promise(resolve => waiting.push(resolve)) : original(...args);
  const s = spacesFixture(f);
  const pending = [];
  const cx = { spawn: task => pending.push(task(cx)), notify() {} };
  s.view.askShells([f.space], f.ps, cx);
  for (let i = 0; i < 5; i++) await setImmediate();
  s.view.due(Date.now(), [f.space], f.ps); // writes shells with pane2 only: the saved entry for pane is gone
  assert.equal(f.state['mttnb-spaces.shells'].pane, undefined);
  waiting[0]({ code: 0, stdout: '/cd-here' });
  await Promise.all(pending);
  s.view.due(Date.now(), [f.space], f.ps);
  assert.equal(JSON.parse(f.state['mttnb-spaces.places'].space)[1], '/cd-here');
});

test('a Coding column agent finishing its turn reads its space\'s git again', async () => {
  const f = fixture();
  const desk = { address: 'd1', state: 'live', status: 'working', labels: { 'mttnb.role': 'desk', 'mttnb.space': 'space', 'mttnb.tab': 'tab' } };
  f.terminals = [desk];
  const s = spacesFixture(f);
  await s.poll();
  const key = JSON.stringify([null, '/project']);
  s.view.git[key] = { repo: JSON.stringify([null, '/project/.git']) };
  assert.equal(s.view.due(Date.now(), [f.space], f.ps).has(key), false);
  desk.status = 'idle';
  assert.equal(s.view.due(Date.now(), [f.space], f.ps).has(key), true);
  assert.equal(s.view.due(Date.now(), [f.space], f.ps).has(key), false);
});
