// The status bar's branch popup (this mod opened with props.view "branches" { space }):
// the branches of the repo where the space is now (as the sidebar sees it), local ones
// first, newest commit first, then remote ones with no local branch of that name. Type
// to filter, ↑/↓ and Enter or a click switch to one (a remote one gets a local branch
// tracking it), Esc closes. A switch that fails (local changes in the way, checked out
// in another worktree) says why in a toast and changes nothing.

import { div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input } from "gpui-base";
import { props, closeOverlay, openOverlay, theme, spaces, panes, exec, shared, notify } from "herdr";

const close = () => closeOverlay(props()?.overlay);
const chrome = (name) => `mods/workspace-chrome/${name}.svg`;

export function openBranches(space) {
  openOverlay({ mod: "mttnb-status", kind: "popup", width: 300, height: 380, props: { view: "branches", space } });
}

// Where the space is now: where the sidebar looked (its shell's folder), else its first
// terminal's folder, else where it was made.
function place(s) {
  const seen = (shared("mttnb-spaces.places") ?? {})[s.id];
  if (seen) return JSON.parse(seen)[1];
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

// for-each-ref lines (refname, short name, "*" when checked out) -> [{ name, remote, current }].
export function parseBranches(stdout) {
  const local = [], remote = [];
  for (const line of stdout.split("\n")) {
    if (!line) continue;
    const [ref, name, head] = line.split("\t");
    if (ref.startsWith("refs/heads/")) local.push({ name, remote: false, current: head === "*" });
    else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) remote.push({ name, remote: true, current: false });
  }
  const mine = new Set(local.map((b) => b.name));
  return [...local, ...remote.filter((b) => !mine.has(b.name.slice(b.name.indexOf("/") + 1)))];
}

export class Branches {
  constructor(cx) {
    this.space = spaces().find((s) => s.id === props()?.space) ?? null;
    this.folder = this.space && place(this.space);
    this.on = this.space?.machine ?? null;
    this.list = null; // null: still reading
    this.error = null;
    this.at = 0;
    this.busy = false;
    this.filter = InputState.new({ placeholder: "Filter branches" });
    this.filter.on("change", (_e, cx) => { this.at = 0; cx.notify(); });
    this.filter.on("submit", (_e, cx) => this.choose(this.at, cx));
    this.filter.focus();
    cx.timer.after(600, () => this.filter.focus());
    cx.spawn(async (cx) => {
      try {
        if (!this.folder) throw new Error("This space has no folder.");
        const r = await exec("git", ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(refname:short)%09%(HEAD)", "refs/heads", "refs/remotes"], { cwd: this.folder, on: this.on });
        if (r.code !== 0) throw new Error(/not a git repository/i.test(r.stderr) ? "Not a git repository." : r.stderr.trim());
        this.list = parseBranches(r.stdout);
      } catch (e) {
        this.error = String(e?.message ?? e);
      }
      cx.notify();
    });
  }

  shown() {
    const q = this.filter.value().trim().toLowerCase();
    return (this.list ?? []).filter((b) => b.name.toLowerCase().includes(q));
  }

  choose(i, cx) {
    const b = this.shown()[i];
    if (!b || this.busy) return;
    if (b.current) return close();
    this.busy = true;
    cx.notify();
    cx.spawn(async () => {
      // No prompt can be answered here: asking for a password fails instead of waiting.
      const args = b.remote ? ["switch", "--track", b.name] : ["switch", b.name];
      let r;
      try { r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "git", ...args], { cwd: this.folder, on: this.on }); }
      catch (e) { r = { code: -1, stdout: "", stderr: String(e?.message ?? e) }; }
      const said = (r.stderr || r.stdout).trim().split("\n").filter(Boolean);
      notify(r.code === 0
        ? { title: `Switched to ${b.remote ? b.name.slice(b.name.indexOf("/") + 1) : b.name}`, level: "success", timeout: 3000 }
        : { title: `Couldn't switch to ${b.name}`, body: said.slice(-4).join("\n"), level: "error" });
      close();
    });
  }

  render(cx) {
    const t = theme();
    const list = this.shown();
    if (this.at >= list.length) this.at = Math.max(0, list.length - 1);
    const note = (text, color) => div().px(10).py(10).text_size(12).text_color(color).child(text);
    const row = (b, i) => h_flex().id(`branch-${i}`).h(30).flex_none().px(8).gap(8).rounded(7).items_center()
      .text_color(b.current ? t.foreground : t.muted)
      .when(i === this.at, (el) => el.bg(t.selected))
      .hover((s) => s.bg(t.hover))
      .cursor_pointer()
      .on_click((_e, cx) => this.choose(i, cx))
      .child(svg(chrome(b.current ? "check" : b.remote ? "server" : "branch")).size(13).flex_none()
        .text_color(b.current ? t.accent : t.dim))
      .child(div().flex_1().min_w(0).truncate().when(b.current, (el) => el.font_medium()).child(b.name));
    const firstRemote = list.findIndex((b) => b.remote);
    const rows = list.flatMap((b, i) => i === firstRemote
      ? [div().mx(8).mt(6).mb(3).text_size(10.5).text_color(t.dim).child("Remote"), row(b, i)]
      : [row(b, i)]);
    return v_flex().id("mttnb-branches").size_full().min_h(0).p(5).gap(4).bg(t.popover).text_size(12.5)
      .on_key_down((e, cx) => {
        if (e.key === "down" && list.length) this.at = (this.at + 1) % list.length;
        else if (e.key === "up" && list.length) this.at = (this.at + list.length - 1) % list.length;
        else if (e.key === "escape") close();
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(Input.new(this.filter).h(30).flex_none().px(8).rounded(7).border_1().border_color(t.input).bg(t.background)
        .text_size(12.5).text_color(t.foreground))
      .child(this.error ? note(this.error, t.blocked)
        : this.list === null ? note("Reading branches…", t.dim)
        : this.busy ? note("Switching…", t.dim)
        : !list.length ? note("No branch matches.", t.dim)
        : v_flex().id("branch-list").flex_1().min_h(0).overflow_y_scroll().children(rows));
  }
}
