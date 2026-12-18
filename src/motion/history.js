// Undo / redo for the motion project: each step keeps the project as it was before (a JSON string;
// projects are small: layers, keyframes and settings, footage blobs live elsewhere).
//
// const H = new MotionHistory(getJson, setJson, onChange)
// H.record(label, beforeJson)   add a step (nothing when the project did not change)
// H.undo() / H.redo()           → label or null
// H.canUndo() / H.canRedo() / H.undoLabel() / H.redoLabel() / H.clear()

export class MotionHistory {
  constructor(getJson, setJson, onChange = () => {}, max = 200) {
    this.getJson = getJson;
    this.setJson = setJson;
    this.onChange = onChange;
    this.max = max;
    this.undoStack = [];
    this.redoStack = [];
  }

  record(label, before) {
    const now = this.getJson();
    if (now === before) return false;
    this.undoStack.push({ label, json: before });
    if (this.undoStack.length > this.max) this.undoStack.shift();
    this.redoStack = [];
    this.onChange();
    return true;
  }

  undo() {
    const e = this.undoStack.pop();
    if (!e) return null;
    this.redoStack.push({ label: e.label, json: this.getJson() });
    this.setJson(e.json);
    this.onChange();
    return e.label;
  }

  redo() {
    const e = this.redoStack.pop();
    if (!e) return null;
    this.undoStack.push({ label: e.label, json: this.getJson() });
    this.setJson(e.json);
    this.onChange();
    return e.label;
  }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }
  undoLabel() { return this.undoStack.at(-1)?.label || ''; }
  redoLabel() { return this.redoStack.at(-1)?.label || ''; }

  clear() {
    this.undoStack = [];
    this.redoStack = [];
    this.onChange();
  }
}
