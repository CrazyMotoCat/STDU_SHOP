import assert from 'node:assert/strict';

// Two comparable products from the catalog UI fixture. Test the actual visitor controls.
export async function assertComparisonKeyboardNavigation(page, title) {
  const region = page.getByRole('region', { name: title, exact: true });
  const group = page.getByRole('group', { name: `Столбцы · ${title}` });
  const back = group.getByRole('button', { name: /Назад/ });
  const forward = group.getByRole('button', { name: /Далее/ });
  const position = () => region.evaluate((el) => el.scrollLeft);
  const assertFocus = async (control) =>
    assert.ok(await control.evaluate((el) => el === document.activeElement));
  const assertNoOverflow = async () =>
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    );

  await page.setViewportSize({ width: 360, height: 800 });
  await group.waitFor();
  await assertNoOverflow();
  assert.ok(await region.evaluate((el) => el.scrollWidth > el.clientWidth));
  assert.equal(await region.getAttribute('tabindex'), '0');
  assert.equal(await back.getAttribute('aria-disabled'), 'true');
  assert.equal(await forward.getAttribute('aria-disabled'), 'false');

  async function checkInactive(control) {
    assert.equal(await control.getAttribute('aria-disabled'), 'true');
    assert.equal(await control.evaluate((el) => el.disabled), false);
    await assertFocus(control);
    const before = await position();
    // aria-disabled still permits native events. Repeated Enter/Space or pointer
    // activation must not scroll further or cause an unexpected focus transfer.
    await page.keyboard.press('Enter');
    await page.keyboard.press('Space');
    const box = await control.boundingBox();
    assert.ok(box);
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    assert.equal(await position(), before);
    await assertFocus(control);
    await page.keyboard.press('Escape');
    await assertFocus(control);
  }

  await forward.focus();
  await page.keyboard.press('Enter');
  const id = await region.getAttribute('id');
  await page.waitForFunction((id) => {
    const area = document.getElementById(id);
    return (
      area &&
      area.scrollLeft > 0 &&
      area.scrollLeft + area.clientWidth >= area.scrollWidth - 1
    );
  }, id);
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`button[aria-controls="${CSS.escape(id)}"]:last-child`)
        ?.getAttribute('aria-disabled') === 'true',
    id,
  );
  await checkInactive(forward);
  // A normal Tab reaches the scrollable region. Shift+Tab returns to the
  // boundary control and can then traverse to the opposite control.
  await page.keyboard.press('Tab');
  await assertFocus(region);
  await page.keyboard.press('Shift+Tab');
  await assertFocus(forward);
  await page.keyboard.press('Shift+Tab');
  await assertFocus(back);

  await page.keyboard.press('Enter');
  await page.waitForFunction(
    (id) => document.getElementById(id)?.scrollLeft === 0,
    id,
  );
  await page.waitForFunction(
    (id) =>
      document
        .querySelector(`button[aria-controls="${CSS.escape(id)}"]:first-child`)
        ?.getAttribute('aria-disabled') === 'true',
    id,
  );
  await checkInactive(back);
  await page.keyboard.press('Tab');
  await assertFocus(forward);
  await assertNoOverflow();

  // With the full comparison visible, the controls are unnecessary. Leave focus
  // on the region before a viewport change so the removed control is not focused.
  await region.focus();
  await page.setViewportSize({ width: 768, height: 1000 });
  await group.waitFor({ state: 'hidden' });
  assert.ok(await region.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await assertNoOverflow();
  await assertFocus(region);
  await page.setViewportSize({ width: 360, height: 800 });
  await group.waitFor();
}
