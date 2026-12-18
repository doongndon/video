// The sample project shown the first time the motion editor opens: a title that slides and fades
// in over a solid, a circle that pops in behind it and a subtitle, all with easy-eased keyframes.

import { M } from './core.js';
import { newProject, newComp, newSolidItem, newLayer, addItem } from './model.js';
import { textProps } from './text.js';
import { newShapeGroup, hexToColor } from './shapes.js';
import { newKey } from './keys.js';
import { PROP_DEFS } from './props.js';

/** Keyframes [[t, v], …] with 천천히 들어오고 나가기 on each. */
function animate(prop, defId, list) {
  prop.keys = list.map(([t, v]) => {
    const k = newKey(t, v, PROP_DEFS[defId]);
    k.i = { type: 'bezier', speed: 0, influence: 33.333 };
    k.o = { type: 'bezier', speed: 0, influence: 33.333 };
    return k;
  });
}

export function buildSample() {
  const p = newProject('샘플 모션');
  const comp = newComp({ name: '타이틀 애니메이션', width: 1920, height: 1080, fps: 30, duration: 5 });
  addItem(p, comp);
  const bg = addItem(p, newSolidItem({ name: '진한 남색 단색 1', width: 1920, height: 1080, color: '#141a3a' }));

  const bgLayer = newLayer(p, comp, { type: 'solid', name: bg.name, source: bg.id, outPoint: 5 });

  const circle = newLayer(p, comp, { type: 'shape', name: '원', outPoint: 5 }, { contents: [] });
  circle.props.contents.push(newShapeGroup('ellipse', [], { size: [520, 520], fill: hexToColor('#3b5bdb'), position: [0, 0] }));
  circle.props.transform.position.value = [960, 500];
  animate(circle.props.transform.scale, 'transform.scale', [[0, [0, 0]], [0.8, [100, 100]]]);
  animate(circle.props.transform.opacity, 'transform.opacity', [[0, 0], [0.5, 60]]);

  const title = newLayer(p, comp, { type: 'text', name: 'MONTAGE 모션', outPoint: 5 }, textProps({ text: 'MONTAGE 모션', size: 150, bold: true, justify: 'center', fill: '#ffffff' }));
  animate(title.props.transform.position, 'transform.position', [[0.4, [560, 560]], [1.6, [960, 560]]]);
  animate(title.props.transform.opacity, 'transform.opacity', [[0.4, 0], [1.4, 100]]);

  const sub = newLayer(p, comp, { type: 'text', name: '애프터 이펙트처럼 움직여 보세요', inPoint: 1.4, outPoint: 5 }, textProps({ text: '애프터 이펙트처럼 움직여 보세요', size: 56, justify: 'center', fill: '#c9d2ff' }));
  sub.props.transform.position.value = [960, 680];
  animate(sub.props.transform.opacity, 'transform.opacity', [[1.4, 0], [2.2, 100]]);
  animate(sub.props.transform.scale, 'transform.scale', [[1.4, [80, 80]], [2.2, [100, 100]]]);

  comp.layers = [sub, title, circle, bgLayer];
  return { project: p, comp };
}

/** Replace the project with the sample (one undo step when something was open). */
export function loadSample() {
  const { project, comp } = buildSample();
  const had = Object.keys(M.project.items).length > 0;
  if (had) M.edit('샘플 프로젝트 열기', () => { M.project = project; });
  else {
    M.project = project;
    M.changed('load');
  }
  M.ui.openComps = [];
  M.ui.compId = null;
  M.ui.times = { [comp.id]: 2 };
  M.openComp(comp.id);
  M.emit('items');
}
