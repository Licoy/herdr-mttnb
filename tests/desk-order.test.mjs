import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const code = readFileSync(new URL('../mods/mttnb-desk/main.js', import.meta.url), 'utf8')
  .replace(/^import[\s\S]*?from "[^"]+";\n/gm, '')
  .replace(/export default class /g, 'class ');

// An element that records its calls; handlers are kept by name.
function element() {
  const data = { nodes: [], attrs: {} };
  const node = new Proxy(data, { get: (target, key) => key in target ? target[key] : (...args) => {
    if (key === 'when') { if (args[0]) args[1](node); }
    else if (key === 'child') data.nodes.push(args[0]);
    else if (key === 'children') data.nodes.push(...args[0]);
    else data.attrs[key] = args;
    return node;
  } });
  return node;
}
const flatten = (n) => typeof n === 'string' ? [n] : [n, ...n.nodes.flatMap(flatten)];
const byId = (root, id) => flatten(root).find((n) => n.attrs?.id?.[0] === id);

function fixture() {
  const space = { id: 'space', tabs: [{ id: 'tab', active: true }] };
  const desk = (address, name) => ({ address, state: 'live', program: { name }, labels: { 'mttnb.role': 'desk', 'mttnb.space': 'space', 'mttnb.tab': 'tab' } });
  const all = [desk('a', 'Claude Code'), desk('b', 'Antigravity'), desk('c', 'Claude Code')];
  const state = {};
  const ran = [];
  const ctx = {
    View: class {}, div: element, h_flex: element, v_flex: element, svg: element, image: element,
    terminals: () => all, spaces: () => [space], focused: () => ({ space: 'space', tab: 'tab' }),
    agents: () => [], panes: () => [], layout: () => null, theme: () => ({}), props: () => ({}),
    shared: (k) => state[k], setShared: (k, v) => { state[k] = v; },
    run: (...args) => ran.push(args), nextCommand: () => new Promise(() => {}),
    localStorage: { getItem: () => null }, machines: () => [], home: () => '/home',
  };
  const mod = vm.runInNewContext(`${code}\n;({ desksOf, moveDesk, MttnbDesk })`, ctx);
  return { mod, all, state, ran };
}

const order = (f) => f.mod.desksOf('tab').map((d) => d.address).join('');

test('desks keep start order until moved, and a move lands before or after its target', () => {
  const f = fixture();
  assert.equal(order(f), 'abc');
  f.mod.moveDesk('tab', 'a', 'c');
  assert.equal(order(f), 'bca');
  f.mod.moveDesk('tab', 'a', 'b');
  assert.equal(order(f), 'abc');
  f.mod.moveDesk('tab', 'c', 'b');
  assert.equal(order(f), 'acb');
});

test('new desks join at the end and ended desks leave the saved order', () => {
  const f = fixture();
  f.mod.moveDesk('tab', 'c', 'a');
  f.all.push({ ...f.all[0], address: 'd' });
  assert.equal(order(f), 'cabd');
  f.all.splice(1, 1); // b ends
  f.mod.moveDesk('tab', 'd', 'c');
  assert.deepEqual([...f.state['mttnb.desk.order'].tab], ['d', 'c', 'a']);
});

test('dragging a header tab onto another reorders without selecting or renaming', () => {
  const f = fixture();
  const view = new f.mod.MttnbDesk();
  view.init({}, { timer: { every() {} }, spawn() {} });
  const cx = { notify() {} };
  const header = () => view.renderHeader(cx);
  let h = header();
  const tabs = byId(h, 'desk-tabs');
  const inside = { local_position: { x: 10, y: 10 }, bounds: { width: 300, height: 30 } };
  byId(h, 'desk-tab-a').attrs.on_mouse_down[1]({ position: { x: 10, y: 0 } }, cx);
  tabs.attrs.on_window_mouse_move[0]({ ...inside, position: { x: 200, y: 0 } }, cx);
  byId(h, 'desk-tab-c').attrs.on_mouse_move[0]({}, cx);
  h = header();
  assert.equal(byId(h, 'desk-tab-a').attrs.opacity[0], 0.5);
  assert.ok(byId(h, 'desk-tab-c').nodes.some((n) => n.attrs?.absolute));
  tabs.attrs.on_window_mouse_up[1]({}, cx);
  byId(h, 'desk-tab-a').attrs.on_click[0]();
  assert.equal(order(f), 'bca');
  assert.deepEqual(f.ran, []);
  const names = flatten(header()).filter((n) => typeof n === 'string' && n.length > 1);
  assert.deepEqual(names.slice(0, 3), ['Antigravity', 'Claude Code 2', 'Claude Code']);
});

test('a press without moving is a click, and a release outside the tabs moves nothing', () => {
  const f = fixture();
  const view = new f.mod.MttnbDesk();
  view.init({}, { timer: { every() {} }, spawn() {} });
  const cx = { notify() {} };
  const h = view.renderHeader(cx);
  const tabs = byId(h, 'desk-tabs');
  byId(h, 'desk-tab-b').attrs.on_mouse_down[1]({ position: { x: 100, y: 0 } }, cx);
  tabs.attrs.on_window_mouse_up[1]({}, cx);
  byId(h, 'desk-tab-b').attrs.on_click[0]();
  assert.equal(f.state['mttnb.desk.chosen'].tab, 'b');

  byId(h, 'desk-tab-a').attrs.on_mouse_down[1]({ position: { x: 10, y: 0 } }, cx);
  byId(h, 'desk-tab-c').attrs.on_mouse_move[0]({}, cx);
  tabs.attrs.on_window_mouse_move[0]({ local_position: { x: 10, y: 80 }, bounds: { width: 300, height: 30 }, position: { x: 200, y: 80 } }, cx);
  tabs.attrs.on_window_mouse_up[1]({}, cx);
  assert.equal(order(f), 'abc');
});
