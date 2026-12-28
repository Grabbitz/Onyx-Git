import { View, div, svg, image } from "gpui-kit";
import { h_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, terminals, focused, run, openOverlay, theme, window, layout, settings, nextCommand, shared } from "herdr";
import { namer } from "./name.js";
import { tabWarning } from "./quota.js";

// With the focus list showing (t3-focus), an agent settled there isn't news: its done is left out.
// One that works or gets stuck is unsettled there, so only done needs leaving out.
function awake() {
  if (find(layout(), "sidebar-lists")?.active !== "focus") return agents();
  const put = new Set(terminals().filter((k) => k.labels?.settled).map((k) => k.address));
  return agents().filter((a) => !put.has(a.address));
}

// "Needs you", drawn as the agents list and pane headers draw it.
const blockedMark = (t) => div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(11).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
const mark = (t, s) => s === "working" ? svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)
  : s === "blocked" ? blockedMark(t)
  : div().size(7).flex_none().rounded_full().bg(t.done);

// The work stack switches between the active tab, the focused agent and the Git pages.
const agentView = () => find(layout(), "view")?.active === "agent";
const prsView = () => find(layout(), "view")?.active === "prs";
const worktreeView = () => find(layout(), "view")?.active === "worktrees";
const pageView = () => prsView() || worktreeView();
const switchWorktrees = () => {
  if (find(layout(), "worktrees")) run("layout.select", { stack: "view", child: worktreeView() ? "main" : "worktrees" });
};
const switchView = () => run("layout.select", { stack: "view", child: agentView() ? "main" : "agent" });

// How long a tab's agent has been working: 42s, 3:07, 1:02:09 (from tabs-timer).
function elapsed(since) {
  const s = Math.max(0, Math.floor((Date.now() - since) / 1000));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, pad = n => String(n).padStart(2, "0");
  return h ? `${h}:${pad(m)}:${pad(s % 60)}` : m ? `${m}:${pad(s % 60)}` : `${s}s`;
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.scroll = ScrollHandle.new();
    // Redraw once a second, only while a shown tab's agent is working.
    cx.timer.every(1000, (cx) => {
      if (spaces().find(p => p.active)?.tabs.some(c => c.working_since)) cx.notify();
    });
    // `onyx-tabs.view` (cmd-shift-a in keys.json) switches between the tabs and the agent view.
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await nextCommand();
        if (command === "view" && find(layout(), "view")) switchView();
        else if (command === "worktrees") switchWorktrees();
        cx.notify();
      }
    });
  }

  // With the sidebar hidden, its toggle also says how the agents are doing, with the sidebar's own marks.
  // Idle agents aren't counted: nothing to look at.
  sidebarToggle(t, stop) {
    const list = awake();
    const counts = ["blocked", "working", "done"].map(s => [s, list.filter(a => a.status === s).length]).filter(([, n]) => n > 0);
    const words = { blocked: "need you", working: "working", done: "done" };
    const summary = counts.map(([s, n]) => `${n} ${words[s]}`).join(" · ");
    return h_flex().id("sidebar-toggle").h(26).px(6).gap(8).flex_none().items_center().rounded(6)
      .text_size(12).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .role("button").accessibility_label(summary ? `Show sidebar, ${summary}` : "Show sidebar")
      .on_mouse_down("left", stop).on_click(() => run("layout.toggle", { id: "sidebar" }))
      .child(svg("mods/workspace-chrome/sidebar.svg").size(14).flex_none())
      .children(counts.map(([s, n]) => h_flex().id(`agents-${s}`).gap(4).items_center().child(mark(t, s)).child(div().text_color(t.muted).child(String(n)))));
  }

  // In the agent view tabs mean nothing: the bar names the agent shown instead.
  agentBar(t, title, live) {
    const shown = focused()?.agent;
    const a = agents().find(x => x.address === shown);
    if (!a) return div().id("agent-bar").flex_1().px(8).text_size(13).text_color(t.dim).child("No agent");
    const p = a.program;
    const news = a.status !== "done" || live.some(x => x.address === a.address);
    const quota = tabWarning(shared("onyx-quota.alerts"), [a]);
    const quotaTone = { warn: t.ansi3, crit: t.blocked, out: t.ansi1 };
    return h_flex().id("agent-bar").flex_1().min_w(0).h(28).px(8).gap(8).items_center().text_size(13)
      .when(Boolean(p?.icon), el => el.child(p.tint ? svg(p.icon).size(14).text_color(t.muted) : image(p.icon).size(14)))
      .child(div().flex_none().max_w(320).truncate().text_color(t.foreground).child(title(a)))
      .when(Boolean(quota), el => el.child(div().id("agent-quota").size(14).flex_none().flex().items_center().justify_center()
        .tooltip(quota.text).accessibility_label(quota.text).child(div().size(6).rounded_full().bg(quotaTone[quota.level]))))
      .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(a.space_name ?? ""))
      .when(["working", "blocked", "done"].includes(a.status) && news, el => el.child(mark(t, a.status)));
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const live = awake();
    // With many tabs, keep the active one in view.
    const active = shown.findIndex(c => c.active);
    if (shown[active]?.id !== this.selected) { this.selected = shown[active]?.id; if (active >= 0) this.scroll.scroll_to_item(active); }
    const ps = panes(), title = namer();
    // Quota warnings (onyx-quota): amber from 80 % used, stronger from 95 %, red once used up.
    const quotaAlerts = shared("onyx-quota.alerts"), everyAgent = quotaAlerts ? agents() : [];
    const quotaTone = { warn: t.ansi3, crit: t.blocked, out: t.ansi1 };
    // The agent view keeps the keyboard on its agent, so a split or new tab would land unseen.
    // A new shell or mod pane in this space brings the tabs back, focused; a new agent's (often an agent
    // spawning one) doesn't take the view, the lists show it. Focus moved by keys follows the same split.
    const f = focused();
    const fresh = this.known ? ps.filter(p => !this.known.has(p.pane)) : [];
    this.known = new Set(ps.map(p => p.pane));
    const isAgent = (p) => p.status != null || Boolean(p.program?.agent);
    const here = new Set(spaces().find(s => s.id === f?.space)?.tabs.map(c => c.id) ?? []);
    const moved = f?.pane && this.lastPane && f.pane !== this.lastPane ? ps.find(p => p.pane === f.pane) : null;
    if (f?.pane) this.lastPane = f.pane;
    // A new tab, shell or mod pane in this space would land behind a page: show it.
    if (pageView() && fresh.some(p => here.has(p.tab) && !isAgent(p))) run("layout.select", { stack: "view", child: "main" });
    if (agentView()) {
      const plain = fresh.find(p => here.has(p.tab) && !isAgent(p)) ?? (moved && !isAgent(moved) ? moved : null);
      if (plain) {
        run("layout.select", { stack: "view", child: "main" });
        run("pane.focus", { pane: plain.pane });
      } else if (moved && f.agent !== moved.terminal) run("agent.focus", { terminal: moved.terminal });
    }
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      // A tab nobody named reads as its lead pane: the agent in it, else the focused one.
      const mine = ps.filter(p => p.tab === c.id);
      const lead = mine.find(p => p.status != null) ?? mine.find(p => p.focused) ?? mine[0];
      const program = lead?.program;
      const name = c.named ? c.name : lead ? title(lead) : "Terminal";
      const quota = quotaAlerts ? tabWarning(quotaAlerts, everyAgent.filter(a => a.tab === c.id)) : null;
      return h_flex().id(`tab-${c.id}`).h(28).px(8).gap(8).rounded(6).items_center().flex_none().text_size(13)
        .bg(c.active ? t.selected : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .when(!c.active, el => el.hover(s => s.bg(t.hover)))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else { if (pageView()) run("layout.select", { stack: "view", child: "main" }); run("tab.select", { id: c.id }); }
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(Boolean(quota), el => el.child(div().id(`quota-${c.id}`).size(14).flex_none().flex().items_center().justify_center()
          .tooltip(quota.text).accessibility_label(quota.text)
          .child(div().size(6).rounded_full().bg(quotaTone[quota.level]))))
        .when(Boolean(c.working_since), el => el.child(div().flex_none().text_size(11.5).text_color(t.working).child(elapsed(c.working_since))))
        .when(c.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(c.status === "blocked", el => el.child(blockedMark(t)))
        .when(c.status === "done" && live.some(a => a.tab === c.id && a.status === "done"), el => el.child(div().size(7).flex_none().rounded_full().bg(t.done)))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(8, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 8;
    const panel = find(root, "panel"), body = find(root, "panel-body");
    // Toolbar: icon-only buttons, names in tooltips; groups split by a hairline.
    const tool = (id, label, icon, on, action, badge) => div().id(id).relative().size(26).flex_none().flex().items_center().justify_center().rounded(6)
      .bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.dim)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).on_mouse_down("left", stop)
      .role("button").accessibility_label(badge ? `${label}, ${badge} need review` : label)
      .tooltip(badge ? `${label} · ${badge} need review` : label).on_click(action)
      .child(svg(icon).size(15))
      .when(Boolean(badge), el => el.child(div().absolute().top(-3).right(-3).min_w(14).h(14).px(3).rounded(7)
        .bg(t.blocked + "26").border_1().border_color(t.blocked).flex().items_center().justify_center()
        .text_size(9).font_bold().text_color(t.blocked).child(String(badge > 9 ? "9+" : badge))));
    const sep = () => div().w(1).h(14).mx(4).flex_none().bg(t.border);
    const reviewBadge = Number(shared("onyx-prs.badge")?.review) || 0;
    const panelButton = (id, label, icon) => {
      const on = !panel.hidden && body?.active === id;
      return tool(`panel-${id}`, label, icon, on, () => {
        if (on) run("layout.hide", { id: "panel" });
        else { run("layout.select", { stack: "panel-body", child: id }); run("layout.show", { id: "panel" }); }
      });
    };
    return h_flex().size_full().min_w(0).px(8).pl(lightsPadding).gap(4).items_center().bg(t.chrome)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? (agentView() ? "agent.prev" : "tab.prev") : (agentView() ? "agent.next" : "tab.next")); })
      .when(Boolean(sidebar?.hidden), el => el.child(this.sidebarToggle(t, stop)))
      .child(agentView() ? this.agentBar(t, title, live)
        : h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(4).overflow_x_scroll().track_scroll(this.scroll).children(shown.map(item)))
      .when(Boolean(find(root, "view")), el => el.child(tool("view-toggle", agentView() ? "Show tabs" : "Show one agent",
        `mods/workspace-chrome/${agentView() ? "layers" : "square"}.svg`, false, switchView)))
      .child(tool("tab-new", "New", "mods/workspace-chrome/plus.svg", false, () => run("mod.open", { name: "t3-new-menu" })))
      // Side panels (the layout's "panel" column / "panel-body" stack).
      .when(Boolean(panel), el => el.child(sep())
        .child(panelButton("files", "Files", "mods/files/file.svg"))
        .child(panelButton("changes", "Changes", "mods/changes/changes.svg"))
        .child(tool("prs-open", "Pull requests", "mods/gh-prs/icons/pr.svg", prsView(), () => {
          // The page in the work area (onyx-prs), or herdr-github's popup if the layout predates it.
          if (!find(root, "prs")) return run("mod.open", { name: "gh-prs" });
          run("layout.select", { stack: "view", child: prsView() ? "main" : "prs" });
        }, reviewBadge > 0 ? reviewBadge : 0))
        .child(panelButton("issues", "Issues", "data/issues/icons/issue.svg")))
      .when(Boolean(find(root, "worktrees")), el => el.child(tool("worktrees-open", "Worktree Dashboard", "mods/onyx-tabs/worktrees.svg", worktreeView(), switchWorktrees)))
      .child(sep())
      // Insights opens as a tab: one per space, focused if already open.
      .child(tool("insights-open", "Insights", "mods/insights/insights.svg",
        ps.some(p => p.mod === "insights" && p.focused), () => {
          const open = ps.find(p => p.mod === "insights" && shown.some(c => c.id === p.tab));
          if (!open) return run("tab.new", { name: "Insights", mod: "insights" });
          if (pageView()) run("layout.select", { stack: "view", child: "main" });
          const zoomed = ps.find(p => p.tab === open.tab && p.zoomed);
          if (zoomed && zoomed.pane !== open.pane) run("pane.zoom", { pane: zoomed.pane });
          run("pane.focus", { pane: open.pane });
        }))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/onyx-tabs/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/onyx-tabs/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/onyx-tabs/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
