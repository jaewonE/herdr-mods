// 우클릭 메뉴. 다른 mod의 menu.json을 읽어 그린다. 규격: MENU_API.md
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { appHome, closeOverlay, exec, notify, props, terminals, theme } from "herdr";
import * as fs from "fs/promises";
import { agentOf, commandFor, machineOf, parseManifest, parseResult, resolveItems } from "./core.js";

const modsDir = () => `${appHome()}/mods`;

async function loadItems() {
  const items = [];
  for (const mod of await fs.readdir(modsDir())) {
    if (mod.startsWith(".")) continue;
    const path = `${modsDir()}/${mod}/menu.json`;
    try {
      if (!(await fs.exists(path))) continue;
      const parsed = parseManifest(await fs.readFile(path, "utf8"), mod);
      for (const error of parsed.errors) console.log(`herdr-menu: ${error}`);
      items.push(...parsed.items);
    } catch (error) {
      console.log(`herdr-menu: ${path}: ${error.message ?? error}`);
    }
  }
  return items;
}

export default class HerdrMenu extends View {
  init(_props, cx) {
    this.items = null;
    this.pending = false;
    cx.spawn(async (cx) => {
      try {
        this.items = await loadItems();
      } catch (error) {
        console.log(`herdr-menu: ${error.message ?? error}`);
        this.items = [];
      }
      cx.notify();
    });
  }

  run(item, address, cx) {
    if (this.pending) return;
    this.pending = true;
    cx.notify();
    const overlay = props().overlay;
    const agent = agentOf(terminals().find((t) => t.address === address));
    cx.spawn(async (cx) => {
      let result;
      try {
        const [command, ...args] = commandFor(item, { address, agent, mod: `${modsDir()}/${item.mod}`, machine: machineOf(address) });
        result = parseResult(await exec(command, args, { timeout: 120000 }));
      } catch (error) {
        result = { ok: false, message: String(error.message ?? error) };
      }
      if (result.message) notify({ title: item.label, body: result.message, level: result.ok ? "info" : "warning" });
      if (result.ok && item.action.close) {
        closeOverlay(overlay);
        return;
      }
      this.pending = false;
      cx.notify();
    });
  }

  row(t, { item, disabled, reason, checked, detail }, address) {
    const off = disabled || this.pending;
    const entry = v_flex()
      .id(`mi-${item.mod}-${item.id}`)
      .px(8)
      .rounded(8)
      .text_color(off ? t.dim : t.foreground)
      .child(h_flex().h(26).gap(8).items_center()
        .child(div().flex_1().min_w(0).truncate().child(item.label))
        .when(checked, (el) => el.child(svg("mods/herdr-menu/check.svg").size(14).flex_none().text_color(off ? t.dim : t.foreground))))
      .when(Boolean(detail), (el) => el.child(div().pb(4).text_size(11).text_color(t.dim).child(detail)))
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover))
        .on_click((_event, cx) => this.run(item, address, cx)));
    return v_flex()
      .flex_none()
      .child(entry)
      .when(disabled && Boolean(reason), (el) => el.child(div().px(8).text_size(11).text_color(t.dim).child(reason)));
  }

  render() {
    const t = theme();
    const { context, target } = props() ?? {};
    const address = target?.address ?? "";
    const terminal = terminals().find((item) => item.address === address);
    const rows = this.items ? resolveItems(this.items, context, { address, terminal }) : null;
    // 높이를 주지 않고 여는 popup이라 내용 높이를 따른다. 사방 8px은 상자 밖에 그려지는 그림자 자리다.
    return v_flex().w_full().p(8).child(v_flex().w_full().p(4).gap(2).bg(t.popover).rounded(12).border_1().border_color(t.border).shadow_lg().text_size(13)
      .children((rows ?? []).map((row) => this.row(t, row, address)))
      .when(rows?.length === 0, (el) => el.child(div().px(8).h(26).text_color(t.dim).child("사용할 수 있는 항목 없음"))));
  }
}
