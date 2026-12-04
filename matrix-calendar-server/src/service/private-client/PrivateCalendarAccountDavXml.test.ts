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
        Buffer.from(
          '<!DOCTYPE x [<!ENTITY a "b">]><D:multistatus xmlns:D="DAV:"></D:multistatus>',
        ),
        APP_ID,
        new Set(),
      ),
    ).toBeUndefined();
  });
});

describe('account discovery filtering with Radicale property hrefs', () => {
  // Captured from Radicale 3.8.0 (PROPFIND on the app principal, with
  // current-user-principal, principal-URL, calendar-home-set,
  // calendar-user-address-set, principal-collection-set, owner and CS:source).
  const principalProps = `<propstat><prop><current-user-principal><href>/${APP_ID}/</href></current-user-principal><principal-URL><href>/${APP_ID}/</href></principal-URL><C:calendar-home-set><href>/${APP_ID}/</href></C:calendar-home-set><C:calendar-user-address-set><href>/${APP_ID}/</href></C:calendar-user-address-set><principal-collection-set><href>/</href></principal-collection-set><owner><href>/${APP_ID}/</href></owner><resourcetype><principal /><collection /></resourcetype></prop><status>HTTP/1.1 200 OK</status></propstat><propstat><prop><displayname /><C:supported-calendar-component-set /><CS:source /></prop><status>HTTP/1.1 404 Not Found</status></propstat>`;
  const aliasResponse = (alias: string, name: string, extra = '') =>
    `<response><href>/${APP_ID}/${alias}/</href><propstat><prop><current-user-principal><href>/${APP_ID}/</href></current-user-principal><principal-collection-set><href>/</href></principal-collection-set><owner />${extra}<displayname>${name}</displayname><resourcetype><C:calendar /><collection /></resourcetype><C:supported-calendar-component-set><C:comp name="VEVENT" /></C:supported-calendar-component-set><CS:source><href /></CS:source></prop><status>HTTP/1.1 200 OK</status></propstat></response>`;
  const radicale = (...responses: string[]) =>
    Buffer.from(
      `<?xml version='1.0' encoding='utf-8'?>\n<multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:CS="http://calendarserver.org/ns/">${responses.join('')}</multistatus>`,
    );
  const principal = `<response><href>/${APP_ID}/</href>${principalProps}</response>`;

  it('passes a Depth 0 principal response through unchanged', () => {
    const body = radicale(principal);
    expect(
      filterAccountDiscoveryMultistatus(body, APP_ID, new Set([KEEP])),
    ).toEqual(body);
  });

  it('keeps current aliases with their property hrefs and drops others', () => {
    const text =
      filterAccountDiscoveryMultistatus(
        radicale(
          principal,
          aliasResponse(KEEP, 'All members'),
          aliasResponse(DROP, 'Design team'),
        ),
        APP_ID,
        new Set([KEEP]),
      )?.toString('utf8') ?? '';
    expect(text).toBe(
      radicale(principal, aliasResponse(KEEP, 'All members')).toString('utf8'),
    );
  });

  it('removes property hrefs that name any other path from kept responses', () => {
    const leaks = [
      '<CS:source><href>https://calendar.example/secret.ics</href></CS:source>',
      '<C:calendar-home-set><href>/alice/</href></C:calendar-home-set>',
      `<principal-URL><href>/${APP_ID}/${DROP}/</href></principal-URL>`,
      `<group-membership><href>/${APP_ID}/../alice/</href></group-membership>`,
    ].join('');
    const text =
      filterAccountDiscoveryMultistatus(
        radicale(principal, aliasResponse(KEEP, 'All members', leaks)),
        APP_ID,
        new Set([KEEP]),
      )?.toString('utf8') ?? '';
    for (const hidden of ['secret.ics', '/alice/', DROP]) {
      expect(text).not.toContain(hidden);
    }
    expect(text).toContain(
      '<CS:source></CS:source><C:calendar-home-set></C:calendar-home-set>',
    );
    expect(text).toContain(`<href>/${APP_ID}/${KEEP}/</href>`);
    expect(text).toContain('All members');
  });

  it('decides on the response href, not on property hrefs', () => {
    // An unauthorized response stays hidden even when its properties name
    // the principal or a current alias first.
    const text =
      filterAccountDiscoveryMultistatus(
        radicale(
          `<response><propstat><prop><owner><href>/${APP_ID}/${KEEP}/</href></owner></prop></propstat><href>/${APP_ID}/${DROP}/</href></response>`,
          `<response><href>/${APP_ID}/${KEEP}/</href><href>/alice/work/</href><status>HTTP/1.1 404 Not Found</status></response>`,
        ),
        APP_ID,
        new Set([KEEP]),
      )?.toString('utf8') ?? '';
    expect(text).not.toContain('<response>');
    expect(text).not.toContain(DROP);
    expect(text).not.toContain('/alice/work/');
  });

  it('fails closed when markup could hide from the response scan', () => {
    for (const responses of [
      `<!-- <response><href>/${APP_ID}/</href></response> -->${aliasResponse(DROP, 'x')}`,
      `<href>/${APP_ID}/${DROP}/</href>`,
      `<response><href>/${APP_ID}/</href><response><href>/${APP_ID}/${DROP}/</href></response></response>`,
      `<response><href>/${APP_ID}/<b>${DROP}</b>/</href></response>`,
      `<response><propstat /></response>`,
      `<response />`,
    ]) {
      expect(
        filterAccountDiscoveryMultistatus(
          radicale(responses),
          APP_ID,
          new Set([KEEP]),
        ),
      ).toBeUndefined();
    }
    expect(
      filterAccountDiscoveryMultistatus(
        Buffer.from(
          `<prop xmlns="DAV:"><response><href>/${APP_ID}/</href></response></prop>`,
        ),
        APP_ID,
        new Set([KEEP]),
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

  it('accepts a calendar query with an empty component filter and no hrefs', () => {
    const query = Buffer.from(`<?xml version="1.0"?>
      <C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">
        <D:prop><D:getetag/></D:prop>
        <C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"/></C:comp-filter></C:filter>
      </C:calendar-query>`);

    expect(reportHrefsStayInAlias(query, APP_ID, KEEP)).toBe(true);
  });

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

  it.each([
    `/${APP_ID}/${KEEP}/one.ics<!-- comment -->`,
    `/${APP_ID}/${KEEP}/one.ics<?target instruction?>`,
  ])(
    'rejects comments and processing instructions inside href text',
    (href) => {
      expect(reportHrefsStayInAlias(multiget(href), APP_ID, KEEP)).toBe(false);
    },
  );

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
