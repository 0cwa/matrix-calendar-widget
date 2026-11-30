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

const languages = {
  en: {
    event: 'Synthetic room planning',
    edit: 'Edit',
    editDialog: 'Edit event',
    detailsWarning:
      'Edit changes the entire series because it contains calendar app alert data. Matrix room notifications are managed separately.',
    editorWarning:
      'This series contains calendar app alert data, so edits to individual or following occurrences are unavailable. Edit the entire series instead. Matrix room notifications are managed separately.',
    occurrence: 'This occurrence only',
    following: 'This and following',
    series: 'Entire series',
    save: 'Save',
    cancel: 'Cancel',
    close: 'Close',
  },
  de: {
    event: 'Synthetic room planning',
    edit: 'Bearbeiten',
    editDialog: 'Termin bearbeiten',
    detailsWarning:
      'Bearbeiten ändert die gesamte Serie, weil sie Alarmdaten für Kalender-Apps enthält. Matrix-Raumbenachrichtigungen werden separat verwaltet.',
    editorWarning:
      'Diese Terminserie enthält Alarmdaten für Kalender-Apps. Deshalb können einzelne oder folgende Termine nicht bearbeitet werden. Bearbeite stattdessen die gesamte Serie. Matrix-Raumbenachrichtigungen werden separat verwaltet.',
    occurrence: 'Nur dieser Termin',
    following: 'Dieser und alle folgenden Termine',
    series: 'Gesamte Terminserie',
    save: 'Speichern',
    cancel: 'Abbrechen',
    close: 'Schließen',
  },
} as const;

for (const [language, copy] of Object.entries(languages)) {
  for (const viewport of [
    { width: 320, height: 640 },
    { width: 420, height: 740 },
  ]) {
    test(`alarm recurrence scope is explained and usable at ${viewport.width}px (${language})`, async ({
      page,
    }) => {
      await page.setViewportSize(viewport);
      await page.goto(
        `/browser-tests/index.html?mode=room-manager&recurrence-alarm=1&lng=${language}`,
      );

      // The synthetic weekly recurrence exposes projected occurrences in the list.
      const event = page
        .getByRole('button', { name: new RegExp(copy.event) })
        .first();
      await expect(event).toBeVisible();
      await event.click();
      const details = page.getByRole('dialog', { name: copy.event });
      await expect(details).toBeVisible();
      await expect(details.getByText(copy.detailsWarning)).toBeVisible();
      const edit = details.getByRole('button', {
        name: copy.edit,
        exact: true,
      });
      await expect(edit).toBeVisible();
      await edit.click();

      const editor = page.getByRole('dialog', { name: copy.editDialog });
      await expect(editor).toBeVisible();
      await expect(editor.getByRole('alert')).toContainText(copy.editorWarning);
      await expect(
        editor.getByRole('button', { name: copy.occurrence, exact: true }),
      ).toBeDisabled();
      await expect(
        editor.getByRole('button', { name: copy.following, exact: true }),
      ).toBeDisabled();
      const series = editor.getByRole('button', {
        name: copy.series,
        exact: true,
      });
      await expect(series).toBeEnabled();

      // Scope controls and footer actions stay reachable by scrolling the dialog.
      await series.scrollIntoViewIfNeeded();
      await expect(series).toBeInViewport();
      const cancel = editor.getByRole('button', {
        name: copy.cancel,
        exact: true,
      });
      await cancel.scrollIntoViewIfNeeded();
      await expect(cancel).toBeInViewport();
      const geometry = await editor.evaluate((element) => ({
        width: element.getBoundingClientRect().width,
        clientWidth: element.clientWidth,
        scrollWidth: element.scrollWidth,
        viewportWidth: document.documentElement.clientWidth,
      }));
      expect(geometry.width).toBeLessThanOrEqual(geometry.viewportWidth + 1);
      expect(geometry.scrollWidth).toBeLessThanOrEqual(
        geometry.clientWidth + 1,
      );
    });
  }
}
