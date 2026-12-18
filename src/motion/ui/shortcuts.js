// Keyboard shortcuts of the motion editor, as in After Effects (see SHORTCUTS in dialogs.js for
// the list shown to people). Active only while the motion editor is on screen.

import { modKey } from '../../util.js';
import { menusOpen, modalOpen } from '../../ui/common.js';
import { M } from '../core.js';
import { C } from '../commands.js';
import * as K from '../keys.js';
import { openRenderQueue } from '../renderq.js';
import { reveal, copySelection, paste, stepBlend } from './menus.js';

const isTyping = (t) => !!t && (t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT'
  || (t.tagName === 'INPUT' && !['checkbox', 'radio', 'range', 'button', 'color'].includes(t.type)));

const PROP_KEYS = { KeyP: 'transform.position', KeyS: 'transform.scale', KeyR: 'transform.rotation', KeyT: 'transform.opacity', KeyA: 'transform.anchor' };

/** Extra shortcuts from later modules: fn(e, combo) → true when handled. */
export const shortcutHooks = [];

export function installShortcuts() {
  let lastU = 0;
  window.addEventListener('keydown', (e) => {
    if (!document.body.classList.contains('motion-mode') || e.defaultPrevented) return;
    if (menusOpen() || modalOpen() || isTyping(e.target) || document.querySelector('.docs-root:not([hidden]), .m-menu-backdrop')) return;
    const mod = modKey(e);
    const { shiftKey: shift, altKey: alt, code } = e;
    const combo = `${mod ? 'Ctrl+' : ''}${alt ? 'Alt+' : ''}${shift ? 'Shift+' : ''}${code}`;
    for (const fn of shortcutHooks) {
      if (fn(e, combo)) {
        e.preventDefault();
        return;
      }
    }
    const c = M.comp();
    const fps = M.fps();
    let run = null;
    const step = (n) => () => M.setTime(M.time() + n / fps);
    switch (combo) {
      // ---- tools
      case 'KeyV': run = () => M.setTool('select'); break;
      case 'KeyH': run = () => M.setTool('hand'); break;
      case 'KeyZ': run = () => M.setTool('zoom'); break;
      case 'KeyW': run = () => M.setTool('rotate'); break;
      case 'KeyY': run = () => M.setTool('anchor'); break;
      case 'KeyQ': run = () => {
        if (M.ui.tool === 'shape') M.ui.shapeKind = M.ui.shapeKind === 'rect' ? 'ellipse' : 'rect';
        M.setTool('shape');
        M.emit('tool', 'shape');
      }; break;
      case 'Ctrl+KeyT': run = () => M.setTool('text'); break;
      // ---- playback and time
      case 'Space': run = () => {
        // a focused button would also be pressed by the Space bar
        if (document.activeElement?.tagName === 'BUTTON') document.activeElement.blur();
        M.togglePlay();
      }; break;
      case 'Home': run = () => M.setTime(0); break;
      case 'End': run = () => c && M.setTime(c.duration); break;
      case 'Shift+Home': run = () => c && M.setTime(c.workArea.start); break;
      case 'Shift+End': run = () => c && M.setTime(c.workArea.end - 1 / fps); break;
      case 'PageUp': case 'Ctrl+ArrowLeft': run = step(-1); break;
      case 'PageDown': case 'Ctrl+ArrowRight': run = step(1); break;
      case 'Shift+PageUp': case 'Ctrl+Shift+ArrowLeft': run = step(-10); break;
      case 'Shift+PageDown': case 'Ctrl+Shift+ArrowRight': run = step(10); break;
      case 'KeyI': run = () => { const l = M.selectedLayers()[0]; if (l) M.setTime(l.inPoint); }; break;
      case 'KeyO': run = () => { const l = M.selectedLayers()[0]; if (l) M.setTime(l.outPoint - 1 / fps); }; break;
      case 'KeyJ': run = () => { const t = K.neighbourKeyTime(-1); if (t != null) M.setTime(t); }; break;
      case 'KeyK': run = () => { const t = K.neighbourKeyTime(1); if (t != null) M.setTime(t); }; break;
      case 'KeyB': run = () => C.setWorkArea(M.time(), null); break;
      case 'KeyN': run = () => C.setWorkArea(null, M.time() + 1 / fps); break;
      case 'BracketLeft': run = () => C.moveInTo('in'); break;
      case 'BracketRight': run = () => C.moveInTo('out'); break;
      case 'Alt+BracketLeft': run = () => C.trimTo('in'); break;
      case 'Alt+BracketRight': run = () => C.trimTo('out'); break;
      case 'Ctrl+BracketLeft': run = () => C.arrange('backward'); break;
      case 'Ctrl+BracketRight': run = () => C.arrange('forward'); break;
      case 'Ctrl+Shift+BracketLeft': run = () => C.arrange('back'); break;
      case 'Ctrl+Shift+BracketRight': run = () => C.arrange('front'); break;
      // ---- properties and keyframes
      case 'KeyP': case 'KeyS': case 'KeyR': case 'KeyT': case 'KeyA':
      case 'Shift+KeyP': case 'Shift+KeyS': case 'Shift+KeyR': case 'Shift+KeyT': case 'Shift+KeyA':
        run = () => reveal([PROP_KEYS[code]], { add: shift });
        break;
      case 'Alt+Shift+KeyP': case 'Alt+Shift+KeyS': case 'Alt+Shift+KeyR': case 'Alt+Shift+KeyT': case 'Alt+Shift+KeyA':
        run = () => M.addKeys(PROP_KEYS[code]);
        break;
      case 'KeyU': run = () => {
        const now = performance.now();
        const twice = now - lastU < 400;
        lastU = twice ? 0 : now;
        if (twice) M.revealModified();
        else reveal(null, { animatedOnly: true });
      }; break;
      case 'F9': run = () => M.edit('천천히 들어오고 나가기', () => K.easeKeys(K.resolveKeys(), 'both')); break;
      case 'Shift+F9': run = () => M.edit('천천히 들어오기', () => K.easeKeys(K.resolveKeys(), 'in')); break;
      case 'Ctrl+Shift+F9': run = () => M.edit('천천히 나가기', () => K.easeKeys(K.resolveKeys(), 'out')); break;
      case 'Ctrl+Alt+KeyK': run = () => M.dialogs.interpolation(); break;
      case 'Ctrl+Shift+KeyK': run = () => M.dialogs.keyVelocity(); break;
      case 'Ctrl+Alt+KeyH': run = () => M.edit('정지 키프레임 전환', () => K.toggleHold(K.resolveKeys())); break;
      case 'Ctrl+Alt+KeyA': run = () => M.selectAllKeys(); break;
      // ---- project, comp, layers
      case 'Ctrl+KeyN': run = () => M.dialogs.newComp(); break;
      case 'Ctrl+Alt+KeyN': run = () => M.menus['파일']()[0].submenu[0].action(); break;
      case 'Ctrl+KeyK': run = () => M.dialogs.compSettings(); break;
      case 'Ctrl+KeyI': run = () => M.cmd.importDialog(); break;
      case 'Ctrl+KeyY': run = () => M.dialogs.solid(); break;
      case 'Ctrl+Alt+Shift+KeyY': run = () => C.newNull(); break;
      case 'Ctrl+Alt+KeyY': run = () => C.newAdjustment(); break;
      case 'Ctrl+Alt+Shift+KeyT': run = () => C.newText(); break;
      case 'Ctrl+Shift+KeyY': run = () => M.dialogs.layerSettings(); break;
      case 'Ctrl+KeyD': run = () => C.duplicateLayers(); break;
      case 'Ctrl+Shift+KeyD': run = () => C.splitLayers(); break;
      case 'Ctrl+Shift+KeyC': run = () => M.dialogs.precompose(); break;
      case 'Ctrl+KeyM': run = () => c && openRenderQueue(M, c.id); break;
      case 'Ctrl+Alt+KeyS': run = () => M.saveFrame(); break;
      case 'Ctrl+Slash': run = () => C.addItemsToComp([...M.ui.sel.items], { time: 0 }); break;
      case 'Ctrl+KeyA': run = () => c && M.selectLayers(c.layers.map((l) => l.id)); break;
      case 'Ctrl+Shift+KeyA': run = () => M.clearSelection(); break;
      case 'Ctrl+KeyZ': run = () => M.undo(); break;
      case 'Ctrl+Shift+KeyZ': run = () => M.redo(); break;
      case 'Ctrl+KeyC': run = copySelection; break;
      case 'Ctrl+KeyX': run = () => { copySelection(); M.deleteSelection(); }; break;
      case 'Ctrl+KeyV': run = paste; break;
      case 'Delete': case 'Backspace': run = () => M.deleteSelection(); break;
      case 'Enter': run = () => (M.ui.focus === 'project' ? null : M.timeline.api.renameSelected()); break;
      case 'Ctrl+Alt+Home': run = () => C.centerAnchor(); break;
      case 'Ctrl+Alt+KeyF': run = () => C.fitToComp(); break;
      case 'Ctrl+Alt+Shift+KeyH': run = () => C.fitToComp(undefined, 'width'); break;
      case 'Ctrl+Alt+Shift+KeyG': run = () => C.fitToComp(undefined, 'height'); break;
      case 'Ctrl+Shift+KeyE': run = () => M.edit('효과 모두 제거', () => { for (const l of M.selectedLayers()) delete l.props.effects; }); break;
      case 'Ctrl+ArrowUp': case 'Ctrl+ArrowDown': run = () => selectNeighbour(code === 'ArrowUp' ? -1 : 1); break;
      case 'ArrowLeft': case 'ArrowRight': case 'ArrowUp': case 'ArrowDown':
      case 'Shift+ArrowLeft': case 'Shift+ArrowRight': case 'Shift+ArrowUp': case 'Shift+ArrowDown':
        if (M.selectedLayers().length) run = () => nudge(code, shift ? 10 : 1);
        break;
      // ---- view and panels
      case 'Period': run = () => M.viewer.api.zoomStep(1); break;
      case 'Comma': run = () => M.viewer.api.zoomStep(-1); break;
      case 'Slash': run = () => M.viewer.api.zoomTo(1); break;
      case 'Shift+Slash': run = () => M.viewer.api.fit(); break;
      case 'Ctrl+KeyJ': run = () => M.viewer.api.setResolution(1); break;
      case 'Ctrl+Shift+KeyJ': run = () => M.viewer.api.setResolution(0.5); break;
      case 'Ctrl+Alt+Shift+KeyJ': run = () => M.viewer.api.setResolution(0.25); break;
      case 'Equal': run = () => M.timeline.api.zoomBy(1); break;
      case 'Minus': run = () => M.timeline.api.zoomBy(-1); break;
      case 'Shift+Equal': run = () => stepBlend(1); break;
      case 'Shift+Minus': run = () => stepBlend(-1); break;
      case 'F3': run = () => M.showPanel('effectControls'); break;
      case 'Ctrl+Digit0': run = () => M.showPanel('project'); break;
      case 'Ctrl+Digit2': run = () => M.showPanel('info'); break;
      case 'Ctrl+Digit3': run = () => M.showPanel('preview'); break;
      case 'Ctrl+Digit5': run = () => M.showPanel('effects'); break;
      case 'Ctrl+Digit6': run = () => M.showPanel('character'); break;
      default: break;
    }
    if (!run) return;
    e.preventDefault();
    e.stopPropagation();
    try {
      run();
    } catch (err) {
      console.error(err);
    }
  });
}

/** Arrow keys: move the selected layers by a pixel (Shift: 10). */
function nudge(code, n) {
  const d = { ArrowLeft: [-n, 0], ArrowRight: [n, 0], ArrowUp: [0, -n], ArrowDown: [0, n] }[code];
  M.edit('위치 조금 옮기기', () => {
    for (const l of M.selectedLayers()) {
      if (l.locked) continue;
      const p = K.currentValue(l, 'transform.position');
      K.setValue(l, 'transform.position', [p[0] + d[0], p[1] + d[1]]);
    }
  });
}

function selectNeighbour(dir) {
  const c = M.comp();
  if (!c?.layers.length) return;
  const cur = M.selectedLayers()[0];
  const i = cur ? c.layers.indexOf(cur) : dir > 0 ? -1 : c.layers.length;
  const next = c.layers[Math.max(0, Math.min(c.layers.length - 1, i + dir))];
  M.selectLayers([next.id]);
}
