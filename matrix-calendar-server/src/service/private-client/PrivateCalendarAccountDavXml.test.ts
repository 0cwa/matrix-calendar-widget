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

import {
  filterAccountDiscoveryMultistatus,
  reportHrefsStayInAlias,
} from './PrivateCalendarAccountDavXml';

const APP_ID = 'mcwpc~0123456789abcdef0123456789abcdef0123456789abcdef';
const KEEP = 'cal-aaaaaaaaaaaaaaaaaaaaaaaa';
const DROP = 'cal-bbbbbbbbbbbbbbbbbbbbbbbb';

function response(href: string, name: string): string {
  return `<D:response><D:href>${href}</D:href><D:propstat><D:prop><D:displayname>${name}</D:displayname><D:resourcetype><D:collection /><C:calendar /></D:resourcetype></D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`;
}

function multistatus(...responses: string[]): Buffer {
  return Buffer.from(
    `<?xml version='1.0' encoding='utf-8'?>\n<D:multistatus xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:">${responses.join('')}</D:multistatus>`,
  );
}

describe('account discovery filtering', () => {
  it('keeps the principal and current aliases and drops everything else', () => {
    const filtered = filterAccountDiscoveryMultistatus(
      multistatus(
        response(`/${APP_ID}/`, 'home'),
        response(`/${APP_ID}/${KEEP}/`, 'All members'),
        response(`/${APP_ID}/${DROP}/`, 'Design team'),
        response(`/${APP_ID}/calendar/`, 'stray'),
        response('/alice/work/', 'canonical'),
      ),
      APP_ID,
      new Set([KEEP]),
    );
    const text = filtered?.toString('utf8') ?? '';
    expect(text).toContain(`/${APP_ID}/${KEEP}/`);
    expect(text).toContain('All members');
    expect(text).toContain(`<D:href>/${APP_ID}/</D:href>`);
    for (const hidden of ['Design team', 'stray', 'canonical', DROP]) {
      expect(text).not.toContain(hidden);
    }
  });

  it('decodes escaped hrefs before matching and rejects traversal', () => {
    const filtered = filterAccountDiscoveryMultistatus(
      multistatus(
        response(`/${APP_ID}/cal%2Daaaaaaaaaaaaaaaaaaaaaaaa/`, 'encoded'),
        response(`/${APP_ID}/${KEEP}/../${DROP}/`, 'traversal'),
      ),
      APP_ID,
      new Set([KEEP]),
    )?.toString('utf8');
    expect(filtered).not.toContain('traversal');
    // An encoded alias is not the canonical href form; drop it.
    expect(filtered).not.toContain('encoded');
  });

  it('fails closed for malformed or ambiguous documents', () => {
    expect(
      filterAccountDiscoveryMultistatus(
        Buffer.from('<D:multistatus xmlns:D="DAV:"><D:response>'),
        APP_ID,
        new Set([KEEP]),
      ),
    ).toBeUndefined();
    expect(
      filterAccountDiscoveryMultistatus(
        multistatus(
          `<D:response><D:href>/${APP_ID}/${KEEP}/</D:href><D:href>/${APP_ID}/${DROP}/</D:href></D:response>`,
        ),
        APP_ID,
        new Set([KEEP]),
      ),
    ).toBeUndefined();
    expect(
      filterAccountDiscoveryMultistatus(
        Buffer.from(
          '<!DOCTYPE x [<!ENTITY a "b">]><D:multistatus xmlns:D="DAV:"></D:multistatus>',
        ),
        APP_ID,
        new Set(),
      ),
    ).toBeUndefined();
  });
});

describe('account REPORT href scope', () => {
  const multiget = (...hrefs: string[]) =>
    Buffer.from(
      `<?xml version="1.0"?><C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/></D:prop>${hrefs
        .map((href) => `<D:href>${href}</D:href>`)
        .join('')}</C:calendar-multiget>`,
    );

  it('accepts hrefs inside the requested alias only', () => {
    expect(
      reportHrefsStayInAlias(
        multiget(`/${APP_ID}/${KEEP}/one.ics`, `/${APP_ID}/${KEEP}/two.ics`),
        APP_ID,
        KEEP,
      ),
    ).toBe(true);
    expect(reportHrefsStayInAlias(Buffer.alloc(0), APP_ID, KEEP)).toBe(true);
  });

  it('rejects cross-alias, canonical, nested and traversal hrefs', () => {
    for (const href of [
      `/${APP_ID}/${DROP}/one.ics`,
      '/alice/work/one.ics',
      `/${APP_ID}/${KEEP}/nested/one.ics`,
      `/${APP_ID}/${KEEP}/../${DROP}/one.ics`,
      `/${APP_ID}/${KEEP}/%2e%2e/one.ics`,
    ]) {
      expect(reportHrefsStayInAlias(multiget(href), APP_ID, KEEP)).toBe(false);
    }
    expect(reportHrefsStayInAlias(Buffer.from('<broken'), APP_ID, KEEP)).toBe(
      false,
    );
  });
});
