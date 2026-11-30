/*
 * Copyright 2026 Matrix Calendar Widget contributors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { expect, test } from '@playwright/test';

for (const viewport of [
  { width: 320, height: 640 },
  { width: 420, height: 740 },
]) {
  test(`private app access remains usable at ${viewport.width}px`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await page.addInitScript(() => {
      let fail = true;
      Object.defineProperty(navigator, 'clipboard', {
        value: {
          writeText: async () => {
            if (fail) {
              fail = false;
              throw new Error('synthetic clipboard failure');
            }
          },
        },
      });
    });
    await page.goto(
      '/browser-tests/index.html?mode=private-client-fixture&fail-load=1',
    );
    const opener = page.getByRole('button', { name: 'Open app access' });
    await opener.click();
    const dialog = page.getByRole('dialog', {
      name: 'Private calendar app access',
    });
    await expect(
      dialog.getByRole('button', { name: 'Try again' }),
    ).toBeVisible();
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await dialog.getByRole('button', { name: 'Create app access' }).click();
    await dialog.getByRole('button', { name: 'Copy URL', exact: true }).click();
    await expect(
      dialog.getByText('Copy failed. Select and copy the value above.'),
    ).toBeVisible();
    const url = dialog.getByLabel('CalDAV URL');
    await url.focus();
    await url.selectText();
    await expect(url).toHaveValue('https://example.test/calendar/');
    expect(
      await url.evaluate(
        (input: HTMLInputElement) =>
          input.selectionEnd! - input.selectionStart!,
      ),
    ).toBe('https://example.test/calendar/'.length);
    for (const label of ['Copy URL', 'Copy username', 'Copy password']) {
      await dialog.getByRole('button', { name: label, exact: true }).click();
    }
    await expect(
      dialog.locator('[aria-live="polite"]').filter({ hasText: 'Copied' }),
    ).toHaveCount(3);
    await expect(
      dialog.getByRole('button', { name: 'Copied', exact: true }),
    ).toHaveCount(3);
    const hide = dialog.getByRole('button', {
      name: 'Hide setup details',
      exact: true,
    });
    await hide.click();
    const confirm = page.getByRole('dialog', {
      name: 'The app password is shown once. Save it before leaving.',
    });
    await expect(
      confirm.getByText(
        'The app password is shown once. Save it before leaving.',
      ),
    ).toBeVisible();
    await confirm.getByRole('button', { name: 'Cancel' }).click();
    await expect(hide).toBeFocused();
    await hide.click();
    await confirm.getByRole('button', { name: 'Hide setup details' }).click();
    await dialog.getByRole('button', { name: 'Revoke', exact: true }).click();
    await expect(
      dialog.getByText(/Future sync will stop\. Copies already downloaded/),
    ).toBeVisible();
    const size = await dialog.evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      viewport: document.documentElement.clientWidth,
      scroll: el.scrollWidth,
      client: el.clientWidth,
    }));
    expect(size.width).toBeLessThanOrEqual(size.viewport + 1);
    expect(size.scroll).toBeLessThanOrEqual(size.client + 1);
  });
}
