import assert from 'node:assert/strict';

/** Called by scripts/mobile-room-browser-test.mjs, after the QA customer grants control. */
export async function checkMobileControl(panel, customer) {
  await panel.waitForFunction(() => document.querySelector('video')?.style.touchAction === 'none');
  const video = panel.getByLabel('Pantalla compartida');
  const heldVideo = await video.elementHandle();
  const box = await video.boundingBox();
  assert.ok(box);
  const dimensions = await video.evaluate((v) => ({ width: v.videoWidth, height: v.videoHeight }));
  const scale = Math.min(box.width / dimensions.width, box.height / dimensions.height);
  const pictureWidth = scale * dimensions.width;
  const pictureHeight = scale * dimensions.height;
  const start = { x: box.x + box.width / 2, y: box.y + box.height / 2 };

  // iPhone portrait: touches on the dark area outside the fitted picture do nothing.
  const band = (box.height - pictureHeight) / 2;
  assert.ok(band > 5);
  await panel.touchscreen.tap(start.x, box.y + band / 2);
  await panel.touchscreen.tap(start.x, start.y);
  await customer.waitForFunction(() =>
    window.testWindow.actions.some((a) => a.event?.kind === 'click'),
  );
  const [click] = await customer.evaluate(() =>
    window.testWindow.actions.filter((a) => a.event?.kind === 'click').map((a) => a.event),
  );
  assert.equal(click.button, 'left');
  assert.ok(Math.abs(click.x - 0.5) < 0.015 && Math.abs(click.y - 0.5) < 0.015);

  // Playwright's WebKit backend supports trusted taps only. Extend one active touch with
  // a DOM pointermove and let the browser dispatch the actual pointerup.
  await video.evaluate((v, distance) => {
    v.addEventListener(
      'pointerdown',
      (down) =>
        v.dispatchEvent(
          new PointerEvent('pointermove', {
            pointerId: down.pointerId,
            pointerType: 'touch',
            isPrimary: true,
            clientX: down.clientX + distance,
            clientY: down.clientY,
            buttons: 1,
            bubbles: true,
          }),
        ),
      { once: true },
    );
  }, pictureWidth / 5);
  await panel.touchscreen.tap(start.x, start.y);
  await customer.waitForFunction(() =>
    window.testWindow.actions.some(
      (a) => a.event?.kind === 'move' && Math.abs(a.event.x - 0.7) < 0.02,
    ),
  );

  const tools = panel.getByRole('button', { name: 'Herramientas y chat', exact: true });
  await tools.tap();
  await panel.getByRole('button', { name: 'Teclado', exact: true }).tap();
  const field = panel.getByRole('textbox', { name: 'Teclado remoto', exact: true });
  assert.equal(await field.evaluate((el) => el === document.activeElement), true);
  await panel.keyboard.insertText('ñ');
  await panel.keyboard.press('Backspace');
  await panel.keyboard.press('Enter');
  await customer.waitForFunction(() =>
    window.testWindow.actions.some((a) => a.event?.key === 'Enter'),
  );
  const events = await customer.evaluate(() =>
    window.testWindow.actions.map((a) => a.event).filter(Boolean),
  );
  assert.deepEqual(
    events.filter((e) => e.kind === 'key').map((e) => e.key),
    ['ñ', 'Backspace', 'Enter'],
  );
  assert.equal(
    events.filter((e) => e.kind === 'click').length,
    1,
    'Letterbox and drag must not click.',
  );
  await panel.getByRole('button', { name: 'Cerrar teclado', exact: true }).tap();
  assert.equal(await field.count(), 0);
  await tools.tap();
  assert.ok(await heldVideo.evaluate((v) => document.querySelector('video') === v && !v.paused));
  await heldVideo.dispose();
}
