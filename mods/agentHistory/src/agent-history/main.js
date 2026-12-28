// History: 같은 mod 하나가 두 역할을 맡는다. 기본은 사이드바(Spaces 아래), props.role === "search"는 터미널 영역의 검색 탭.
import { View } from "gpui-kit";
import { props } from "herdr";
import Sidebar from "./sidebar.js";
import Search from "./search.js";
import SpaceMenu from "./spacemenu.js";
import AppMenu from "./appmenu.js";

export default class History extends View {
  init(p, cx) {
    const role = props()?.role;
    this.impl = role === "search" ? new Search() : role === "spaceMenu" ? new SpaceMenu() : role === "appMenu" ? new AppMenu() : new Sidebar();
    this.impl.init(p, cx);
  }

  render(cx) {
    return this.impl.render(cx);
  }

  async close(cx) {
    await this.impl.close?.(cx);
  }
}
