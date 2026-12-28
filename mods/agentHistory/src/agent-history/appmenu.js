// 검색 화면의 앱 선택 메뉴(팝업): ChatGPT / Gemini / Claude 다중 선택. 누르면 바로 반영되고 메뉴는 열린 채로 있다.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { theme, props, setShared } from "herdr";
import { APPS, appIcon, appsFrom } from "./lib.js";

export default class AppMenu {
  init() {
    this.on = appsFrom(props()?.selected ?? null);
  }

  toggle(id, cx) {
    if (this.on.has(id)) this.on.delete(id);
    else this.on.add(id);
    setShared("history.request", { menu: true, apps: [...this.on], n: Date.now() });
    cx.notify();
  }

  render() {
    const t = theme();
    const row = (a) => {
      const on = this.on.has(a.id);
      return h_flex().id(`hist-app-${a.id}`).h(30).px(10).gap(8).items_center().rounded(7).text_size(11.5)
        .text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => this.toggle(a.id, cx))
        .child(div().size(13).rounded(3).flex_none().border_1().border_color(on ? t.accent : t.input).bg(on ? t.accent : t.background)
          .flex().items_center().justify_center().text_size(9).text_color(t.accent_foreground).child(on ? "✓" : ""))
        .child(appIcon(a.id, 14, t.foreground))
        .child(div().flex_1().min_w(0).truncate().child(a.label));
    };
    return v_flex().w_full().p(5).bg(t.popover).children(APPS.map(row));
  }
}
