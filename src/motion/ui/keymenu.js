// The keyframe menu (right-click a keyframe, and 애니메이션 ▸ 키프레임 보간 / 키프레임 도우미).

import { M } from '../core.js';
import * as K from '../keys.js';
import { mod } from './keynames.js';

/** Menu items acting on the selected keyframes. */
export function keyframeMenu() {
  const list = () => K.resolveKeys();
  const none = !K.resolveKeys().length;
  const spatial = list().some((r) => r.def?.spatial);
  const run = (label, fn) => () => M.edit(label, () => fn(list()));
  return [
    { label: '키프레임 보간', disabled: none, submenu: [
      { group: '시간 보간' },
      { label: '선형', action: run('키프레임 보간: 선형', (l) => K.setInterpolation(l, 'linear')) },
      { label: '베지어', action: run('키프레임 보간: 베지어', (l) => K.setInterpolation(l, 'bezier')) },
      { label: '자동 베지어', action: run('키프레임 보간: 자동 베지어', (l) => K.setInterpolation(l, 'auto')) },
      { label: '정지', action: run('키프레임 보간: 정지', (l) => K.setInterpolation(l, 'hold')) },
      ...(spatial ? [{ group: '공간 보간 (위치 경로)' },
        { label: '자동 베지어 (곡선)', action: run('공간 보간: 자동 베지어', (l) => K.setSpatial(l, 'auto')) },
        { label: '선형 (직선)', action: run('공간 보간: 선형', (l) => K.setSpatial(l, 'linear')) }] : []),
      '-',
      { label: '키프레임 보간 대화 상자…', key: `${mod}Alt+K`, action: () => M.dialogs.interpolation() },
    ] },
    { label: '정지 키프레임 전환', key: `${mod}Alt+H`, disabled: none, action: run('정지 키프레임 전환', K.toggleHold) },
    { label: '키프레임 속도…', key: `${mod}Shift+K`, disabled: none, action: () => M.dialogs.keyVelocity() },
    { label: '키프레임 도우미', disabled: none, submenu: [
      { label: '천천히 들어오고 나가기', key: 'F9', action: run('천천히 들어오고 나가기', (l) => K.easeKeys(l, 'both')) },
      { label: '천천히 들어오기', key: 'Shift+F9', action: run('천천히 들어오기', (l) => K.easeKeys(l, 'in')) },
      { label: '천천히 나가기', key: `${mod}Shift+F9`, action: run('천천히 나가기', (l) => K.easeKeys(l, 'out')) },
    ] },
    '-',
    { label: '키프레임 삭제', key: 'Delete', disabled: none, action: () => M.edit('키프레임 삭제', () => K.deleteSelectedKeys()) },
  ];
}
