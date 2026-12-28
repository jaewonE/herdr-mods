// resume는 화면이 없다. 메뉴 항목(menu.json)과 bin/ 뿐이지만 Herdr는 mod에 main.js를 요구한다.
import { View, div } from "gpui-kit";

export default class Resume extends View {
  render() {
    return div();
  }
}
