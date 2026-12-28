import { openOverlay } from "herdr";

// 에이전트 행의 우클릭은 공용 메뉴(herdr-menu)를 연다. fork 항목은 menu.json에 있다.
export function agentContextMenu(row, address) {
  return row.on_mouse_down("right", (event, cx) => {
    cx.stop_propagation();
    openOverlay({
      // 그림자 여백(8px)만큼 당겨서 메뉴 상자의 왼쪽 위 모서리가 마우스 위치에 오게 한다.
      // 높이를 주지 않아 popup이 메뉴 내용 높이를 따른다.
      mod: "herdr-menu", kind: "popup", frame: "none", at: { x: event.position.x - 8, y: event.position.y - 8 }, width: 200,
      props: { context: "agent", target: { address } },
    });
  });
}
