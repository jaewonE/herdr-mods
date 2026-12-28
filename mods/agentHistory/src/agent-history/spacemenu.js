// 검색 화면의 Space 선택 메뉴(팝업): 전체 Space와 열려 있는 이 Mac의 Space.
import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, theme, props, closeOverlay, setShared } from "herdr";

export default class SpaceMenu {
  init() {}

  pick(id) {
    setShared("history.request", { menu: true, spaceId: id, n: Date.now() });
    closeOverlay(props().overlay);
  }

  render() {
    const t = theme();
    const now = props()?.current ?? null;
    const row = (id, label) => h_flex().id(`hist-sp-${id ?? "all"}`).h(30).px(10).gap(8).items_center().rounded(7).text_size(11.5)
      .text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover)).on_click(() => this.pick(id))
      .child(div().w(12).flex_none().text_color(t.accent).child(id === now ? "✓" : ""))
      .child(div().flex_1().min_w(0).truncate().child(label));
    return v_flex().w_full().p(5).bg(t.popover)
      .child(row(null, "전체 Space"))
      .children(spaces().filter((s) => !s.machine).map((s) => row(s.id, s.name)));
  }
}
