const assert = require('node:assert/strict');

// Use real mouse input: DOM click() would not exercise hover or the resize handle's hit area.
exports.verifyPaneEdges = async (win) => {
  const evaluate = (script) => win.webContents.executeJavaScript(script);
  const mouse = (type, x, y) =>
    win.webContents.debugger.sendCommand('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      ...(type === 'mouseMoved' ? {} : { button: 'left', clickCount: 1 }),
    });
  const click = async ({ x, y }) => {
    await mouse('mouseMoved', x, y);
    await mouse('mousePressed', x, y);
    await mouse('mouseReleased', x, y);
  };
  const edge = async (pane, expanded, arrowVisible) => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      const result = await evaluate(`(() => {
        const button = document.querySelector('.pane-edge-toggle[aria-controls="pane-${pane}"]');
        const content = document.getElementById('pane-${pane}');
        if (!button || button.disabled || content.hidden === ${expanded} ||
            button.getAttribute('aria-expanded') !== '${expanded}') return null;
        const arrow = button.querySelector('span');
        if ((getComputedStyle(arrow).visibility === 'visible') !== ${arrowVisible}) return null;
        const rail = button.getBoundingClientRect();
        const rect = ${arrowVisible} ? arrow.getBoundingClientRect() : rail;
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2,
          width: rail.width, paneWidth: content.getBoundingClientRect().width };
      })()`);
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error(`Pane ${pane} did not reach expanded=${expanded}, arrow=${arrowVisible}`);
  };
  for (const pane of ['sidebar', 'right']) {
    const before = await edge(pane, true, true);
    await click(before);
    const rail = await edge(pane, false, false);
    assert.equal(rail.paneWidth, 0);
    assert.ok(rail.width > 0 && rail.width <= 4);
    await mouse('mouseMoved', rail.x, rail.y / 2);
    const arrow = await edge(pane, false, true);
    assert.ok(pane === 'sidebar' ? arrow.x > rail.x : arrow.x < rail.x);
    await click(arrow);
    const restored = await edge(pane, true, true);
    assert.ok(Math.abs(restored.paneWidth - before.paneWidth) < 1);
  }
  return 'both divider buttons collapse to thin rails and restore on a real hover and click';
};
