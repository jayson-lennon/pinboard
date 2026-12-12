// The layer stack: every board layer's element, built from its layer value by one builder.
// The facts are structural — one element per layer, the same shape on both, the wash under
// the ink, the showing fact written whole — so they are proved here, on a recording fake of
// the few DOM methods the builder uses. What the structure looks like on screen (tint, order,
// input) is the e2e tier's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CANVAS, NOTES, LAYERS } from '../core/layers.js';
import { LayerStack, MOUNTS } from './layer-stack.js';

// The least document the builder needs: an element that records its tag, class, dataset,
// children and the showing-related properties the stack writes.
function el(tag) {
  const e = {
    tag, className: '', dataset: {}, style: {}, children: [], hidden: false, inert: false,
    append(...kids) { for (const k of kids) this.children.push(k); },
    appendChild(k) { this.children.push(k); },
  };
  return e;
}
const doc = { createElement: el };
const built = (stack, layer) => stack.layers.get(layer);

test('every layer has exactly one element, and there are no others', () => {
  // Given a stack built inside a host element.
  const host = el('div');
  new LayerStack(doc, host);
  // When the host's children are read.
  // Then there is one sheet per layer, in the layers' own order, and nothing else.
  assert.deepEqual(host.children.map((c) => c.dataset.layer), LAYERS.map((l) => l.id));
});

test('both layers are built by the same code and differ only by their layer value', () => {
  // Given a stack.
  const stack = new LayerStack(doc, el('div'));
  // When the canvas's element and the speaker notes layer's are compared, each child by its
  // class with the layer's own wash class taken out.
  const shape = (layer) => {
    const { el: sheet } = built(stack, layer);
    return [sheet.tag, sheet.className.replace(/\s*notes-overlay/, ''), ...sheet.children.map((k) => [k.tag, k.className.replace(/\s*notes-overlay/, '')])];
  };
  // Then the two shapes are identical: the same tags, the same classes, the same order.
  assert.deepEqual(shape(CANVAS), shape(NOTES));
  // And the one thing that differs is each element's own layer: its id, on the sheet and on
  // every mount. The wash carries none: it is not a mount, and nothing is handed it.
  assert.equal(built(stack, CANVAS).el.dataset.layer, 'canvas');
  assert.equal(built(stack, NOTES).el.dataset.layer, 'notes');
  const [wash, ...mounts] = built(stack, NOTES).el.children;
  assert.equal(wash.dataset.layer, undefined);
  assert.deepEqual(mounts.map((k) => k.dataset.layer), ['notes', 'notes', 'notes', 'notes']);
});

test('a layer\'s element holds the wash first and then its mounts, in stack order', () => {
  // Given a stack.
  const stack = new LayerStack(doc, el('div'));
  // When a sheet's children are read, top to bottom of the source.
  for (const layer of LAYERS) {
    const kids = built(stack, layer).el.children;
    // Then the wash is first, so everything the layer paints is above it, and the mounts
    // follow in the order they stack.
    assert.equal(kids[0].className, `layer-wash${layer.notes ? ' notes-overlay' : ''}`);
    assert.deepEqual(kids.slice(1).map((k) => k.className), MOUNTS.map((k) => `layer-${k}`));
  }
});

test('the canvas wears no wash class and the speaker notes layer wears the notes slice\'s', () => {
  // Given a stack.
  const stack = new LayerStack(doc, el('div'));
  // When each layer's wash class is read.
  // Then only the speaker notes layer's names the class the notes slice styles.
  assert.equal(built(stack, CANVAS).wash.className, 'layer-wash');
  assert.equal(built(stack, NOTES).wash.className, 'layer-wash notes-overlay');
});

test('each sheet is stacked at its layer\'s own place, written rather than left to DOM order', () => {
  // Given a stack.
  const stack = new LayerStack(doc, el('div'));
  // When each sheet's z-index is read.
  // Then it is the layer's place in the stack, one-based, bottom to top — so the speaker
  // notes layer's sheet is above the canvas's whichever was appended first.
  assert.deepEqual(LAYERS.map((l) => built(stack, l).el.style.zIndex), ['1', '2']);
});

test('a mount is reached by layer and kind, and no other way', () => {
  // Given a stack.
  const stack = new LayerStack(doc, el('div'));
  // When each layer's mount of each kind is asked for.
  // Then it is that sheet's own child of that kind, and no two layers share a mount.
  for (const layer of LAYERS) {
    for (const kind of MOUNTS) {
      const m = stack.mount(layer, kind);
      assert.equal(m.className, `layer-${kind}`);
      assert.equal(m.dataset.layer, layer.id);
    }
  }
  assert.notEqual(stack.mount(CANVAS, 'items'), stack.mount(NOTES, 'items'));
});

test('asking for a mount no layer has, or a kind that does not exist, is an error', () => {
  // Given a stack.
  const stack = new LayerStack(doc, el('div'));
  // When a mount is asked of a layer that is not, or of a kind there is no mount for.
  // Then it throws rather than answering something that looks like a mount.
  assert.throws(() => stack.mount({ id: 'nope' }, 'items'), /no "items" mount on the "nope" layer/);
  assert.throws(() => stack.mount(CANVAS, 'sparkles'), /no "sparkles" mount/);
});

test('the canvas is showing at boot, and every layer above it is hidden and inert', () => {
  // Given a freshly built stack.
  const stack = new LayerStack(doc, el('div'));
  // When the showing layer and each sheet's state are read.
  // Then the canvas is the one showing: painted and taking the pointer; the speaker notes
  // layer is hidden as a whole and takes nothing.
  assert.equal(stack.showing(), CANVAS);
  const c = built(stack, CANVAS).el, n = built(stack, NOTES).el;
  assert.deepEqual([c.hidden, c.inert, c.dataset.showing], [false, false, 'true']);
  assert.deepEqual([n.hidden, n.inert, n.dataset.showing], [true, true, 'false']);
});

test('showing the top layer hides nothing beneath it and makes the one beneath inert', () => {
  // Given a stack on the canvas.
  const stack = new LayerStack(doc, el('div'));
  // When the speaker notes layer is shown.
  stack.show(NOTES);
  // Then the canvas is STILL PAINTED — not hidden — but takes no input, and the speaker
  // notes layer is painted and live.
  const c = built(stack, CANVAS).el, n = built(stack, NOTES).el;
  assert.deepEqual([c.hidden, c.inert, c.dataset.showing], [false, true, 'false']);
  assert.deepEqual([n.hidden, n.inert, n.dataset.showing], [false, false, 'true']);
});

test('lowering back to the canvas hides the layer above as a whole and leaves the canvas painted', () => {
  // Given a stack showing the speaker notes layer.
  const stack = new LayerStack(doc, el('div'));
  stack.show(NOTES);
  // When the canvas is shown again.
  stack.show(CANVAS);
  // Then the speaker notes layer is hidden whole, and the canvas is the one taking input.
  const c = built(stack, CANVAS).el, n = built(stack, NOTES).el;
  assert.deepEqual([n.hidden, n.inert, n.dataset.showing], [true, true, 'false']);
  assert.deepEqual([c.hidden, c.inert, c.dataset.showing], [false, false, 'true']);
});

test('a layer\'s release hooks run before it stops being shown, and not for the layer being shown', () => {
  // Given a stack, with a release hook registered on each layer that records what was true
  // at the moment it ran.
  const stack = new LayerStack(doc, el('div'));
  const ran = [];
  stack.onRelease(CANVAS, () => ran.push(['canvas', stack.showing() === CANVAS ? 'still-showing' : 'moved']));
  stack.onRelease(NOTES, () => ran.push(['notes', stack.showing() === NOTES ? 'still-showing' : 'moved']));
  // When the speaker notes layer is shown.
  stack.show(NOTES);
  // Then only the canvas's hook ran — it is the layer that stopped being shown — and it ran
  // while the canvas was still the showing layer, so a gesture on it is ended on the layer
  // the user still sees.
  assert.deepEqual(ran, [['canvas', 'still-showing']]);
  // And when the canvas is shown again, only the speaker notes layer's hook runs, likewise.
  stack.show(CANVAS);
  assert.deepEqual(ran, [['canvas', 'still-showing'], ['notes', 'still-showing']]);
});

test('a layer\'s shown hooks run after it IS the one shown, and only for that layer', () => {
  // Given a stack on the canvas, with a shown hook on each layer that records what the stack
  // said at the moment it ran
  const stack = new LayerStack(doc, el('div'));
  const ran = [];
  stack.onShown(CANVAS, () => ran.push(['canvas', stack.showing() === CANVAS ? 'is-showing' : 'not-yet']));
  stack.onShown(NOTES, () => ran.push(['notes', stack.showing() === NOTES ? 'is-showing' : 'not-yet']));
  // When the speaker notes layer is shown
  stack.show(NOTES);
  // Then only its hook ran, and it ran with the fact already moved
  assert.deepEqual(ran, [['notes', 'is-showing']]);
  // And when the canvas is shown again, only the canvas's hook runs, likewise
  stack.show(CANVAS);
  assert.deepEqual(ran, [['notes', 'is-showing'], ['canvas', 'is-showing']]);
});

test('the release hook of the layer going away runs before the fact moves, the shown hook after', () => {
  // Given a stack with one hook of each kind on the canvas, both recording the showing layer
  const stack = new LayerStack(doc, el('div'));
  const order = [];
  stack.onRelease(CANVAS, () => order.push(['release', stack.showing().id]));
  stack.onShown(CANVAS, () => order.push(['shown', stack.showing().id]));
  // When the speaker notes layer is shown, then the canvas again
  stack.show(NOTES);
  stack.show(CANVAS);
  // Then the canvas's release ran while the canvas was still showing, and its shown hook ran
  // once the canvas was showing again — so a release hook never sees the new fact, and a
  // shown hook always does
  assert.deepEqual(order, [['release', 'canvas'], ['shown', 'canvas']]);
});

test('a shown hook that is unsubscribed does not run', () => {
  // Given a stack with a shown hook registered and then taken back
  const stack = new LayerStack(doc, el('div'));
  let ran = 0;
  stack.onShown(NOTES, () => { ran++; })();
  // When the speaker notes layer is shown
  stack.show(NOTES);
  // Then it did not run
  assert.equal(ran, 0);
});

test('showing the layer that is already showing runs nothing and changes nothing', () => {
  // Given a stack with a release hook on the canvas.
  const stack = new LayerStack(doc, el('div'));
  let ran = 0;
  stack.onRelease(CANVAS, () => { ran++; });
  // When the canvas — already showing — is shown again.
  stack.show(CANVAS);
  // Then no hook ran, and the stack still shows the canvas.
  assert.equal(ran, 0);
  assert.equal(stack.showing(), CANVAS);
});

test('a release hook that is unsubscribed does not run', () => {
  // Given a stack with a hook registered and then taken back.
  const stack = new LayerStack(doc, el('div'));
  let ran = 0;
  const off = stack.onRelease(CANVAS, () => { ran++; });
  off();
  // When the canvas stops being shown.
  stack.show(NOTES);
  // Then it did not run.
  assert.equal(ran, 0);
});

test('reset shows the lowest layer, running the release hooks of the one that was showing', () => {
  // Given a stack showing the speaker notes layer, with a hook on it.
  const stack = new LayerStack(doc, el('div'));
  let ran = 0;
  stack.onRelease(NOTES, () => { ran++; });
  stack.show(NOTES);
  // When the stack is reset, as a follower page is.
  stack.reset();
  // Then the canvas is showing, the speaker notes layer is hidden, and the hook ran once.
  assert.equal(stack.showing(), CANVAS);
  assert.equal(built(stack, NOTES).el.hidden, true);
  assert.equal(ran, 1);
});

test('showing a layer that is not one is an error', () => {
  // Given a stack.
  const stack = new LayerStack(doc, el('div'));
  // When something that is not a layer is shown.
  // Then it throws, and the showing layer is unchanged.
  assert.throws(() => stack.show({ id: 'nope' }), /no "nope" layer/);
  assert.equal(stack.showing(), CANVAS);
});
