// Text animators, shape extras, expressions and the graph editor: loads their modules and wires
// them into the interface (menus, shortcuts, timeline, composition panel).
//   ../expr.js       expression engine (evalHooks.expression)   ./exprui.js   expression rows
//   ../textanim.js   text animators and text presets
//   ../shapes2.js    다각형, 그레이디언트, 패스 트리밍, 리피터 … and the contents pipeline
//   ./graph.js       그래프 편집기 (Shift+F3)                 ./viewextra.js motion path, shape groups

import '../expr.js';
import { toast } from '../../ui/common.js';
import { animateMenu, TEXT_PRESETS, applyTextPreset } from '../textanim.js';
import '../shapes2.js';
import { installExpressionUI, expressionMenuItems, revealExpressions, currentProperty, toggleExpression } from './exprui.js';
import { installGraphEditor } from './graph.js';
import { installViewerExtras, installRoving } from './viewextra.js';
import { shortcutHooks } from './shortcuts.js';
import { SHORTCUTS } from './dialogs.js';
import { mod } from './keynames.js';

export function installTextShapesExpr(M, { viewer, timeline }) {
  installExpressionUI(timeline);
  const graph = installGraphEditor(timeline);
  installViewerExtras(viewer, timeline);
  installRoving();

  M.extendMenu('애니메이션', (items) => {
    const text = M.selectedLayers().filter((l) => l.type === 'text');
    return [
      ...items,
      '-',
      { label: '애니메이션 사전 설정', submenu: [{ label: '텍스트', submenu: TEXT_PRESETS.map((p) => ({ label: p.name, disabled: !text.length, action: () => applyTextPreset(p.id) })) }] },
      { label: '텍스트 애니메이트', disabled: !text.length, submenu: () => (text[0] ? animateMenu(text[0]) : []) },
      '-',
      ...expressionMenuItems(),
      '-',
      { label: '그래프 편집기', key: 'Shift+F3', checked: graph.on, disabled: !M.comp(), action: () => graph.toggle() },
    ];
  });

  // the shortcut list (도움말 ▸ 바로 가기 키)
  const keysGroup = SHORTCUTS.find(([g]) => g === '속성과 키프레임')?.[1];
  keysGroup?.push(['Alt+스톱워치 클릭  /  Alt+Shift+=', '표현식 추가 / 제거'], ['EE', '표현식이 있는 속성만 보기'], ['Shift+F3', '그래프 편집기'], [`${mod}Shift+K`, '키프레임 속도']);

  let lastE = 0;
  // first in the list: the second E of EE must win over the single E (effects) of compositing.js
  shortcutHooks.unshift((e, combo) => {
    switch (combo) {
      case 'Shift+F3':
        if (M.comp()) graph.toggle();
        return true;
      case 'Alt+Shift+Equal': {
        const cur = currentProperty();
        if (!cur) toast('속성 이름을 먼저 누르세요 (그 속성에 표현식을 추가합니다)');
        else toggleExpression(cur.layer, cur.path);
        return true;
      }
      case 'KeyE': {
        // EE: properties with expressions (a single E is left to the effects view)
        const now = performance.now();
        const twice = now - lastE < 400;
        lastE = twice ? 0 : now;
        if (twice) {
          revealExpressions();
          return true;
        }
        return false;
      }
      default:
        return false;
    }
  });
}
